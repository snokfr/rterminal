import { describe, expect, it, vi } from "vitest";
import { ShellMenu } from "./menu";
import { menuShells as shells } from "./test-fixtures";

function setup(elevated = false) {
  document.body.innerHTML = `<button id="btn"></button><div id="menu" hidden></div>`;
  const el = {
    menu: document.querySelector<HTMLElement>("#menu")!,
    button: document.querySelector<HTMLButtonElement>("#btn")!,
  };
  const onSelectShell = vi.fn();
  const host = {
    shells: () => shells,
    isElevated: () => elevated,
    version: () => "0.1.0",
    onSelectShell,
  };
  const menu = new ShellMenu(el, host);
  menu.bind();
  return { el, menu, onSelectShell };
}

describe("ShellMenu", () => {
  it("renders standard-user entries and picks a catalog shell", () => {
    const h = setup(false);
    h.menu.open();
    expect(h.menu.isOpen()).toBe(true);
    expect(h.el.menu.hidden).toBe(false);
    const items = h.el.menu.querySelectorAll<HTMLButtonElement>(".menu-item");
    expect(items).toHaveLength(6);
    expect(items[0].dataset.shellId).toBe("powershell");
    expect(items[0].dataset.action).toBe("new-tab");
    expect(items[3].dataset.action).toBe("elevate");
    expect(h.el.menu.textContent).toContain("No admin rights");
    expect(h.el.menu.textContent).toContain("Run as administrator");

    const state = h.menu.state();
    expect(state.open).toBe(true);
    expect(state.items).toHaveLength(6);
    expect(state.items[2]).toEqual({
      index: 2,
      shellId: "wsl:Ubuntu",
      wslDistro: "Ubuntu",
      action: "new-tab",
      label: "Ubuntu",
      detail: "WSL distribution",
    });

    h.menu.pick({ shellId: "cmd", wslDistro: null, action: "new-tab" });
    expect(h.onSelectShell).toHaveBeenCalledWith(shells[1], "new-tab");
    expect(h.menu.isOpen()).toBe(false);
    expect(h.menu.state()).toEqual({ open: false, items: [] });
  });

  it("picks elevated entries with the exact catalog object", () => {
    const h = setup(false);
    h.menu.open();
    h.menu.pick({ shellId: "wsl:Ubuntu", wslDistro: "Ubuntu", action: "elevate" });
    expect(h.onSelectShell).toHaveBeenCalledWith(shells[2], "elevate");
  });

  it("offers runas non-elevated windows when the window is already elevated", () => {
    const h = setup(true);
    h.menu.open();
    const items = h.el.menu.querySelectorAll<HTMLButtonElement>(".menu-item");
    expect(items).toHaveLength(6);
    expect(items[0].dataset.action).toBe("new-tab");
    expect(items[3].dataset.action).toBe("deelevate");
    expect(items[3].dataset.shellId).toBe("powershell");
    expect(items[5].dataset.action).toBe("deelevate");
    expect(h.el.menu.textContent).toContain("Administrator");
    expect(h.el.menu.textContent).toContain("New tabs open as administrator");
    expect(h.el.menu.textContent).toContain("Run without admin rights");
    expect(h.el.menu.textContent).toContain("runas");
    expect(h.el.menu.textContent).not.toContain("Run as administrator");

    const state = h.menu.state();
    expect(state.items).toHaveLength(6);
    expect(state.items[4]).toMatchObject({
      index: 4,
      shellId: "cmd",
      wslDistro: null,
      action: "deelevate",
      label: "Command Prompt",
    });

    h.menu.pick({ shellId: "cmd", wslDistro: null, action: "deelevate" });
    expect(h.onSelectShell).toHaveBeenCalledWith(shells[1], "deelevate");
    expect(h.menu.isOpen()).toBe(false);
  });

  it("rejects picking before opening or with a missing item", () => {
    const h = setup(false);
    expect(() => h.menu.pick({ shellId: "cmd", wslDistro: null, action: "new-tab" })).toThrow(
      "Open the menu before picking an item.",
    );
    h.menu.open();
    expect(() => h.menu.pick({ shellId: "missing", wslDistro: null, action: "new-tab" })).toThrow(
      "Menu item not found.",
    );
  });

  it("handles item clicks, Escape, and outside pointerdown", () => {
    const h = setup(false);
    h.menu.open();
    const cmdItem = h.el.menu.querySelector<HTMLButtonElement>('[data-shell-id="cmd"]')!;
    cmdItem.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(h.onSelectShell).toHaveBeenCalledWith(shells[1], "new-tab");
    expect(h.menu.isOpen()).toBe(false);

    h.menu.toggle();
    expect(h.menu.isOpen()).toBe(true);
    h.el.button.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    expect(h.menu.isOpen()).toBe(true);
    document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    expect(h.menu.isOpen()).toBe(false);

    h.menu.open();
    h.el.menu.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    expect(h.menu.isOpen()).toBe(false);
    expect(document.activeElement).toBe(h.el.button);

    h.menu.toggle();
    h.menu.toggle();
    expect(h.menu.isOpen()).toBe(false);
  });

  it("stops handling outside clicks after destroy", () => {
    const h = setup(false);
    h.menu.open();
    h.menu.destroy();
    document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    expect(h.menu.isOpen()).toBe(true);
  });
});
