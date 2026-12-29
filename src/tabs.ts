import type { ISearchResultChangeEvent } from "@xterm/addon-search";
import { errorMessage } from "./api";
import type { ExitPayload, OutputPayload, ShellInfo, ShellLaunch } from "./api";
import { defaultLaunch, findShell, launchForShell, titleForShell } from "./shell-meta";
import { TabSessionController, type SessionTab } from "./tab-session";
import type { TabStrip, TabStripItem } from "./tab-strip";
import { TerminalView } from "./terminal";

export interface Tab extends SessionTab, TabStripItem {
  shell: ShellInfo;
  launch: ShellLaunch;
  pane: HTMLDivElement;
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
 * Owns the tab list, terminal pane views, active selection, and tab strip.
 * PTY session work (startup, input, output/exit routing, resizing) lives in
 * `TabSessionController`; the app owns the title bar and admin slot.
 */
export class TabManager {
  private readonly tabs: Tab[] = [];
  private readonly tabById = new Map<string, Tab>();
  private activeId: string | null = null;
  private lastLaunch: ShellLaunch | null = null;
  private readonly sessions: TabSessionController<Tab>;

  constructor(
    private readonly terminals: HTMLElement,
    private readonly strip: TabStrip,
    private readonly host: TabManagerHost,
  ) {
    this.sessions = new TabSessionController<Tab>({
      isCurrent: (tabId) => this.tabById.has(tabId),
      activeTab: () => this.activeTab(),
      onChanged: () => this.renderStrip(),
      showToast: (message) => this.host.showToast(message),
    });
  }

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

  /** Current tabs in strip order (read-only view for snapshots). */
  allTabs(): readonly Tab[] {
    return this.tabs;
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
   * Create a tab, mount its terminal immediately, then ask Rust to start the PTY.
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
      pane: null as unknown as HTMLDivElement,
      view: null as unknown as TerminalView,
      sentCols: 0,
      sentRows: 0,
    };
    const mounted = this.mountView(tab);
    if (!mounted) {
      const fallback = this.activeTab();
      if (fallback) {
        fallback.view.fit();
        fallback.view.focus();
      }
      return false;
    }
    tab.pane = mounted.pane;
    tab.view = mounted.view;

    this.tabs.push(tab);
    this.tabById.set(id, tab);
    this.activeId = id;
    this.setActivePane(id);

    // The pane is already visible and active, so fit gives real initial dimensions.
    tab.view.fit();
    const initialCols = tab.view.cols;
    const initialRows = tab.view.rows;
    tab.sentCols = initialCols;
    tab.sentRows = initialRows;

    this.renderStrip();
    tab.view.focus();
    this.sessions.start(tab, launchForShell(shell), initialCols, initialRows);
    return true;
  }

  private mountView(
    tab: Tab,
  ): { pane: HTMLDivElement; view: TerminalView } | null {
    const pane = document.createElement("div");
    pane.className = "terminal-pane";
    pane.dataset.tabId = tab.id;
    const host = document.createElement("div");
    host.className = "terminal-host";
    pane.append(host);
    this.terminals.append(pane);
    try {
      const view = new TerminalView(host, {
        onData: (data) => this.sessions.handleInput(tab, data),
        onResize: (cols, rows) => this.sessions.handleResize(tab, cols, rows),
        onSearchResults: (event) => this.host.onSearchResults(tab.id, event),
        onOpenLink: (uri) => this.host.onOpenLink(uri),
      });
      return { pane, view };
    } catch (error) {
      pane.remove();
      this.host.showToast(`Could not open the terminal: ${errorMessage(error)}`);
      return null;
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
      this.setActivePane(id);
      this.renderStrip();
      tab.view.fit();
      this.sessions.syncSize(tab);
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
    this.tabs.splice(index, 1);
    this.tabById.delete(id);
    this.sessions.close(tab);
    tab.view.dispose();
    tab.pane.remove();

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
    if (tab) {
      this.sessions.handleOutput(tab, payload);
    }
  }

  onExit(payload: ExitPayload): void {
    const tab = this.tabById.get(payload.id);
    if (tab) {
      this.sessions.handleExit(tab, payload);
    }
  }

  sendText(tab: Tab, text: string, appendNewline: boolean): Promise<SendTextResult> {
    return this.sessions.sendText(tab, text, appendNewline);
  }

  activeSelection(): string {
    return this.activeTab()?.view.getSelection() ?? "";
  }

  scheduleFit(): void {
    this.sessions.scheduleFit();
  }

  destroy(): void {
    this.sessions.destroy();
    for (const tab of this.tabs) {
      tab.view.dispose();
    }
    this.tabs.length = 0;
    this.tabById.clear();
    this.activeId = null;
    this.lastLaunch = null;
  }

  private setActivePane(id: string): void {
    for (const candidate of this.tabs) {
      candidate.pane.classList.toggle("is-active", candidate.id === id);
    }
  }

  private renderStrip(): void {
    this.strip.render(this.tabs, this.activeId, this.host.isElevated());
    this.host.onTabsChanged();
  }
}
