import { api, errorMessage } from "./api";
import type { ControlRequestPayload, ShellInfo, ShellLaunch } from "./api";
import {
  controlArgs,
  parseMenuArgs,
  parseNewTabArgs,
  parseSearchArgs,
  parseSelectTabArgs,
  parseSendTextArgs,
  parseShortcutKeys,
  parseTerminalTextArgs,
  tabIdArg,
  type ControlArgs,
} from "./control-args";

export interface ControlTabInfo {
  id: string;
  title: string;
  shellId: string;
  shellKind: string;
  shellLabel: string;
  shellDetail: string;
  wslDistro: string | null;
  state: string;
  exitCode: number | null;
  active: boolean;
  cols: number;
  rows: number;
  sentCols: number;
  sentRows: number;
  hasSelection: boolean;
}

export interface ControlSearchTarget {
  open(): void;
  close(refocusTerminal: boolean): void;
  toggle(): void;
  isOpen(): boolean;
  query(): string;
  count(): string;
  noResults(): boolean;
  setQuery(value: string): void;
  step(backwards: boolean): void;
}

export interface ControlMenuItemInfo {
  index: number;
  shellId: string;
  wslDistro: string | null;
  action: string;
  label: string;
  detail: string;
}

export interface ControlMenuTarget {
  open(): void;
  close(focusButton: boolean): void;
  toggle(): void;
  isOpen(): boolean;
  state(): { open: boolean; items: ControlMenuItemInfo[] };
  pick(filters: {
    shellId: string | null;
    wslDistro: string | null;
    action: string;
  }): void;
}

/** Everything the control bridge needs from the app, without touching its private state. */
export interface ControlHost {
  version(): string;
  elevated(): boolean;
  shells(): readonly ShellInfo[];
  activeTabId(): string | null;
  lastShell(): ShellLaunch | null;
  tabs(): ControlTabInfo[];
  defaultLaunch(): ShellLaunch | null;
  hasShell(launch: ShellLaunch): boolean;
  openTab(launch: ShellLaunch, updateLastShell: boolean): boolean;
  closeTab(id: string): void;
  activateTab(id: string): void;
  terminalText(tabId: string, maxLines: number): Record<string, unknown>;
  sendText(
    tabId: string,
    text: string,
    appendNewline: boolean,
  ): Promise<{ buffered: boolean; chars: number }>;
  selection(): string;
  toasts(): string[];
  search: ControlSearchTarget;
  menu: ControlMenuTarget;
}

export type ControlResponder = (
  requestId: string,
  ok: boolean,
  data: unknown,
  error: string | null,
) => Promise<void>;

const MAX_DIAGNOSTICS = 40;

/**
 * Handles control API requests in the page: validates arguments, dispatches one
 * action, and answers Rust through `control_respond`. Diagnostics collection is only
 * installed when `enableDiagnostics()` is called for a control-enabled run.
 */
export class ControlBridge {
  private readonly diagnostics: string[] = [];
  private restoreConsole: (() => void) | null = null;

  constructor(
    private readonly host: ControlHost,
    private readonly respondFn: ControlResponder = api.controlRespond,
  ) {}

  /** Wrap console warn/error and window error hooks; safe to call once. */
  enableDiagnostics(): void {
    if (this.restoreConsole) {
      return;
    }
    const rawWarn = console.warn;
    const rawError = console.error;
    const originalWarn = rawWarn.bind(console);
    const originalError = rawError.bind(console);
    console.warn = (...values: unknown[]) => {
      this.record("warn", values);
      originalWarn(...values);
    };
    console.error = (...values: unknown[]) => {
      this.record("error", values);
      originalError(...values);
    };
    window.addEventListener("error", this.onWindowError);
    window.addEventListener("unhandledrejection", this.onUnhandledRejection);
    this.restoreConsole = () => {
      console.warn = rawWarn;
      console.error = rawError;
      window.removeEventListener("error", this.onWindowError);
      window.removeEventListener("unhandledrejection", this.onUnhandledRejection);
    };
  }

