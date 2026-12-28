import { describe, expect, it, vi } from "vitest";
import { TabStrip, type TabStripItem } from "./tab-strip";

function item(overrides: Partial<TabStripItem> = {}): TabStripItem {
  return {
    id: "t1",
    title: "PowerShell",
    state: "running",
    exitCode: null,
    shellKind: "powershell",
    shellDetail: "pwsh.exe",
    wslDistro: null,
    ...overrides,
  };
}

function setup() {
  document.body.innerHTML = `<div id="tabs" role="tablist"></div>`;
  const container = document.querySelector<HTMLElement>("#tabs")!;
  const host = { onActivateTab: vi.fn(), onCloseTab: vi.fn() };
  const strip = new TabStrip(container, host);
  strip.bind();
  return { container, host, strip };
}

describe("TabStrip", () => {
  it("renders active, starting, exited, and elevated states", () => {
    const h = setup();
    h.strip.render(
      [
        item({ id: "t1", title: "PowerShell", state: "running" }),
        item({
          id: "t2",
          title: "WSL · Ubuntu",
          shellKind: "wsl",
          shellDetail: "WSL distribution",
          wslDistro: "Ubuntu",
          state: "starting",
        }),
        item({
          id: "t3",
          title: "Command Prompt",
          shellKind: "cmd",
          shellDetail: "cmd.exe",
          state: "exited",
          exitCode: 7,
        }),
      ],
      "t1",
      true,
    );

    const tabs = h.container.querySelectorAll<HTMLElement>(".tab");
    expect(tabs).toHaveLength(3);
    expect(tabs[0].classList.contains("is-active")).toBe(true);
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    expect(tabs[0].title).toBe("PowerShell · pwsh.exe · Administrator");
    expect(tabs[0].querySelector(".tab-admin")).not.toBeNull();

    expect(tabs[1].classList.contains("is-starting")).toBe(true);
    expect(tabs[1].title).toBe("WSL · Ubuntu · Administrator · starting");
    expect(tabs[1].querySelector(".tab-spinner")).not.toBeNull();

    expect(tabs[2].classList.contains("is-exited")).toBe(true);
    expect(tabs[2].title).toBe(
      "Command Prompt · cmd.exe · Administrator · exited with code 7",
    );
    expect(tabs[2].querySelector<HTMLElement>(".tab-status")?.title).toBe(
      "Process exited with code 7",
    );
    expect(tabs[2].querySelector(".tab-admin")).not.toBeNull();
  });

  it("routes activation, close clicks, and middle clicks", () => {
    const h = setup();
    h.strip.render([item({ id: "t1" }), item({ id: "t2", title: "Second" })], "t1", false);
    const tabs = h.container.querySelectorAll<HTMLElement>(".tab");

    tabs[1].dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(h.host.onActivateTab).toHaveBeenCalledWith("t2");

    tabs[0].querySelector<HTMLButtonElement>(".tab-close")!.dispatchEvent(
      new MouseEvent("click", { bubbles: true }),
    );
    expect(h.host.onCloseTab).toHaveBeenCalledWith("t1");
    expect(h.host.onActivateTab).toHaveBeenCalledTimes(1);

    tabs[1].dispatchEvent(new MouseEvent("auxclick", { button: 1, bubbles: true }));
    expect(h.host.onCloseTab).toHaveBeenCalledTimes(2);
    expect(h.host.onCloseTab).toHaveBeenLastCalledWith("t2");
    expect(h.container.querySelector(".tab-admin")).toBeNull();
  });

  it("stops handling pointer events after destroy", () => {
    const h = setup();
    h.strip.render([item()], "t1", false);
    h.strip.destroy();
    h.container
      .querySelector<HTMLElement>(".tab")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(h.host.onActivateTab).not.toHaveBeenCalled();
  });
});
