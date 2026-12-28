import { afterEach, describe, expect, it, vi } from "vitest";
import type { ShellInfo, ShellLaunch } from "./api";
import { findShell } from "./shell-meta";
import {
  ControlBridge,
  type ControlHost,
  type ControlMenuItemInfo,
  type ControlTabInfo,
} from "./control-bridge";

const shells: ShellInfo[] = [
  { id: "powershell", kind: "powershell", label: "PowerShell", detail: "pwsh.exe", wslDistro: null },
  { id: "cmd", kind: "cmd", label: "Command Prompt", detail: "cmd.exe", wslDistro: null },
  { id: "wsl", kind: "wsl", label: "WSL", detail: "Default distribution", wslDistro: null },
  { id: "wsl:Ubuntu", kind: "wsl", label: "Ubuntu", detail: "WSL distribution", wslDistro: "Ubuntu" },
];

function tab(overrides: Partial<ControlTabInfo> = {}): ControlTabInfo {
  return {
    id: "t1",
    title: "PowerShell",
    shellId: "powershell",
    shellKind: "powershell",
    shellLabel: "PowerShell",
    shellDetail: "pwsh.exe",
    wslDistro: null,
    state: "running",
    exitCode: null,
    active: false,
    cols: 80,
    rows: 24,
    sentCols: 80,
    sentRows: 24,
    hasSelection: false,
    ...overrides,
  };
}

