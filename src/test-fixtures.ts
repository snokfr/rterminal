import type { ShellInfo } from "./api";
import type { ControlTabInfo } from "./control-bridge";
import type { Tab } from "./tabs";

export const powershellShell: ShellInfo = {
  id: "powershell",
  kind: "powershell",
  label: "PowerShell",
  detail: "pwsh.exe",
  wslDistro: null,
};

export const cmdShell: ShellInfo = {
  id: "cmd",
  kind: "cmd",
  label: "Command Prompt",
  detail: "cmd.exe",
  wslDistro: null,
};

export const wslDefaultShell: ShellInfo = {
  id: "wsl",
  kind: "wsl",
  label: "WSL",
  detail: "Default distribution",
  wslDistro: null,
};

export const ubuntuShell: ShellInfo = {
  id: "wsl:Ubuntu",
  kind: "wsl",
  label: "Ubuntu",
  detail: "WSL distribution",
  wslDistro: "Ubuntu",
};

/** Four-shell catalog used by menu and admin-slot tests. */
export const menuShells: ShellInfo[] = [powershellShell, cmdShell, ubuntuShell];

/** Full catalog with a default WSL entry used by shell lookup and control tests. */
export const testShells: ShellInfo[] = [powershellShell, cmdShell, wslDefaultShell, ubuntuShell];

/** Control API tab snapshot with test defaults. */
export function controlTabInfo(overrides: Partial<ControlTabInfo> = {}): ControlTabInfo {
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

export interface FakeTabOptions {
  id?: string;
  title?: string;
  state?: Tab["state"];
  lines?: string[];
  selection?: string;
  shell?: ShellInfo;
  sentCols?: number;
  sentRows?: number;
}

/** Plain tab fixture with a minimal fake terminal buffer for snapshot and control host tests. */
export function fakeTab(options: FakeTabOptions = {}): Tab {
  const lines = options.lines ?? ["one", "two", "three", ""];
  const selection = options.selection ?? "";
  const shell = options.shell ?? cmdShell;
  return {
    id: options.id ?? "t1",
    title: options.title ?? "Command Prompt",
    state: options.state ?? "running",
    exitCode: null,
    shellKind: shell.kind,
    shellDetail: shell.detail,
    wslDistro: shell.wslDistro,
    shell,
    launch: { shellId: shell.id, wslDistro: shell.wslDistro },
    pane: null,
    view: {
      cols: 80,
      rows: 24,
      term: {
        buffer: {
          active: {
            length: lines.length,
            cursorX: 4,
            cursorY: 2,
            viewportY: 1,
            baseY: 0,
            getLine: (index: number) =>
              index < lines.length
                ? { translateToString: () => lines[index] }
                : undefined,
          },
        },
      },
      hasSelection: () => selection.length > 0,
      getSelection: () => selection,
    },
    sentCols: options.sentCols ?? 70,
    sentRows: options.sentRows ?? 20,
  } as unknown as Tab;
}
