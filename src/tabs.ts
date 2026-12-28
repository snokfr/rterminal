import type { ISearchResultChangeEvent } from "@xterm/addon-search";
import { api, decodeBase64, errorMessage } from "./api";
import type { ExitPayload, OutputPayload, ShellInfo, ShellLaunch } from "./api";
import type { ControlTabInfo } from "./control-bridge";
import { defaultLaunch, findShell, launchForShell, titleForShell } from "./shell-meta";
import type { TabStrip, TabStripItem } from "./tab-strip";
import { TerminalView } from "./terminal";
import { controlText } from "./ui";

const RESIZE_DEBOUNCE_MS = 24;
const MAX_BUFFERED_INPUT_CHARS = 256 * 1024;

export interface Tab extends TabStripItem {
  shell: ShellInfo;
  launch: ShellLaunch;
  pane: HTMLDivElement;
  view: TerminalView;
  sentCols: number;
  sentRows: number;
  pendingInput: string[];
  pendingInputBytes: number;
  resizeTimer: number;
}

export interface TabManagerHost {
  shells(): readonly ShellInfo[];
  isElevated(): boolean;
  /** Fired when tabs or their state change so the app can refresh the admin slot. */
  onTabsChanged(): void;
  /** Close the shell menu and find bar before opening, switching, or closing tabs. */
  closeTransientUi(): void;
  showToast(message: string): void;
  onOpenLink(uri: string): void;
  onSearchResults(tabId: string, event: ISearchResultChangeEvent): void;
  closeWindow(): Promise<void>;
}

export interface SendTextResult {
  buffered: boolean;
  chars: number;
}

/**
 * Owns tab state, terminal views, PTY event routing, resizing, and tab lifecycle.
 * The tab strip is rendered through `TabStrip`; the app owns the title bar/admin slot.
 */
export class TabManager {
  private readonly tabs: Tab[] = [];
  private readonly tabById = new Map<string, Tab>();
  private activeId: string | null = null;
  private lastLaunch: ShellLaunch | null = null;
  private fitFrame = 0;

  constructor(
    private readonly terminals: HTMLElement,
    private readonly strip: TabStrip,
    private readonly host: TabManagerHost,
  ) {}

  init(initial: ShellLaunch | null): void {
    const launch = initial ?? defaultLaunch(this.host.shells());
    if (!launch) {
      throw new Error(
        "No usable shell was found. Install PowerShell, Command Prompt, or WSL.",
      );
    }
    this.lastLaunch = launch;
    if (!this.openTab(launch, false)) {
      throw new Error("The terminal view could not be created.");
    }
  }

  get activeTabId(): string | null {
    return this.activeId;
  }

  get lastShell(): ShellLaunch | null {
    return this.lastLaunch;
  }

  get count(): number {
    return this.tabs.length;
  }

  activeTab(): Tab | undefined {
    return this.activeId ? this.tabById.get(this.activeId) : undefined;
  }

  getTab(id: string): Tab | undefined {
    return this.tabById.get(id);
  }

  defaultLaunch(): ShellLaunch | null {
    return defaultLaunch(this.host.shells());
  }

  lastOrPreferredLaunch(): ShellLaunch | null {
    return this.lastLaunch ?? this.defaultLaunch();
  }

  openDefaultTab(): void {
    const launch = this.lastOrPreferredLaunch();
    if (!launch) {
      this.host.showToast("No shell is available.");
      return;
    }
    this.openTab(launch, false);
  }

