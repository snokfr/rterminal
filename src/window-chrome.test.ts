import { afterEach, describe, expect, it, vi } from "vitest";
import { WindowChrome, type WindowChromeApi } from "./window-chrome";

const activeChromes: WindowChrome[] = [];

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function setup(elevated = true, maximized = false) {
  document.body.innerHTML = `
    <div id="shell">
      <button id="min"></button>
      <button id="max"></button>
      <button id="close"></button>
    </div>
  `;
  const el = {
    shell: document.querySelector<HTMLElement>("#shell")!,
    minBtn: document.querySelector<HTMLButtonElement>("#min")!,
    maxBtn: document.querySelector<HTMLButtonElement>("#max")!,
    closeBtn: document.querySelector<HTMLButtonElement>("#close")!,
  };
  const state = { maximized };
  const win: WindowChromeApi = {
    minimize: vi.fn(async () => undefined),
    toggleMaximize: vi.fn(async () => undefined),
    isMaximized: vi.fn(async () => state.maximized),
    close: vi.fn(async () => undefined),
    setTitle: vi.fn(async () => undefined),
  };
  const notify = vi.fn();
  const chrome = new WindowChrome(el, win, notify);
  chrome.init(elevated);
  activeChromes.push(chrome);
  return { el, win, notify, chrome, state };
}

afterEach(() => {
  while (activeChromes.length > 0) {
    activeChromes.pop()!.destroy();
  }
  document.body.replaceChildren();
});

describe("WindowChrome", () => {
  it("applies the elevated title and dataset on init", async () => {
    const h = setup(true);
    await flush();

    expect(h.el.shell.classList.contains("is-elevated")).toBe(true);
    expect(document.documentElement.dataset.elevated).toBe("true");
    expect(document.title).toBe("rterminal - Administrator");
    expect(h.win.setTitle).toHaveBeenCalledWith("rterminal - Administrator");
    expect(h.el.maxBtn.getAttribute("aria-label")).toBe("Maximize");
    expect(h.win.isMaximized).toHaveBeenCalledTimes(1);
  });

  it("uses the plain title for a window without admin rights", async () => {
    const h = setup(false);
    await flush();

    expect(h.el.shell.classList.contains("is-elevated")).toBe(false);
    expect(document.documentElement.dataset.elevated).toBe("false");
    expect(document.title).toBe("rterminal");
    expect(h.win.setTitle).toHaveBeenCalledWith("rterminal");
  });

  it("routes minimize, maximize, and close button clicks", async () => {
    const h = setup(true, true);
    await flush();
    expect(h.el.maxBtn.getAttribute("aria-label")).toBe("Restore");
    expect(h.el.maxBtn.title).toBe("Restore");
    expect(h.el.shell.classList.contains("is-maximized")).toBe(true);

    h.el.minBtn.click();
    expect(h.win.minimize).toHaveBeenCalledTimes(1);

    h.state.maximized = false;
    h.el.maxBtn.click();
    await flush();
    expect(h.win.toggleMaximize).toHaveBeenCalledTimes(1);
    expect(h.el.shell.classList.contains("is-maximized")).toBe(false);
    expect(h.el.maxBtn.getAttribute("aria-label")).toBe("Maximize");

    h.el.closeBtn.click();
    expect(h.win.close).toHaveBeenCalledTimes(1);
  });

  it("refreshes maximize state when the window is resized", async () => {
    const h = setup(true, false);
    await flush();
    h.state.maximized = true;

    h.chrome.handleResized();
    await flush();

    expect(h.el.maxBtn.getAttribute("aria-label")).toBe("Restore");
    expect(h.el.shell.classList.contains("is-maximized")).toBe(true);
  });

  it("reports window action and close failures as toasts", async () => {
    const h = setup();

    vi.mocked(h.win.minimize).mockRejectedValueOnce(new Error("minimize blocked"));
    h.el.minBtn.click();
    await flush();
    expect(h.notify).toHaveBeenCalledWith("Window action failed: minimize blocked");

    vi.mocked(h.win.close).mockRejectedValueOnce(new Error("close blocked"));
    await h.chrome.closeWindow();
    expect(h.notify).toHaveBeenCalledWith("Could not close the window: close blocked");
  });

  it("ignores maximize-state read errors and stops handling clicks after destroy", async () => {
    const h = setup();
    vi.mocked(h.win.isMaximized).mockRejectedValueOnce(new Error("no window"));
    h.chrome.handleResized();
    await flush();

    h.chrome.destroy();
    h.el.minBtn.click();
    h.el.maxBtn.click();
    h.el.closeBtn.click();
    expect(h.win.minimize).not.toHaveBeenCalled();
    expect(h.win.toggleMaximize).not.toHaveBeenCalled();
    expect(h.win.close).not.toHaveBeenCalled();
  });
});