  destroy(): void {
    this.restoreConsole?.();
    this.restoreConsole = null;
  }

  diagnosticsSnapshot(): string[] {
    return [...this.diagnostics];
  }

  async handleRequest(payload: ControlRequestPayload): Promise<void> {
    try {
      const data = await this.execute(payload.action, payload.args);
      await this.respondFn(payload.requestId, true, data ?? null, null);
    } catch (error) {
      try {
        await this.respondFn(payload.requestId, false, null, errorMessage(error));
      } catch {
        // The request may have timed out or the window may be closing.
      }
    }
  }

  async execute(action: string, rawArgs: unknown): Promise<unknown> {
    const args = controlArgs(rawArgs);
    switch (action) {
      case "state":
        return this.state();
      case "terminal_text":
        return this.terminalText(args);
      case "new_tab":
        return this.newTab(args);
      case "close_tab":
        return this.closeTab(args);
      case "select_tab":
        return this.selectTab(args);
      case "send_text":
        return this.sendText(args);
      case "shortcut":
        return this.shortcut(args);
      case "search":
        return this.search(args);
      case "menu":
        return this.menu(args);
      default:
        throw new Error(`Unknown control action: ${action}`);
    }
  }

  private state(): Record<string, unknown> {
    return {
      version: this.host.version(),
      elevated: this.host.elevated(),
      activeTabId: this.host.activeTabId(),
      lastShell: this.host.lastShell(),
      tabs: this.host.tabs(),
      shells: this.host.shells(),
      search: this.searchState(),
      menu: this.host.menu.state(),
      toasts: this.host.toasts(),
      selection: this.host.selection(),
      diagnostics: this.diagnosticsSnapshot(),
    };
  }

  private terminalText(args: ControlArgs): Record<string, unknown> {
    const tab = this.findTab(tabIdArg(args));
    const { maxLines } = parseTerminalTextArgs(args);
    return this.host.terminalText(tab.id, maxLines);
  }

  private newTab(args: ControlArgs): Record<string, unknown> {
    const { shellId, wslDistro, explicit } = parseNewTabArgs(args);
    let launch: ShellLaunch | null;
    if (shellId !== null) {
      launch = { shellId, wslDistro };
    } else {
      launch = this.host.lastShell() ?? this.host.defaultLaunch();
    }
    if (!launch) {
      throw new Error("No shell is available.");
    }
    if (!this.host.hasShell(launch)) {
      throw new Error(`Shell is not available: ${launch.shellId}`);
    }
    if (!this.host.openTab(launch, explicit)) {
      throw new Error("Could not open the tab.");
    }
    return { tabId: this.host.activeTabId(), opened: true };
  }

  private closeTab(args: ControlArgs): Record<string, unknown> {
    const tab = this.findTab(tabIdArg(args));
    const remainingTabs = this.host.tabs().length - 1;
    if (remainingTabs === 0) {
      // Let controlRespond reach the HTTP client before the window starts to close.
      window.setTimeout(() => {
        this.host.closeTab(tab.id);
      }, 60);
    } else {
      this.host.closeTab(tab.id);
    }
    return {
      tabId: tab.id,
      closed: true,
      remainingTabs,
      closingWindow: remainingTabs === 0,
    };
  }

  private selectTab(args: ControlArgs): Record<string, unknown> {
    const parsed = parseSelectTabArgs(args);
    let tab: ControlTabInfo | undefined;
    if (parsed.tabId !== undefined) {
      tab = this.host.tabs().find((candidate) => candidate.id === parsed.tabId);
    } else {
      tab = this.host.tabs()[parsed.index ?? -1];
    }
    if (!tab) {
      throw new Error("Tab not found.");
    }
    this.host.activateTab(tab.id);
    return { tabId: tab.id, activeTabId: this.host.activeTabId() };
  }