  /**
   * Create a tab, open its terminal immediately, then ask Rust to start the PTY.
   * Returns false if the terminal view or shell lookup failed before spawn.
   */
  openTab(launch: ShellLaunch, updateLastShell: boolean): boolean {
    const shell = findShell(this.host.shells(), launch);
    if (!shell) {
      this.host.showToast("That shell is not available.");
      return false;
    }

    this.host.closeTransientUi();
    if (updateLastShell) {
      this.lastLaunch = launchForShell(shell);
    }

    const id = `tab-${crypto.randomUUID()}`;
    const pane = document.createElement("div");
    pane.className = "terminal-pane";
    pane.dataset.tabId = id;
    const hostEl = document.createElement("div");
    hostEl.className = "terminal-host";
    pane.appendChild(hostEl);
    this.terminals.appendChild(pane);

    const tab: Tab = {
      id,
      title: titleForShell(shell),
      state: "starting",
      exitCode: null,
      shellKind: shell.kind,
      shellDetail: shell.detail,
      wslDistro: shell.wslDistro,
      shell,
      launch: launchForShell(shell),
      pane,
      view: null as unknown as TerminalView,
      sentCols: 0,
      sentRows: 0,
      pendingInput: [],
      pendingInputBytes: 0,
      resizeTimer: 0,
    };

    this.tabs.push(tab);
    this.tabById.set(id, tab);
    this.activeId = id;
    for (const candidate of this.tabs) {
      candidate.pane.classList.toggle("is-active", candidate.id === id);
    }

    try {
      tab.view = new TerminalView(hostEl, {
        onData: (data) => this.onTerminalData(tab, data),
        onResize: (cols, rows) => this.onTerminalResize(tab, cols, rows),
        onSearchResults: (event) => this.host.onSearchResults(tab.id, event),
        onOpenLink: (uri) => this.host.onOpenLink(uri),
      });
    } catch (error) {
      const index = this.tabs.indexOf(tab);
      if (index >= 0) {
        this.tabs.splice(index, 1);
      }
      this.tabById.delete(id);
      pane.remove();
      const fallback = this.tabs[Math.max(0, index - 1)];
      this.activeId = fallback?.id ?? null;
      if (fallback) {
        fallback.pane.classList.add("is-active");
        fallback.view.fit();
        fallback.view.focus();
      }
      this.renderStrip();
      this.host.showToast(`Could not open the terminal: ${errorMessage(error)}`);
      return false;
    }

    // The pane is already visible and active, so fit gives real initial dimensions.
    tab.view.fit();
    const initialCols = tab.view.cols;
    const initialRows = tab.view.rows;
    tab.sentCols = initialCols;
    tab.sentRows = initialRows;

    this.renderStrip();
    tab.view.focus();

    const launchSpec = launchForShell(shell);
    void this.startSession(tab, launchSpec, initialCols, initialRows);
    return true;
  }

  private async startSession(
    tab: Tab,
    launch: ShellLaunch,
    cols: number,
    rows: number,
  ): Promise<void> {
    try {
      await api.createSession(tab.id, launch.shellId, launch.wslDistro, cols, rows);
    } catch (error) {
      if (this.tabById.get(tab.id) !== tab || tab.state !== "starting") {
        return;
      }
      tab.state = "exited";
      tab.exitCode = null;
      tab.pendingInput = [];
      tab.pendingInputBytes = 0;
      const detail = controlText(errorMessage(error));
      tab.view.writeNotice(
        `\r\n\x1b[1;31mCould not start ${tab.title}.\x1b[0m\r\n\x1b[2m${detail}\x1b[0m\r\n`,
      );
      this.renderStrip();
      return;
    }

    if (this.tabById.get(tab.id) !== tab) {
      // The tab closed while create_session was in flight. Kill the late session.
      void api.closeSession(tab.id).catch(() => undefined);
      return;
    }

    if (tab.state === "exited") {
      // The process exited before create_session returned. Release backend state.
      void api.closeSession(tab.id).catch(() => undefined);
      return;
    }

    tab.state = "running";
    if (tab.view.cols !== cols || tab.view.rows !== rows) {
      this.pushResize(tab, tab.view.cols, tab.view.rows);
    }
    const buffered = tab.pendingInput;
    tab.pendingInput = [];
    tab.pendingInputBytes = 0;
    if (buffered.length > 0) {
      this.writeToSession(tab, buffered.join(""));
    }
    this.renderStrip();
    if (this.activeId === tab.id) {
      tab.view.focus();
    }
  }

  activateTab(id: string, focus: boolean): void {
    const tab = this.tabById.get(id);
    if (!tab) {
      return;
    }
    if (this.activeId !== id) {
      this.host.closeTransientUi();
      this.activeId = id;
      for (const candidate of this.tabs) {
        candidate.pane.classList.toggle("is-active", candidate.id === id);
      }
      this.renderStrip();
      tab.view.fit();
      if (
        tab.state === "running" &&
        (tab.view.cols !== tab.sentCols || tab.view.rows !== tab.sentRows)
      ) {
        this.pushResize(tab, tab.view.cols, tab.view.rows);
      }
    }
    if (focus) {
      tab.view.focus();
    }
  }

