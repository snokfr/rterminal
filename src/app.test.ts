import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const windowMock = vi.hoisted(() => ({
  onResized: vi.fn(),
  isMaximized: vi.fn(),
  setTitle: vi.fn(),
  minimize: vi.fn(),
  toggleMaximize: vi.fn(),
  close: vi.fn(),
  show: vi.fn(),
  setFocus: vi.fn(),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => windowMock,
}));

vi.mock("./terminal", async () => {
  const { MockTerminalView } = await import("./test-terminal");
  return { TerminalView: MockTerminalView };
});

vi.mock("./api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./api")>();
  return {
    ...actual,
    listenPtyOutput: vi.fn(),
    listenPtyExit: vi.fn(),
    listenControlRequests: vi.fn(),
    listenLaunchLate: vi.fn(),
  };
});

import { api, listenLaunchLate, listenPtyExit, listenPtyOutput } from "./api";
import { App } from "./app";
import { mockTerminalState } from "./test-terminal";
import { testShells } from "./test-fixtures";

const unlisteners = {
  output: vi.fn(),
  exit: vi.fn(),
  resize: vi.fn(),
  late: vi.fn(),
};

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function setupRoot(): HTMLDivElement {
  document.body.innerHTML = `<div id="app"></div>`;
  return document.querySelector<HTMLDivElement>("#app")!;
}

function key(keyValue: string, ctrlKey = false, shiftKey = false): KeyboardEvent {
  return new KeyboardEvent("keydown", {
    key: keyValue,
    ctrlKey,
    shiftKey,
    bubbles: true,
    cancelable: true,
  });
}

beforeEach(() => {
  mockTerminalState.views.length = 0;
  windowMock.onResized.mockReset().mockResolvedValue(unlisteners.resize);
  windowMock.isMaximized.mockReset().mockResolvedValue(false);
  windowMock.setTitle.mockReset().mockResolvedValue(undefined);
  windowMock.minimize.mockReset().mockResolvedValue(undefined);
  windowMock.toggleMaximize.mockReset().mockResolvedValue(undefined);
  windowMock.close.mockReset().mockResolvedValue(undefined);
  windowMock.show.mockReset().mockResolvedValue(undefined);
  windowMock.setFocus.mockReset().mockResolvedValue(undefined);
  unlisteners.output.mockReset();
  unlisteners.exit.mockReset();
  unlisteners.resize.mockReset();
  unlisteners.late.mockReset();
  vi.mocked(listenPtyOutput).mockReset().mockResolvedValue(unlisteners.output);
  vi.mocked(listenPtyExit).mockReset().mockResolvedValue(unlisteners.exit);
  vi.mocked(listenLaunchLate).mockReset().mockResolvedValue(unlisteners.late);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(): void {}
      disconnect(): void {}
      unobserve(): void {}
    },
  );

  vi.spyOn(api, "bootstrap").mockResolvedValue({
    version: "0.1.0",
    elevated: true,
    integrity: "high",
    launchShell: { shellId: "cmd", wslDistro: null },
    shells: testShells,
    controlEnabled: false,
  });
  vi.spyOn(api, "createSession").mockResolvedValue(undefined);
  vi.spyOn(api, "writeSession").mockResolvedValue(undefined);
  vi.spyOn(api, "resizeSession").mockResolvedValue(undefined);
  vi.spyOn(api, "closeSession").mockResolvedValue(undefined);
  vi.spyOn(api, "elevateShell").mockResolvedValue(undefined);
  vi.spyOn(api, "deelevateShell").mockResolvedValue(undefined);
  vi.spyOn(api, "openExternalUrl").mockResolvedValue(undefined);
  vi.spyOn(api, "clipboardWriteText").mockResolvedValue(undefined);
  vi.spyOn(api, "clipboardReadText").mockResolvedValue("");
});