  private async sendText(args: ControlArgs): Promise<Record<string, unknown>> {
    const { tabId, text, appendNewline } = parseSendTextArgs(args);
    const tab = this.findTab(tabId);
    if (tab.state === "exited") {
      throw new Error("The shell in this tab has exited.");
    }
    const result = await this.host.sendText(tab.id, text, appendNewline);
    return {
      tabId: tab.id,
      sent: true,
      buffered: result.buffered,
      chars: result.chars,
    };
  }

  private shortcut(args: ControlArgs): Record<string, unknown> {
    const { key, code, ctrlKey, shiftKey, altKey, metaKey } = parseShortcutKeys(args);
    const event = new KeyboardEvent("keydown", {
      key,
      code,
      ctrlKey,
      shiftKey,
      altKey,
      metaKey,
      bubbles: true,
      cancelable: true,
      composed: true,
    });
    window.dispatchEvent(event);
    return {
      dispatched: true,
      key,
      ctrlKey,
      shiftKey,
      altKey,
      metaKey,
      defaultPrevented: event.defaultPrevented,
      activeTabId: this.host.activeTabId(),
      tabCount: this.host.tabs().length,
    };
  }

  private search(args: ControlArgs): Record<string, unknown> {
    const { operation, query } = parseSearchArgs(args);
    if (!this.host.activeTabId()) {
      throw new Error("There is no active tab.");
    }
    switch (operation) {
      case "open":
        this.host.search.open();
        break;
      case "close":
        this.host.search.close(false);
        break;
      case "toggle":
        this.host.search.toggle();
        break;
      case "query":
        this.host.search.setQuery(query ?? "");
        break;
      case "next":
        if (!this.host.search.isOpen()) {
          throw new Error("Search is not open.");
        }
        this.host.search.step(false);
        break;
      case "previous":
        if (!this.host.search.isOpen()) {
          throw new Error("Search is not open.");
        }
        this.host.search.step(true);
        break;
      default:
        throw new Error(`Unknown search operation: ${operation}`);
    }
    return this.searchState();
  }

  private menu(args: ControlArgs): Record<string, unknown> {
    const parsed = parseMenuArgs(args);
    switch (parsed.operation) {
      case "open":
        this.host.menu.open();
        break;
      case "close":
        this.host.menu.close(false);
        break;
      case "toggle":
        this.host.menu.toggle();
        break;
      case "pick":
        if (!this.host.menu.isOpen()) {
          throw new Error("Open the menu before picking an item.");
        }
        this.host.menu.pick({
          shellId: parsed.shellId,
          wslDistro: parsed.wslDistro,
          action: parsed.action,
        });
        break;
      default:
        throw new Error(`Unknown menu operation: ${parsed.operation}`);
    }
    return this.host.menu.state();
  }

  private searchState(): Record<string, unknown> {
    return {
      open: this.host.search.isOpen(),
      query: this.host.search.query(),
      count: this.host.search.count(),
      noResults: this.host.search.noResults(),
      activeTabId: this.host.activeTabId(),
    };
  }

  private findTab(tabId: string | null): ControlTabInfo {
    const tabs = this.host.tabs();
    const tab = tabId ? tabs.find((candidate) => candidate.id === tabId) : tabs.find((candidate) => candidate.id === this.host.activeTabId());
    if (!tab) {
      throw new Error(tabId ? `Tab not found: ${tabId}` : "There is no active tab.");
    }
    return tab;
  }

  private record(level: string, values: unknown[]): void {
    const text = values.map((value) => errorMessage(value)).join(" ").slice(0, 500);
    this.pushDiagnostic(`${level}: ${text}`);
  }

  private pushDiagnostic(line: string): void {
    this.diagnostics.push(line);
    if (this.diagnostics.length > MAX_DIAGNOSTICS) {
      this.diagnostics.shift();
    }
  }

  private readonly onWindowError = (event: ErrorEvent): void => {
    this.pushDiagnostic(`window-error: ${event.message}`);
  };

  private readonly onUnhandledRejection = (event: PromiseRejectionEvent): void => {
    this.pushDiagnostic(`unhandled-rejection: ${errorMessage(event.reason)}`);
  };
}