  cycleTab(direction: 1 | -1): void {
    if (this.tabs.length < 2) {
      return;
    }
    const current = this.tabs.findIndex((tab) => tab.id === this.activeId);
    const start = current < 0 ? 0 : current;
    const next = (start + direction + this.tabs.length) % this.tabs.length;
    this.activateTab(this.tabs[next].id, true);
  }

  selectTabByIndex(index: number): void {
    const tab = this.tabs[index];
    if (tab) {
      this.activateTab(tab.id, true);
    }
  }

  async closeTab(id: string): Promise<void> {
    const tab = this.tabById.get(id);
    if (!tab) {
      return;
    }
    const index = this.tabs.indexOf(tab);
    const wasActive = this.activeId === id;

    this.host.closeTransientUi();
    if (tab.resizeTimer) {
      window.clearTimeout(tab.resizeTimer);
      tab.resizeTimer = 0;
    }

    this.tabs.splice(index, 1);
    this.tabById.delete(id);
    tab.view.dispose();
    tab.pane.remove();

    // Kill the shell immediately. If create_session is still in flight, startSession
    // closes the session again when it resolves. close_session is idempotent.
    void api.closeSession(id).catch(() => undefined);

    if (this.tabs.length === 0) {
      this.activeId = null;
      this.renderStrip();
      await this.host.closeWindow();
      return;
    }

    if (wasActive) {
      this.activeId = null;
      const next = this.tabs[Math.min(index, this.tabs.length - 1)];
      this.activateTab(next.id, true);
    } else {
      this.renderStrip();
      this.activeTab()?.view.focus();
    }
  }

  onOutput(payload: OutputPayload): void {
    const tab = this.tabById.get(payload.id);
    if (!tab) {
      return;
    }
    try {
      tab.view.writeBytes(decodeBase64(payload.data));
    } catch (error) {
      console.error("Could not decode terminal output.", error);
    }
  }

  onExit(payload: ExitPayload): void {
    const tab = this.tabById.get(payload.id);
    if (!tab || tab.state === "exited") {
      return;
    }
    tab.state = "exited";
    tab.exitCode = payload.code;
    tab.pendingInput = [];
    tab.pendingInputBytes = 0;
    if (tab.resizeTimer) {
      window.clearTimeout(tab.resizeTimer);
      tab.resizeTimer = 0;
    }
    const detail =
      payload.code === null ? "Process ended" : `Process exited with code ${payload.code}`;
    tab.view.writeNotice(`\r\n\x1b[2m[${detail}]\x1b[0m\r\n`);
    this.renderStrip();
  }

  /** Write user/API text to a tab, buffering while the session is still starting. */
  async sendText(tab: Tab, text: string, appendNewline: boolean): Promise<SendTextResult> {
    if (tab.state === "exited") {
      throw new Error("The shell in this tab has exited.");
    }
    const payload = appendNewline ? `${text}\r` : text;
    if (tab.state === "starting") {
      this.onTerminalData(tab, payload);
      return { buffered: true, chars: payload.length };
    }
    await api.writeSession(tab.id, payload);
    return { buffered: false, chars: payload.length };
  }

  /** Buffer text, last `maxLines` lines of the terminal buffer with cursor metadata. */
  terminalText(tab: Tab, maxLines: number): Record<string, unknown> {
    const buffer = tab.view.term.buffer.active;
    const total = buffer.length;
    const allLines: string[] = [];
    for (let i = 0; i < total; i += 1) {
      allLines.push(buffer.getLine(i)?.translateToString(true) ?? "");
    }
    while (allLines.length > 0 && allLines[allLines.length - 1] === "") {
      allLines.pop();
    }
    const start = Math.max(0, allLines.length - maxLines);
    const lines = allLines.slice(start);
    return {
      tabId: tab.id,
      title: tab.title,
      state: tab.state,
      exitCode: tab.exitCode,
      cols: tab.view.cols,
      rows: tab.view.rows,
      totalLines: total,
      startLine: start,
      cursorX: buffer.cursorX,
      cursorY: buffer.cursorY,
      viewportY: buffer.viewportY,
      baseY: buffer.baseY,
      hasSelection: tab.view.hasSelection(),
      selection: tab.view.getSelection(),
      text: lines.join("\n"),
    };
  }

