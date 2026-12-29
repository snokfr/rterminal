// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { ControlMenuTarget, ControlSearchTarget, ControlTabInfo } from "./control-bridge";
import { createControlHost, type ControlHostSources, type ControlTabSource } from "./control-host";
import type { ShellLaunch } from "./api";
import type { Tab } from "./tabs";
import { cmdShell, testShells } from "./test-fixtures";

const tabInfo: ControlTabInfo = {
  id: "t1",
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
  hasSelection: false,
};

function makeTab(): Tab {
  return {
    id: "t1",
    title: "Command Prompt",
    state: "running",
    exitCode: null,
    shellKind: "cmd",
    shellDetail: "cmd.exe",
    wslDistro: null,
    shell: cmdShell,
    launch: { shellId: "cmd", wslDistro: null },
    pane: null,
    view: {
      cols: 80,
      rows: 24,
      term: {
        buffer: {
          active: {
            length: 1,
            cursorX: 0,
            cursorY: 0,
            viewportY: 0,
            baseY: 0,
            getLine: () => ({ translateToString: () => "hello" }),
          },
        },
      },
      hasSelection: () => false,
      getSelection: () => "",
    },
    sentCols: 80,
    sentRows: 24,
    pendingInput: null,
    resizeTimer: 0,
  } as unknown as Tab;
}

function setup() {
  const tab = makeTab();
  const tabs = {
    activeTabId: "t1",
    lastShell: { shellId: "cmd", wslDistro: null } as ShellLaunch | null,
    allTabs: vi.fn(() => [tab]),
    defaultLaunch: vi.fn(() => ({ shellId: "powershell", wslDistro: null })),
    openTab: vi.fn(() => true),
    closeTab: vi.fn(async () => undefined),
    activateTab: vi.fn(),
    getTab: vi.fn((id: string) => (id === "t1" ? tab : undefined)),
    sendText: vi.fn(async () => ({ buffered: false, chars: 4 })),
    activeSelection: vi.fn(() => "selected"),
  };
  const search = {} as ControlSearchTarget;
  const menu = {} as ControlMenuTarget;
  const sources: ControlHostSources = {
    version: () => "0.1.0",
    elevated: () => true,
    shells: () => testShells,
    tabs: tabs as unknown as ControlTabSource,
    toasts: () => ["saved"],
    search,
    menu,
  };
  return { sources, tabs, search, menu, host: createControlHost(sources) };
}

describe("createControlHost", () => {
  it("exposes app and tab state through the control host", () => {
    const h = setup();
    expect(h.host.version()).toBe("0.1.0");
    expect(h.host.elevated()).toBe(true);
    expect(h.host.shells()).toBe(testShells);
    expect(h.host.activeTabId()).toBe("t1");
    expect(h.host.lastShell()).toEqual({ shellId: "cmd", wslDistro: null });
    expect(h.host.tabs()).toEqual([tabInfo]);
    expect(h.host.defaultLaunch()).toEqual({ shellId: "powershell", wslDistro: null });
    expect(h.host.hasShell({ shellId: "wsl", wslDistro: "Ubuntu" })).toBe(true);
    expect(h.host.hasShell({ shellId: "wsl", wslDistro: "Missing" })).toBe(false);
    expect(h.host.selection()).toBe("selected");
    expect(h.host.toasts()).toEqual(["saved"]);
    expect(h.host.search).toBe(h.search);
    expect(h.host.menu).toBe(h.menu);
  });

  it("forwards tab actions and builds text snapshots by tab ID", async () => {
    const h = setup();
    const launch = { shellId: "cmd", wslDistro: null };
    expect(h.host.openTab(launch, true)).toBe(true);
    expect(h.tabs.openTab).toHaveBeenCalledWith(launch, true);

    h.host.closeTab("t1");
    expect(h.tabs.closeTab).toHaveBeenCalledWith("t1");
    h.host.activateTab("t1");
    expect(h.tabs.activateTab).toHaveBeenCalledWith("t1", false);

    expect(h.host.terminalText("t1", 10)).toMatchObject({
      tabId: "t1",
      text: "hello",
      cols: 80,
      rows: 24,
      state: "running",
    });
    await expect(h.host.sendText("t1", "dir", true)).resolves.toEqual({
      buffered: false,
      chars: 4,
    });
    expect(h.tabs.sendText).toHaveBeenCalledWith(expect.objectContaining({ id: "t1" }), "dir", true);
  });

  it("throws a clear tab error for unknown tab IDs", () => {
    const h = setup();
    expect(() => h.host.terminalText("missing", 10)).toThrow("Tab not found: missing");
    expect(() => h.host.sendText("missing", "x", false)).toThrow("Tab not found: missing");
  });
});