function setup() {
  const state: {
    tabs: ControlTabInfo[];
    activeId: string | null;
    lastShell: ShellLaunch | null;
    menuOpen: boolean;
    searchOpen: boolean;
  } = {
    tabs: [tab({ id: "t1", active: true }), tab({ id: "t2" })],
    activeId: "t1",
    lastShell: { shellId: "powershell", wslDistro: null },
    menuOpen: false,
    searchOpen: false,
  };

  const search = {
    open: vi.fn(() => {
      state.searchOpen = true;
    }),
    close: vi.fn(() => {
      state.searchOpen = false;
    }),
    toggle: vi.fn(),
    isOpen: vi.fn(() => state.searchOpen),
    query: vi.fn(() => "query-text"),
    count: vi.fn(() => "1/2"),
    noResults: vi.fn(() => false),
    setQuery: vi.fn(),
    step: vi.fn(),
  };

  const menuItems: ControlMenuItemInfo[] = [
    { index: 0, shellId: "cmd", wslDistro: null, action: "new-tab", label: "Command Prompt", detail: "cmd.exe" },
  ];
  const menu = {
    open: vi.fn(() => {
      state.menuOpen = true;
    }),
    close: vi.fn(() => {
      state.menuOpen = false;
    }),
    toggle: vi.fn(),
    isOpen: vi.fn(() => state.menuOpen),
    state: vi.fn(() => ({ open: state.menuOpen, items: state.menuOpen ? menuItems : [] })),
    pick: vi.fn(),
  };

  const openTab = vi.fn((launch: ShellLaunch, updateLastShell: boolean) => {
    if (launch.shellId === "fail") {
      return false;
    }
    state.activeId = "t-new";
    state.tabs = [...state.tabs, tab({ id: "t-new", title: launch.shellId, active: true })];
    if (updateLastShell) {
      state.lastShell = launch;
    }
    return true;
  });
  const closeTab = vi.fn((id: string) => {
    state.tabs = state.tabs.filter((item) => item.id !== id);
    if (state.activeId === id) {
      state.activeId = state.tabs[0]?.id ?? null;
    }
  });
  const activateTab = vi.fn((id: string) => {
    state.activeId = id;
    state.tabs = state.tabs.map((item) => ({ ...item, active: item.id === id }));
  });
  const terminalText = vi.fn((tabId: string, maxLines: number) => ({
    tabId,
    maxLines,
    text: "hello",
  }));
  const sendText = vi.fn(async (_tabId: string, text: string, appendNewline: boolean) => ({
    buffered: false,
    chars: text.length + (appendNewline ? 1 : 0),
  }));

  const host: ControlHost = {
    version: () => "0.1.0",
    elevated: () => false,
    shells: () => shells,
    activeTabId: () => state.activeId,
    lastShell: () => state.lastShell,
    tabs: () => state.tabs,
    defaultLaunch: () => (state.lastShell ? null : { shellId: "cmd", wslDistro: null }),
    hasShell: (launch) => Boolean(findShell(shells, launch)),
    openTab,
    closeTab,
    activateTab,
    terminalText,
    sendText,
    selection: () => "selected text",
    toasts: () => ["one toast"],
    search: search as unknown as ControlHost["search"],
    menu: menu as unknown as ControlHost["menu"],
  };

  const respond = vi.fn(async () => undefined);
  const bridge = new ControlBridge(host, respond);
  return { state, search, menu, openTab, closeTab, activateTab, terminalText, sendText, respond, bridge };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("ControlBridge", () => {
  it("returns the complete state snapshot", async () => {
    const h = setup();
    const data = (await h.bridge.execute("state", null)) as Record<string, unknown>;
    expect(data.version).toBe("0.1.0");
    expect(data.elevated).toBe(false);
    expect(data.activeTabId).toBe("t1");
    expect(data.lastShell).toEqual({ shellId: "powershell", wslDistro: null });
    expect(data.tabs).toBe(h.state.tabs);
    expect(data.shells).toBe(shells);
    expect(data.search).toEqual({
      open: false,
      query: "query-text",
      count: "1/2",
      noResults: false,
      activeTabId: "t1",
    });
    expect(data.menu).toEqual({ open: false, items: [] });
    expect(data.toasts).toEqual(["one toast"]);
    expect(data.selection).toBe("selected text");
    expect(data.diagnostics).toEqual([]);
  });

  it("validates terminal_text arguments and resolves tabs", async () => {
    const h = setup();
    expect(await h.bridge.execute("terminal_text", {})).toEqual({
      tabId: "t1",
      maxLines: 2000,
      text: "hello",
    });
    await h.bridge.execute("terminal_text", { tabId: "t2", maxLines: 999999 });
    expect(h.terminalText).toHaveBeenLastCalledWith("t2", 20000);
    await expect(h.bridge.execute("terminal_text", { tabId: "nope" })).rejects.toThrow(
      "Tab not found: nope",
    );
    h.state.activeId = null;
    h.state.tabs = [];
    await expect(h.bridge.execute("terminal_text", {})).rejects.toThrow(
      "There is no active tab.",
    );
  });

  it("sends text with validation and rejects exited tabs", async () => {
    const h = setup();
    expect(await h.bridge.execute("send_text", { text: "dir", appendNewline: true })).toEqual({
      tabId: "t1",
      sent: true,
      buffered: false,
      chars: 4,
    });
    expect(h.sendText).toHaveBeenCalledWith("t1", "dir", true);
    await expect(h.bridge.execute("send_text", { text: "" })).rejects.toThrow(
      "text must be a non-empty string.",
    );
    h.state.tabs[0].state = "exited";
    await expect(h.bridge.execute("send_text", { text: "dir" })).rejects.toThrow(
      "The shell in this tab has exited.",
    );
    expect(h.sendText).toHaveBeenCalledTimes(1);
  });

  it("opens new tabs only for shells in the catalog", async () => {
    const h = setup();
    expect(await h.bridge.execute("new_tab", {})).toEqual({
      tabId: "t-new",
      opened: true,
    });
    expect(h.openTab).toHaveBeenLastCalledWith(
      { shellId: "powershell", wslDistro: null },
      false,
    );
    await h.bridge.execute("new_tab", { shellId: "cmd" });
    expect(h.openTab).toHaveBeenLastCalledWith({ shellId: "cmd", wslDistro: null }, true);
    await h.bridge.execute("new_tab", { shellId: "wsl", wslDistro: "Ubuntu" });
    expect(h.openTab).toHaveBeenLastCalledWith(
      { shellId: "wsl", wslDistro: "Ubuntu" },
      true,
    );
    await expect(h.bridge.execute("new_tab", { shellId: "nope" })).rejects.toThrow(
      "Shell is not available: nope",
    );
    h.state.lastShell = null;
    h.state.tabs = [tab({ id: "t1", active: true })];
    h.state.activeId = "t1";
    expect(await h.bridge.execute("new_tab", {})).toEqual({ tabId: "t-new", opened: true });
    expect(h.openTab).toHaveBeenLastCalledWith(
      { shellId: "cmd", wslDistro: null },
      false,
    );
  });

  it("reports when a tab cannot be opened", async () => {
    const h = setup();
    h.openTab.mockReturnValueOnce(false);
    await expect(h.bridge.execute("new_tab", {})).rejects.toThrow("Could not open the tab.");
  });

  it("closes tabs immediately, but delays closing the last tab", async () => {
    const h = setup();
    vi.useFakeTimers();
    expect(await h.bridge.execute("close_tab", { tabId: "t2" })).toEqual({
      tabId: "t2",
      closed: true,
      remainingTabs: 1,
      closingWindow: false,
    });
    expect(h.closeTab).toHaveBeenCalledWith("t2");

    h.state.tabs = [tab({ id: "t1", active: true })];
    h.state.activeId = "t1";
    expect(await h.bridge.execute("close_tab", {})).toEqual({
      tabId: "t1",
      closed: true,
      remainingTabs: 0,
      closingWindow: true,
    });
    expect(h.closeTab).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(59);
    expect(h.closeTab).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(h.closeTab).toHaveBeenCalledTimes(2);
    expect(h.closeTab).toHaveBeenLastCalledWith("t1");
  });

  it("selects tabs by id or index and rejects invalid targets", async () => {
    const h = setup();
    expect(await h.bridge.execute("select_tab", { index: 1 })).toEqual({
      tabId: "t2",
      activeTabId: "t2",
    });
    expect(await h.bridge.execute("select_tab", { tabId: "t1" })).toEqual({
      tabId: "t1",
      activeTabId: "t1",
    });
    await expect(h.bridge.execute("select_tab", { tabId: "nope" })).rejects.toThrow(
      "Tab not found.",
    );
    await expect(h.bridge.execute("select_tab", { index: 9 })).rejects.toThrow("Tab not found.");
    await expect(h.bridge.execute("select_tab", {})).rejects.toThrow("Provide tabId or index.");
  });

  it("dispatches shortcut key events on window", async () => {
    const h = setup();
    const listener = (event: KeyboardEvent): void => {
      if (event.ctrlKey && event.shiftKey && event.key === "T") {
        event.preventDefault();
      }
    };
    window.addEventListener("keydown", listener);
    try {
      expect(await h.bridge.execute("shortcut", { keys: ["ctrl", "shift", "t"] })).toEqual({
        dispatched: true,
        key: "T",
        ctrlKey: true,
        shiftKey: true,
        altKey: false,
        metaKey: false,
        defaultPrevented: true,
        activeTabId: "t1",
        tabCount: 2,
      });
    } finally {
      window.removeEventListener("keydown", listener);
    }
    await expect(h.bridge.execute("shortcut", { keys: ["ctrl"] })).rejects.toThrow(
      "non-modifier key",
    );
  });

  it("drives search operations and validates state", async () => {
    const h = setup();
    const queried = (await h.bridge.execute("search", { operation: "query", query: "BETA" })) as Record<string, unknown>;
    expect(h.search.setQuery).toHaveBeenCalledWith("BETA");
    expect(queried.open).toBe(false);
    expect(queried.query).toBe("query-text");
    await expect(h.bridge.execute("search", { operation: "next" })).rejects.toThrow(
      "Search is not open.",
    );
    await h.bridge.execute("search", { operation: "open" });
    expect(h.search.open).toHaveBeenCalled();
    expect(h.state.searchOpen).toBe(true);
    await h.bridge.execute("search", { operation: "next" });
    expect(h.search.step).toHaveBeenLastCalledWith(false);
    await h.bridge.execute("search", { operation: "previous" });
    expect(h.search.step).toHaveBeenLastCalledWith(true);
    await h.bridge.execute("search", { operation: "toggle" });
    expect(h.search.toggle).toHaveBeenCalled();
    const closed = (await h.bridge.execute("search", { operation: "close" })) as Record<string, unknown>;
    expect(h.search.close).toHaveBeenCalledWith(false);
    expect(closed.open).toBe(false);
    await expect(h.bridge.execute("search", { operation: "bogus" })).rejects.toThrow(
      "Unknown search operation: bogus",
    );
    h.state.activeId = null;
    await expect(h.bridge.execute("search", { operation: "open" })).rejects.toThrow(
      "There is no active tab.",
    );
  });

  it("drives menu operations and validates picking", async () => {
    const h = setup();
    await h.bridge.execute("menu", { operation: "open" });
    expect(h.menu.open).toHaveBeenCalled();
    const opened = (await h.bridge.execute("menu", { operation: "pick", shellId: "cmd" })) as {
      open: boolean;
      items: ControlMenuItemInfo[];
    };
    expect(opened.open).toBe(true);
    expect(h.menu.pick).toHaveBeenCalledWith({
      shellId: "cmd",
      wslDistro: null,
      action: "new-tab",
    });
    await h.bridge.execute("menu", { operation: "toggle" });
    expect(h.menu.toggle).toHaveBeenCalled();
    await h.bridge.execute("menu", { operation: "close" });
    expect(h.menu.close).toHaveBeenCalledWith(false);
    expect(h.menu.isOpen()).toBe(false);
    await expect(h.bridge.execute("menu", { operation: "pick" })).rejects.toThrow(
      "Open the menu before picking an item.",
    );
    await expect(h.bridge.execute("menu", { operation: "bogus" })).rejects.toThrow(
      "Unknown menu operation: bogus",
    );
  });

  it("rejects unknown actions", async () => {
    const h = setup();
    await expect(h.bridge.execute("nope", {})).rejects.toThrow("Unknown control action: nope");
  });

  it("answers control requests with data or an error message", async () => {
    const h = setup();
    await h.bridge.handleRequest({ requestId: "1", action: "state", args: {} });
    expect(h.respond).toHaveBeenCalledWith("1", true, expect.any(Object), null);
    await h.bridge.handleRequest({ requestId: "2", action: "terminal_text", args: { tabId: "nope" } });
    expect(h.respond).toHaveBeenLastCalledWith("2", false, null, "Tab not found: nope");
  });

  it("ignores failures while sending an error response", async () => {
    const h = setup();
    const failing = new ControlBridge({} as ControlHost, async () => {
      throw new Error("window closing");
    });
    await expect(
      failing.handleRequest({ requestId: "1", action: "state", args: {} }),
    ).resolves.toBeUndefined();
    expect(h.respond).not.toHaveBeenCalled();
  });

  it("collects diagnostics only while enabled and restores console", async () => {
    const h = setup();
    const rawWarn = console.warn;
    const rawError = console.error;
    const warnOutput = vi.fn();
    const errorOutput = vi.fn();
    console.warn = warnOutput;
    console.error = errorOutput;
    h.bridge.enableDiagnostics();
    console.warn("careful", new Error("boom"));
    console.error("broken");
    expect(h.bridge.diagnosticsSnapshot()).toEqual(["warn: careful boom", "error: broken"]);
    expect(warnOutput).toHaveBeenCalledTimes(1);
    expect(errorOutput).toHaveBeenCalledTimes(1);
    h.bridge.destroy();
    expect(console.warn).toBe(warnOutput);
    expect(console.error).toBe(errorOutput);
    console.warn("after");
    expect(h.bridge.diagnosticsSnapshot()).toEqual(["warn: careful boom", "error: broken"]);
    console.warn = rawWarn;
    console.error = rawError;
  });
});
