import { api, decodeBase64, errorMessage } from "./api";
import type { ExitPayload, OutputPayload, ShellLaunch } from "./api";
import { PendingInputBuffer } from "./tab-input";
import type { TerminalView } from "./terminal";
import type { TabVisualState } from "./tab-strip";
import { controlText } from "./ui";

export const RESIZE_DEBOUNCE_MS = 24;

/** Errors caused by a session closing while input or resize calls are in flight. */
export function isBenignSessionError(message: string): boolean {
  const lower = message.toLowerCase();
  return lower.includes("session has ended") || lower.includes("session not found");
}

/** Send input to a running PTY session and report unexpected failures. */
export function writeSessionInput(
  tabId: string,
  data: string,
  isCurrent: () => boolean,
  notifyError: (message: string) => void,
): void {
  if (!data) {
    return;
  }
  void api.writeSession(tabId, data).catch((error: unknown) => {
    if (!isCurrent()) {
      return;
    }
    const message = errorMessage(error);
    if (!isBenignSessionError(message)) {
      notifyError(`Could not send input to the shell: ${message}`);
    }
  });
}

/** Send a PTY resize and log unexpected failures. */
export function resizeSession(tabId: string, cols: number, rows: number): void {
  void api.resizeSession(tabId, cols, rows).catch((error: unknown) => {
    const message = errorMessage(error);
    if (!isBenignSessionError(message)) {
      console.warn("Terminal resize failed.", message);
    }
  });
}

/** The tab fields the PTY session runtime reads and updates. */
export interface SessionTab {
  id: string;
  title: string;
  state: TabVisualState;
  exitCode: number | null;
  sentCols: number;
  sentRows: number;
  view: TerminalView;
}

export interface TabSessionHost<T extends SessionTab> {
  /** True while the tab still belongs to the window (not closed or replaced). */
  isCurrent(tabId: string): boolean;
  activeTab(): T | undefined;
  /** Render tab state after a session starts, exits, or fails. */
  onChanged(): void;
  showToast(message: string): void;
}

/**
 * Owns PTY session work for tabs: startup, pending input, output and exit
 * routing, resize debouncing, and active-pane fitting. `TabManager` keeps the
 * tab list, views, and active selection.
 */
export class TabSessionController<T extends SessionTab> {
  private readonly pendingInput = new Map<string, PendingInputBuffer>();
  private readonly resizeTimers = new Map<string, number>();
  private fitFrame = 0;

  constructor(private readonly host: TabSessionHost<T>) {}

  start(tab: T, launch: ShellLaunch, cols: number, rows: number): void {
    void this.startSession(tab, launch, cols, rows);
  }

  handleInput(tab: T, data: string): void {
    if (!this.host.isCurrent(tab.id) || tab.state === "exited") {
      return;
    }
    if (tab.state === "starting") {
      let buffer = this.pendingInput.get(tab.id);
      if (!buffer) {
        buffer = new PendingInputBuffer();
        this.pendingInput.set(tab.id, buffer);
      }
      buffer.append(data);
      return;
    }
    this.writeToSession(tab, data);
  }

  handleOutput(tab: T, payload: OutputPayload): void {
    if (!this.host.isCurrent(tab.id)) {
      return;
    }
    try {
      tab.view.writeBytes(decodeBase64(payload.data));
    } catch (error) {
      console.error("Could not decode terminal output.", error);
    }
  }

  handleExit(tab: T, payload: ExitPayload): void {
    if (!this.host.isCurrent(tab.id) || tab.state === "exited") {
      return;
    }
    tab.state = "exited";
    tab.exitCode = payload.code;
    this.pendingInput.delete(tab.id);
    this.clearResizeTimer(tab.id);
    const detail =
      payload.code === null ? "Process ended" : `Process exited with code ${payload.code}`;
    tab.view.writeNotice(`\r\n\x1b[2m[${detail}]\x1b[0m\r\n`);
    this.host.onChanged();
  }

  /** Write user or control-API text, buffering while the session is still starting. */
  async sendText(
    tab: T,
    text: string,
    appendNewline: boolean,
  ): Promise<{ buffered: boolean; chars: number }> {
    if (tab.state === "exited") {
      throw new Error("The shell in this tab has exited.");
    }
    const payload = appendNewline ? `${text}\r` : text;
    if (tab.state === "starting") {
      this.handleInput(tab, payload);
      return { buffered: true, chars: payload.length };
    }
    await api.writeSession(tab.id, payload);
    return { buffered: false, chars: payload.length };
  }