afterEach(() => {
  window.dispatchEvent(new Event("beforeunload"));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("App", () => {
  it("renders the shell, admin slot, and first tab on init", async () => {
    const root = setupRoot();
    const app = new App(root);
    await app.init();
    await flush();

    expect(root.querySelector("#app-shell")).not.toBeNull();
    expect(windowMock.setTitle).toHaveBeenCalledWith("rterminal - Administrator");
    expect(root.querySelector(".admin-badge")?.textContent).toContain("Administrator");
    expect(root.querySelector("#standard-btn")?.textContent).toContain("No admin");
    expect(root.querySelectorAll(".tab")).toHaveLength(1);
    expect(mockTerminalState.views).toHaveLength(1);
    expect(api.createSession).toHaveBeenCalledWith(expect.any(String), "cmd", null, 80, 24);
    expect(windowMock.onResized).toHaveBeenCalledTimes(1);
  });

  it("routes global shortcuts, launches a no-admin window, and closes the window", async () => {
    const root = setupRoot();
    const app = new App(root);
    await app.init();
    await flush();

    window.dispatchEvent(key("T", true, true));
    await flush();
    expect(root.querySelectorAll(".tab")).toHaveLength(2);
    expect(mockTerminalState.views).toHaveLength(2);

    window.dispatchEvent(key("W", true, true));
    await flush();
    expect(root.querySelectorAll(".tab")).toHaveLength(1);
    expect(mockTerminalState.views[1].calls.dispose).toBe(1);

    root.querySelector<HTMLButtonElement>("#standard-btn")!.click();
    await flush();
    expect(api.deelevateShell).toHaveBeenCalledWith("cmd", null);
    expect(root.querySelector(".toast-text")?.textContent).toBe(
      "Opened a new window without administrator rights.",
    );

    window.dispatchEvent(key("W", true, true));
    await flush();
    expect(windowMock.close).toHaveBeenCalledTimes(1);
  });

  it("routes context-menu clipboard actions and external links", async () => {
    const root = setupRoot();
    const app = new App(root);
    await app.init();
    await flush();

    const tabId = vi.mocked(api.createSession).mock.calls[0][0];
    const pane = root.querySelector<HTMLElement>(`.terminal-pane[data-tab-id="${tabId}"]`)!;
    const xterm = document.createElement("div");
    xterm.className = "xterm";
    pane.append(xterm);
    const view = mockTerminalState.views[0];

    view.selection = "copy me";
    const copyEvent = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    xterm.dispatchEvent(copyEvent);
    await flush();
    expect(copyEvent.defaultPrevented).toBe(true);
    expect(api.clipboardWriteText).toHaveBeenCalledWith("copy me");

    view.selection = "";
    vi.mocked(api.clipboardReadText).mockResolvedValue("paste me");
    xterm.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await flush();
    expect(view.calls.pasted).toEqual(["paste me"]);
    expect(view.calls.focus).toBeGreaterThan(0);

    view.callbacks.onOpenLink("https://example.com");
    await flush();
    expect(api.openExternalUrl).toHaveBeenCalledWith("https://example.com");
  });

  it("removes listeners and disposes terminals when the window unloads", async () => {
    const root = setupRoot();
    const app = new App(root);
    await app.init();
    await flush();

    window.dispatchEvent(new Event("beforeunload"));
    await flush();

    expect(unlisteners.output).toHaveBeenCalledTimes(1);
    expect(unlisteners.exit).toHaveBeenCalledTimes(1);
    expect(unlisteners.resize).toHaveBeenCalledTimes(1);
    expect(unlisteners.late).toHaveBeenCalledTimes(1);
    expect(mockTerminalState.views[0].calls.dispose).toBe(1);
  });

  it("shows a toast when a slow launch reports its outcome later", async () => {
    const root = setupRoot();
    const app = new App(root);
    await app.init();
    await flush();

    const onLate = vi.mocked(listenLaunchLate).mock.calls[0][0];
    onLate("The new window finished starting after a delay.");
    expect(root.querySelector(".toast-text")?.textContent).toBe(
      "The new window finished starting after a delay.",
    );
  });
});
