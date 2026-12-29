import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";
import type { TabStrip } from "./tab-strip";
import { TabManager, type TabManagerHost } from "./tabs";
import { mockTerminalState, type MockTerminalView } from "./test-terminal";
import { testShells } from "./test-fixtures";

vi.mock("./terminal", async () => {
  const { MockTerminalView } = await import("./test-terminal");
  return { TerminalView: MockTerminalView };
});

function views(): MockTerminalView[] {
  return mockTerminalState.views;
}

function makeHost(overrides: Partial<TabManagerHost> = {}) {
  const toast = vi.fn();
  const host: TabManagerHost = {
    shells: () => testShells,
    isElevated: () => false,
    onTabsChanged: vi.fn(),
    closeTransientUi: vi.fn(),
    showToast: toast,
    onOpenLink: vi.fn(),
    onSearchResults: vi.fn(),
    closeWindow: vi.fn(async () => undefined),
    ...overrides,
  };
  return { host, toast };
}

function makeStrip() {
  const render = vi.fn();
  const strip = { render } as unknown as TabStrip;
  return { strip, render };
}

function makeManager(overrides: Partial<TabManagerHost> = {}) {
  document.body.innerHTML = `<div id="terminals"></div>`;
  const terminals = document.querySelector<HTMLElement>("#terminals")!;
  const { host, toast } = makeHost(overrides);
  const { strip, render } = makeStrip();
  const manager = new TabManager(terminals, strip, host);
  return { manager, host, toast, render, terminals };
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

beforeEach(() => {
  mockTerminalState.views.length = 0;
  vi.spyOn(api, "createSession").mockResolvedValue();
  vi.spyOn(api, "writeSession").mockResolvedValue();
  vi.spyOn(api, "resizeSession").mockResolvedValue();
  vi.spyOn(api, "closeSession").mockResolvedValue();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("TabManager", () => {
  it("initializes a tab for the requested shell and starts its PTY", async () => {
    const h = makeManager();
    h.manager.init({ shellId: "cmd", wslDistro: null });

    const tab = h.manager.activeTab()!;
    expect(h.manager.count).toBe(1);
    expect(tab.title).toBe("Command Prompt");
    expect(tab.state).toBe("starting");
    expect(h.manager.activeTabId).toBe(tab.id);
    expect(api.createSession).toHaveBeenCalledWith(tab.id, "cmd", null, 80, 24);
    expect(tab.sentCols).toBe(80);
    expect(tab.sentRows).toBe(24);
    expect(h.render).toHaveBeenCalled();

    await flush();
    expect(tab.state).toBe("running");
  });

  it("opens default tabs with the last picked shell and rejects unknown shells", async () => {
    const h = makeManager();
    expect(h.manager.openTab({ shellId: "missing", wslDistro: null }, true)).toBe(false);
    expect(h.toast).toHaveBeenCalledWith("That shell is not available.");
    expect(h.manager.count).toBe(0);

    h.manager.init({ shellId: "cmd", wslDistro: null });
    await flush();
    h.manager.openTab({ shellId: "powershell", wslDistro: null }, true);
    await flush();
    h.manager.openDefaultTab();
    await flush();

    expect(h.manager.count).toBe(3);
    expect(h.manager.activeTab()?.title).toBe("PowerShell");
    expect(api.createSession).toHaveBeenLastCalledWith(
      expect.any(String),
      "powershell",
      null,
      80,
      24,
    );
  });

  it("buffers input while a session is starting and flushes it when ready", async () => {
    let resolveCreate!: () => void;
    vi.mocked(api.createSession).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveCreate = resolve;
        }),
    );
    const h = makeManager();
    h.manager.init({ shellId: "cmd", wslDistro: null });
    const tab = h.manager.activeTab()!;

    await expect(h.manager.sendText(tab, "dir", true)).resolves.toEqual({
      buffered: true,
      chars: 4,
    });
    expect(api.writeSession).not.toHaveBeenCalled();

    resolveCreate();
    await flush();

    expect(tab.state).toBe("running");
    expect(api.writeSession).toHaveBeenCalledTimes(1);
    expect(api.writeSession).toHaveBeenCalledWith(tab.id, "dir\r");
  });

  it("writes input to a running session, routes PTY output, and handles exit", async () => {
    const h = makeManager();
    h.manager.init({ shellId: "cmd", wslDistro: null });
    await flush();
    const tab = h.manager.activeTab()!;
    const view = views()[0];

    await expect(h.manager.sendText(tab, "echo hi", false)).resolves.toEqual({
      buffered: false,
      chars: 7,
    });
    expect(api.writeSession).toHaveBeenCalledWith(tab.id, "echo hi");

    h.manager.onOutput({ id: tab.id, data: btoa("hi") });
    expect(Array.from(view.calls.writes[0])).toEqual([104, 105]);
    h.manager.onOutput({ id: "unknown-tab", data: btoa("ignored") });
    expect(view.calls.writes).toHaveLength(1);

    h.manager.onExit({ id: tab.id, code: 3 });
    expect(tab.state).toBe("exited");
    expect(tab.exitCode).toBe(3);
    expect(view.calls.notices[0]).toContain("Process exited with code 3");
    await expect(h.manager.sendText(tab, "x", false)).rejects.toThrow("exited");
  });

  it("shows a start failure in the terminal and marks the tab exited", async () => {
    vi.mocked(api.createSession).mockRejectedValueOnce(new Error("ConPTY failed"));
    const h = makeManager();
    h.manager.init({ shellId: "cmd", wslDistro: null });
    await flush();

    const tab = h.manager.activeTab()!;
    const view = views()[0];
    expect(tab.state).toBe("exited");
    expect(tab.exitCode).toBeNull();
    expect(view.calls.notices[0]).toContain("Could not start Command Prompt.");
    expect(view.calls.notices[0]).toContain("ConPTY failed");
  });

  it("closes the late backend session when a starting tab closes first", async () => {
    let resolveCreate!: () => void;
    vi.mocked(api.createSession).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveCreate = resolve;
        }),
    );
    const h = makeManager();
    h.manager.init({ shellId: "cmd", wslDistro: null });
    const tab = h.manager.activeTab()!;

    await h.manager.closeTab(tab.id);
    expect(api.closeSession).toHaveBeenCalledWith(tab.id);
    expect(views()[0].calls.dispose).toBe(1);

    resolveCreate();
    await flush();
    expect(api.closeSession).toHaveBeenCalledTimes(2);
    expect(api.closeSession).toHaveBeenLastCalledWith(tab.id);
  });

  it("closes tabs, switches to a neighbor, and closes the window after the last tab", async () => {
    const h = makeManager();
    h.manager.init({ shellId: "cmd", wslDistro: null });
    await flush();
    const first = h.manager.activeTab()!;
    h.manager.openTab({ shellId: "powershell", wslDistro: null }, true);
    await flush();
    const second = h.manager.activeTab()!;

    await h.manager.closeTab(second.id);
    expect(h.manager.activeTabId).toBe(first.id);
    expect(h.manager.count).toBe(1);
    expect(views()[1].calls.dispose).toBe(1);
    expect(views()[0].calls.focus).toBeGreaterThan(1);
    expect(h.host.closeWindow).not.toHaveBeenCalled();

    await h.manager.closeTab(first.id);
    expect(h.manager.count).toBe(0);
    expect(h.manager.activeTabId).toBeNull();
    expect(api.closeSession).toHaveBeenCalledWith(first.id);
    expect(api.closeSession).toHaveBeenCalledWith(second.id);
    expect(h.host.closeWindow).toHaveBeenCalledTimes(1);
  });

  it("cycles tabs, selects by index, and routes link and search callbacks", async () => {
    const h = makeManager();
    h.manager.init({ shellId: "cmd", wslDistro: null });
    await flush();
    h.manager.openTab({ shellId: "powershell", wslDistro: null }, true);
    await flush();
    h.manager.openTab({ shellId: "wsl", wslDistro: null }, true);
    await flush();
    const ids = h.manager.controlTabs().map((tab) => tab.id);
    expect(h.manager.activeTabId).toBe(ids[2]);

    h.manager.cycleTab(1);
    expect(h.manager.activeTabId).toBe(ids[0]);
    h.manager.cycleTab(-1);
    expect(h.manager.activeTabId).toBe(ids[2]);
    h.manager.selectTabByIndex(1);
    expect(h.manager.activeTabId).toBe(ids[1]);
    h.manager.selectTabByIndex(99);
    expect(h.manager.activeTabId).toBe(ids[1]);

    const activeView = views()[1];
    activeView.callbacks.onOpenLink("https://example.com");
    expect(h.host.onOpenLink).toHaveBeenCalledWith("https://example.com");
    const result = { resultIndex: 0, resultCount: 2 };
    activeView.callbacks.onSearchResults(result);
    expect(h.host.onSearchResults).toHaveBeenCalledWith(ids[1], result);
  });

  it("debounces resize events and sends only changed sizes", async () => {
    vi.useFakeTimers();
    const h = makeManager();
    h.manager.init({ shellId: "cmd", wslDistro: null });
    await flush();
    const tab = h.manager.activeTab()!;
    const view = views()[0];
    view.cols = 100;
    view.rows = 30;

    view.callbacks.onResize(100, 30);
    expect(api.resizeSession).not.toHaveBeenCalled();
    vi.advanceTimersByTime(24);
    expect(api.resizeSession).toHaveBeenCalledWith(tab.id, 100, 30);
    expect(tab.sentCols).toBe(100);
    expect(tab.sentRows).toBe(30);

    view.callbacks.onResize(100, 30);
    vi.advanceTimersByTime(24);
    expect(api.resizeSession).toHaveBeenCalledTimes(1);
  });

  it("exposes terminal text and control tab snapshots", async () => {
    const h = makeManager();
    h.manager.init({ shellId: "cmd", wslDistro: null });
    await flush();
    const tab = h.manager.activeTab()!;
    const view = views()[0];
    view.selection = "wor";

    expect(h.manager.activeSelection()).toBe("wor");
    const text = h.manager.terminalText(tab, 1);
    expect(text).toMatchObject({
      tabId: tab.id,
      title: "Command Prompt",
      state: "running",
      exitCode: null,
      cols: 80,
      rows: 24,
      totalLines: 2,
      startLine: 1,
      cursorX: 3,
      cursorY: 1,
      viewportY: 0,
      baseY: 0,
      hasSelection: true,
      selection: "wor",
      text: "world",
    });
    expect(h.manager.terminalText(tab, 10).text).toBe("hello\nworld");

    expect(h.manager.controlTabs()).toEqual([
      {
        id: tab.id,
        title: "Command Prompt",
        shellId: "cmd",
        shellKind: "cmd",
        shellLabel: "Command Prompt",
        shellDetail: "cmd.exe",
        wslDistro: null,
        state: "running",
        exitCode: null,
        active: true,
        cols: 80,
        rows: 24,
        sentCols: 80,
        sentRows: 24,
        hasSelection: true,
      },
    ]);
  });
});