  /** Fit the active pane after layout changes, then send any changed size. */
  syncSize(tab: T): void {
    if (
      tab.state === "running" &&
      (tab.view.cols !== tab.sentCols || tab.view.rows !== tab.sentRows)
    ) {
      this.pushResize(tab, tab.view.cols, tab.view.rows);
    }
  }

  handleResize(tab: T, cols: number, rows: number): void {
    if (
      tab.state !== "running" ||
      !this.host.isCurrent(tab.id) ||
      (cols === tab.sentCols && rows === tab.sentRows)
    ) {
      return;
    }
    this.clearResizeTimer(tab.id);
    const timer = window.setTimeout(() => {
      this.resizeTimers.delete(tab.id);
      if (!this.host.isCurrent(tab.id) || tab.state !== "running") {
        return;
      }
      const latestCols = tab.view.cols;
      const latestRows = tab.view.rows;
      if (latestCols !== tab.sentCols || latestRows !== tab.sentRows) {
        this.pushResize(tab, latestCols, latestRows);
      }
    }, RESIZE_DEBOUNCE_MS);
    this.resizeTimers.set(tab.id, timer);
  }

  /** Stop local timers and tell Rust to end the tab's session (idempotent). */
  close(tab: T): void {
    this.clearResizeTimer(tab.id);
    this.pendingInput.delete(tab.id);
    this.closeBackend(tab.id);
  }

  scheduleFit(): void {
    if (this.fitFrame) {
      return;
    }
    this.fitFrame = requestAnimationFrame(() => {
      this.fitFrame = 0;
      this.host.activeTab()?.view.fit();
    });
  }

  destroy(): void {
    if (this.fitFrame) {
      cancelAnimationFrame(this.fitFrame);
      this.fitFrame = 0;
    }
    for (const timer of this.resizeTimers.values()) {
      window.clearTimeout(timer);
    }
    this.resizeTimers.clear();
    this.pendingInput.clear();
  }

  private async startSession(
    tab: T,
    launch: ShellLaunch,
    cols: number,
    rows: number,
  ): Promise<void> {
    try {
      await api.createSession(tab.id, launch.shellId, launch.wslDistro, cols, rows);
    } catch (error) {
      if (!this.host.isCurrent(tab.id) || tab.state !== "starting") {
        return;
      }
      tab.state = "exited";
      tab.exitCode = null;
      this.pendingInput.delete(tab.id);
      const detail = controlText(errorMessage(error));
      tab.view.writeNotice(
        `\r\n\x1b[1;31mCould not start ${tab.title}.\x1b[0m\r\n\x1b[2m${detail}\x1b[0m\r\n`,
      );
      this.host.onChanged();
      return;
    }

    if (!this.host.isCurrent(tab.id)) {
      // The tab closed while create_session was in flight. Kill the late session.
      this.closeBackend(tab.id);
      return;
    }
    if (tab.state === "exited") {
      // The process exited before create_session returned. Release backend state.
      this.closeBackend(tab.id);
      return;
    }

    tab.state = "running";
    if (tab.view.cols !== cols || tab.view.rows !== rows) {
      this.pushResize(tab, tab.view.cols, tab.view.rows);
    }
    const buffered = this.pendingInput.get(tab.id)?.take();
    this.pendingInput.delete(tab.id);
    if (buffered) {
      this.writeToSession(tab, buffered);
    }
    this.host.onChanged();
    if (this.host.activeTab()?.id === tab.id) {
      tab.view.focus();
    }
  }

  private writeToSession(tab: T, data: string): void {
    if (tab.state !== "running") {
      return;
    }
    writeSessionInput(
      tab.id,
      data,
      () => this.host.isCurrent(tab.id),
      (message) => this.host.showToast(message),
    );
  }

  private pushResize(tab: T, cols: number, rows: number): void {
    tab.sentCols = cols;
    tab.sentRows = rows;
    resizeSession(tab.id, cols, rows);
  }

  private clearResizeTimer(tabId: string): void {
    const timer = this.resizeTimers.get(tabId);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      this.resizeTimers.delete(tabId);
    }
  }

  private closeBackend(tabId: string): void {
    void api.closeSession(tabId).catch(() => undefined);
  }
}