  /** Tab snapshots for the control API state action. */
  controlTabs(): ControlTabInfo[] {
    return this.tabs.map((tab) => ({
      id: tab.id,
      title: tab.title,
      shellId: tab.shell.id,
      shellKind: tab.shell.kind,
      shellLabel: tab.shell.label,
      shellDetail: tab.shell.detail,
      wslDistro: tab.shell.wslDistro,
      state: tab.state,
      exitCode: tab.exitCode,
      active: tab.id === this.activeId,
      cols: tab.view.cols,
      rows: tab.view.rows,
      sentCols: tab.sentCols,
      sentRows: tab.sentRows,
      hasSelection: tab.view.hasSelection(),
    }));
  }

  activeSelection(): string {
    return this.activeTab()?.view.getSelection() ?? "";
  }

  scheduleFit(): void {
    if (this.fitFrame) {
      return;
    }
    this.fitFrame = requestAnimationFrame(() => {
      this.fitFrame = 0;
      this.activeTab()?.view.fit();
    });
  }

  destroy(): void {
    if (this.fitFrame) {
      cancelAnimationFrame(this.fitFrame);
      this.fitFrame = 0;
    }
    for (const tab of this.tabs) {
      if (tab.resizeTimer) {
        window.clearTimeout(tab.resizeTimer);
        tab.resizeTimer = 0;
      }
      tab.view.dispose();
    }
    this.tabs.length = 0;
    this.tabById.clear();
    this.activeId = null;
    this.lastLaunch = null;
  }

  private renderStrip(): void {
    this.strip.render(this.tabs, this.activeId, this.host.isElevated());
    this.host.onTabsChanged();
  }

  private onTerminalData(tab: Tab, data: string): void {
    if (this.tabById.get(tab.id) !== tab || tab.state === "exited") {
      return;
    }
    if (tab.state === "starting") {
      if (tab.pendingInputBytes + data.length <= MAX_BUFFERED_INPUT_CHARS) {
        tab.pendingInput.push(data);
        tab.pendingInputBytes += data.length;
      }
      return;
    }
    this.writeToSession(tab, data);
  }

  private writeToSession(tab: Tab, data: string): void {
    if (!data || tab.state !== "running") {
      return;
    }
    void api.writeSession(tab.id, data).catch((error: unknown) => {
      if (this.tabById.get(tab.id) !== tab) {
        return;
      }
      const message = errorMessage(error);
      if (!this.isBenignSessionError(message)) {
        this.host.showToast(`Could not send input to the shell: ${message}`);
      }
    });
  }

  private onTerminalResize(tab: Tab, cols: number, rows: number): void {
    if (tab.state !== "running" || (cols === tab.sentCols && rows === tab.sentRows)) {
      return;
    }
    if (tab.resizeTimer) {
      window.clearTimeout(tab.resizeTimer);
    }
    tab.resizeTimer = window.setTimeout(() => {
      tab.resizeTimer = 0;
      if (this.tabById.get(tab.id) !== tab || tab.state !== "running") {
        return;
      }
      const latestCols = tab.view.cols;
      const latestRows = tab.view.rows;
      if (latestCols !== tab.sentCols || latestRows !== tab.sentRows) {
        this.pushResize(tab, latestCols, latestRows);
      }
    }, RESIZE_DEBOUNCE_MS);
  }

  private pushResize(tab: Tab, cols: number, rows: number): void {
    tab.sentCols = cols;
    tab.sentRows = rows;
    void api.resizeSession(tab.id, cols, rows).catch((error: unknown) => {
      const message = errorMessage(error);
      if (!this.isBenignSessionError(message)) {
        console.warn("Terminal resize failed.", message);
      }
    });
  }

  private isBenignSessionError(message: string): boolean {
    const lower = message.toLowerCase();
    return lower.includes("session has ended") || lower.includes("session not found");
  }
}
