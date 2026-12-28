import { getCurrentWindow } from "@tauri-apps/api/window";
import { listenControlRequests, listenPtyExit, listenPtyOutput, api, decodeBase64, errorMessage } from "./api";
import type { ControlRequestPayload, ExitPayload, OutputPayload, ShellInfo, ShellLaunch } from "./api";
import type { ISearchResultChangeEvent } from "@xterm/addon-search";
import { icons } from "./icons";
import { TerminalView } from "./terminal";

const RESIZE_DEBOUNCE_MS = 24;
const MAX_BUFFERED_INPUT_CHARS = 256 * 1024;

type TabState = "starting" | "running" | "exited";
type ToastKind = "error" | "info" | "success";

interface Tab {
  id: string;
  shell: ShellInfo;
  launch: ShellLaunch;
  title: string;
  pane: HTMLDivElement;
  host: HTMLDivElement;
  view: TerminalView;
  state: TabState;
  exitCode: number | null;
  sentCols: number;
  sentRows: number;
  pendingInput: string[];
  pendingInputBytes: number;
  resizeTimer: number;
}

interface Elements {
  shell: HTMLElement;
  tabs: HTMLElement;
  newTabBtn: HTMLButtonElement;
  menuBtn: HTMLButtonElement;
  adminSlot: HTMLElement;
  minBtn: HTMLButtonElement;
  maxBtn: HTMLButtonElement;
  closeBtn: HTMLButtonElement;
  terminals: HTMLElement;
  searchBar: HTMLElement;
  searchInput: HTMLInputElement;
  searchCount: HTMLElement;
  searchPrev: HTMLButtonElement;
  searchNext: HTMLButtonElement;
  searchClose: HTMLButtonElement;
  toastStack: HTMLElement;
  menu: HTMLElement;
}

function iconHtml(className: string, svg: string): string {
  return `<span class="${className}" aria-hidden="true">${svg}</span>`;
}

function iconSpan(className: string, svg: string): HTMLSpanElement {
  const span = document.createElement("span");
  span.className = className;
  span.setAttribute("aria-hidden", "true");
  span.innerHTML = svg;
  return span;
}

function controlText(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f]/g, " ");
}

export class App {
  private readonly root: HTMLElement;
  private readonly win = getCurrentWindow();

  private elevated = false;
  private version = "";
  private shells: ShellInfo[] = [];
  private tabs: Tab[] = [];
  private readonly tabById = new Map<string, Tab>();
  private activeId: string | null = null;
  private lastLaunch: ShellLaunch | null = null;

  private el!: Elements;
  private resizeObserver: ResizeObserver | null = null;
  private fitFrame = 0;
  private menuOpen = false;
  private menuItems: HTMLButtonElement[] = [];
  private searchOpen = false;
  private elevating = false;
  private controlEnabled = false;
  private readonly diagnostics: string[] = [];

  private readonly unlistenFns: Array<() => void> = [];
  private readonly uiUnlistenFns: Array<() => void> = [];
  private readonly toastTimers = new Map<HTMLElement, number>();

  constructor(root: HTMLElement) {
    this.root = root;
  }

  async init(): Promise<void> {
    const info = await api.bootstrap();
    this.version = info.version;
    this.elevated = info.elevated;
    this.shells = info.shells;
    this.controlEnabled = info.controlEnabled;
    // Diagnostics are only collected for API-driven runs so normal app sessions keep
    // their console behavior untouched.
    if (this.controlEnabled) {
      this.installDiagnostics();
    }

    this.buildDom();
    this.bindUi();
    this.applyElevatedState();

    // Register PTY listeners before any tab exists so no early output can be lost.
    const unlistenOutput = await listenPtyOutput((payload) => this.onOutput(payload));
    const unlistenExit = await listenPtyExit((payload) => this.onExit(payload));
    this.unlistenFns.push(unlistenOutput, unlistenExit);

    this.resizeObserver = new ResizeObserver(() => this.scheduleFit());
    this.resizeObserver.observe(this.el.terminals);

    try {
      const unlistenResized = await this.win.onResized(() => {
        this.scheduleFit();
        void this.refreshMaximizedState();
      });
      this.uiUnlistenFns.push(unlistenResized);
    } catch (error) {
      console.warn("Window resize listener was not available.", error);
    }
    void this.refreshMaximizedState();

    const initial = info.launchShell ?? this.defaultLaunch();
    if (!initial) {
      throw new Error("No usable shell was found. Install PowerShell, Command Prompt, or WSL.");
    }
    this.lastLaunch = initial;
    if (!this.openTab(initial, false)) {
      throw new Error("The terminal view could not be created.");
    }

    if (this.controlEnabled) {
      try {
        const unlistenControl = await listenControlRequests((payload) => {
          void this.onControlRequest(payload);
        });
        this.unlistenFns.push(unlistenControl);
        await api.controlReady();
      } catch (error) {
        console.warn("The control API was not started.", error);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // DOM construction and bindings
  // ---------------------------------------------------------------------------

  private buildDom(): void {
    this.root.innerHTML = `
      <div class="app-shell" id="app-shell">
        <header class="titlebar" data-tauri-drag-region>
          <div class="brand" data-tauri-drag-region aria-label="rterminal">
            <span class="brand-mark" aria-hidden="true">${icons.mark}</span>
            <span class="brand-name" aria-hidden="true">rterminal</span>
          </div>
          <div class="tabs-wrap">
            <div class="tabs" id="tabs" role="tablist" aria-label="Terminal tabs"></div>
            <div class="new-tab-group">
              <button class="new-tab-btn" id="new-tab-btn" type="button" aria-label="New tab" title="New tab">
                ${iconHtml("icon", icons.plus)}
              </button>
              <button class="new-tab-btn menu-toggle" id="shell-menu-btn" type="button" aria-label="Choose shell" aria-haspopup="menu" aria-expanded="false" title="Choose shell">
                ${iconHtml("icon icon-sm", icons.chevronDown)}
              </button>
            </div>
          </div>
          <div class="drag-spacer" data-tauri-drag-region></div>
          <div class="titlebar-actions" id="admin-slot"></div>
          <div class="window-controls">
            <button class="window-btn" id="win-min" type="button" aria-label="Minimize" title="Minimize">${iconHtml("icon icon-12", icons.minimize)}</button>
            <button class="window-btn" id="win-max" type="button" aria-label="Maximize" title="Maximize">${iconHtml("icon icon-12", icons.maximize)}</button>
            <button class="window-btn is-close" id="win-close" type="button" aria-label="Close" title="Close">${iconHtml("icon icon-12", icons.close)}</button>
          </div>
        </header>

        <main class="workspace">
          <div class="terminal-stack" id="terminals"></div>
          <div class="search-bar" id="search-bar" role="search" hidden>
            ${iconHtml("icon icon-14 search-icon", icons.search)}
            <input class="search-input" id="search-input" type="text" placeholder="Find in terminal" aria-label="Find in terminal" autocomplete="off" autocapitalize="off" spellcheck="false" />
            <span class="search-count" id="search-count" aria-live="polite"></span>
            <button class="search-btn" id="search-prev" type="button" aria-label="Previous match" title="Previous match (Shift+Enter)">${iconHtml("icon icon-14", icons.arrowUp)}</button>
            <button class="search-btn" id="search-next" type="button" aria-label="Next match" title="Next match (Enter)">${iconHtml("icon icon-14", icons.arrowDown)}</button>
            <button class="search-btn" id="search-close" type="button" aria-label="Close search" title="Close search (Esc)">${iconHtml("icon icon-14", icons.close)}</button>
          </div>
          <div class="toast-stack" id="toast-stack" aria-live="polite" aria-atomic="false"></div>
        </main>

        <div class="shell-menu" id="shell-menu" role="menu" aria-label="Choose shell" hidden></div>
      </div>
    `;

    this.el = {
      shell: this.must<HTMLElement>("#app-shell"),
      tabs: this.must<HTMLElement>("#tabs"),
      newTabBtn: this.must<HTMLButtonElement>("#new-tab-btn"),
      menuBtn: this.must<HTMLButtonElement>("#shell-menu-btn"),
      adminSlot: this.must<HTMLElement>("#admin-slot"),
      minBtn: this.must<HTMLButtonElement>("#win-min"),
      maxBtn: this.must<HTMLButtonElement>("#win-max"),
      closeBtn: this.must<HTMLButtonElement>("#win-close"),
      terminals: this.must<HTMLElement>("#terminals"),
      searchBar: this.must<HTMLElement>("#search-bar"),
      searchInput: this.must<HTMLInputElement>("#search-input"),
      searchCount: this.must<HTMLElement>("#search-count"),
      searchPrev: this.must<HTMLButtonElement>("#search-prev"),
      searchNext: this.must<HTMLButtonElement>("#search-next"),
      searchClose: this.must<HTMLButtonElement>("#search-close"),
      toastStack: this.must<HTMLElement>("#toast-stack"),
      menu: this.must<HTMLElement>("#shell-menu"),
    };
  }

  private must<T extends Element>(selector: string): T {
    const element = this.root.querySelector<T>(selector);
    if (!element) {
      throw new Error(`Missing UI element: ${selector}`);
    }
    return element;
  }

  private applyElevatedState(): void {
    this.el.shell.classList.toggle("is-elevated", this.elevated);
    const title = this.elevated ? "rterminal - Administrator" : "rterminal";
    document.documentElement.dataset.elevated = String(this.elevated);
    try {
      Object.defineProperty(document, "title", { value: title, configurable: true });
    } catch {
      // The OS title is a secondary indicator; the admin badge in the UI is primary.
    }
    void this.win.setTitle(title).catch(() => {
      // Missing window title permission does not affect the in-app admin badge.
    });
  }

  private bindUi(): void {
    // Tab strip (event delegation keeps tab creation cheap).
    this.el.tabs.addEventListener("click", (event) => {
      const target = event.target as HTMLElement | null;
      const tabEl = target?.closest<HTMLElement>(".tab");
      const id = tabEl?.dataset.tabId;
      if (!id) {
        return;
      }
      if (target?.closest(".tab-close")) {
        event.stopPropagation();
        void this.closeTab(id);
        return;
      }
      this.activateTab(id, true);
    });

    this.el.tabs.addEventListener("auxclick", (event) => {
      if (event.button !== 1) {
        return;
      }
      const tabEl = (event.target as HTMLElement | null)?.closest<HTMLElement>(".tab");
      const id = tabEl?.dataset.tabId;
      if (id) {
        event.preventDefault();
        void this.closeTab(id);
      }
    });

    this.el.tabs.addEventListener(
      "wheel",
      (event) => {
        if (Math.abs(event.deltaY) > Math.abs(event.deltaX) && this.el.tabs.scrollWidth > this.el.tabs.clientWidth) {
          event.preventDefault();
          this.el.tabs.scrollLeft += event.deltaY;
        }
      },
      { passive: false },
    );

    // New tab and shell menu.
    this.el.newTabBtn.addEventListener("click", () => this.openDefaultTab());
    this.el.menuBtn.addEventListener("click", () => this.toggleMenu());
    this.el.menu.addEventListener("click", (event) => this.onMenuClick(event));
    this.el.menu.addEventListener("keydown", (event) => this.onMenuKeyDown(event));
    this.el.adminSlot.addEventListener("click", (event) => {
      if ((event.target as HTMLElement | null)?.closest("#admin-btn")) {
        const launch = this.activeTab()?.launch ?? this.lastLaunch;
        if (launch) {
          void this.elevateLaunch(launch);
        }
      }
    });

    // Window controls.
    this.el.minBtn.addEventListener("click", () => this.runWindowAction(this.win.minimize()));
    this.el.maxBtn.addEventListener("click", () => {
      this.runWindowAction(
        this.win.toggleMaximize().then(() => {
          void this.refreshMaximizedState();
        }),
      );
    });
    this.el.closeBtn.addEventListener("click", () => {
      void this.closeWindow();
    });

    // Search bar.
    this.el.searchInput.addEventListener("input", () => this.runSearch());
    this.el.searchInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        this.searchStep(event.shiftKey);
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        this.closeSearch(true);
      }
    });
    const keepSearchFocus = (event: MouseEvent): void => {
      event.preventDefault();
      this.el.searchInput.focus({ preventScroll: true });
    };
    this.el.searchPrev.addEventListener("mousedown", keepSearchFocus);
    this.el.searchNext.addEventListener("mousedown", keepSearchFocus);
    this.el.searchPrev.addEventListener("click", () => {
      this.searchStep(true);
      this.el.searchInput.focus({ preventScroll: true });
    });
    this.el.searchNext.addEventListener("click", () => {
      this.searchStep(false);
      this.el.searchInput.focus({ preventScroll: true });
    });
    this.el.searchClose.addEventListener("click", () => this.closeSearch(true));

    // Global handlers.
    window.addEventListener("keydown", this.onGlobalKeyDown, true);
    document.addEventListener("pointerdown", this.onDocumentPointerDown, true);
    document.addEventListener("contextmenu", this.onDocumentContextMenu);
    window.addEventListener("beforeunload", this.onBeforeUnload);
  }

  private readonly onGlobalKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.isComposing) {
      return;
    }
    if (!event.ctrlKey || event.altKey || event.metaKey) {
      return;
    }

    const key = event.key.toLowerCase();
    const shift = event.shiftKey;
    const editable = this.isEditableTarget(event.target);

    // Windows Terminal style tab shortcuts.
    if (shift && key === "t") {
      this.consumeShortcut(event);
      this.openDefaultTab();
      return;
    }
    if (shift && key === "w") {
      this.consumeShortcut(event);
      const active = this.activeTab();
      if (active) {
        void this.closeTab(active.id);
      }
      return;
    }
    if (key === "tab") {
      this.consumeShortcut(event);
      this.cycleTab(shift ? -1 : 1);
      return;
    }
    if (!shift && event.key >= "1" && event.key <= "9") {
      this.consumeShortcut(event);
      this.selectTabByIndex(Number(event.key) - 1);
      return;
    }
    if (shift && key === "f") {
      this.consumeShortcut(event);
      this.toggleSearch();
      return;
    }

    // Leave text editing shortcuts (copy, paste, select all) to the search input.
    if (editable) {
      return;
    }

    if (shift && key === "c") {
      this.consumeShortcut(event);
      void this.copySelection();
      return;
    }
    if (!shift && key === "c") {
      // Plain Ctrl+C copies only when text is selected; otherwise xterm sends ^C.
      if (this.activeTab()?.view.hasSelection()) {
        this.consumeShortcut(event);
        void this.copySelection();
      }
      return;
    }
    if (key === "v") {
      this.consumeShortcut(event);
      void this.pasteClipboard();
    }
  };

  private consumeShortcut(event: KeyboardEvent): void {
    event.preventDefault();
    event.stopPropagation();
  }

  private isEditableTarget(target: EventTarget | null): boolean {
    const element = target instanceof HTMLElement ? target : null;
    if (!element || element.closest(".xterm")) {
      return false;
    }
    return Boolean(element.closest("input, textarea, [contenteditable='true']"));
  }

  private readonly onDocumentPointerDown = (event: PointerEvent): void => {
    if (!this.menuOpen) {
      return;
    }
    const target = event.target as Node | null;
    if (!target) {
      return;
    }
    if (this.el.menu.contains(target) || this.el.menuBtn.contains(target)) {
      return;
    }
    this.closeMenu(false);
  };

  private readonly onDocumentContextMenu = (event: MouseEvent): void => {
    const target = event.target as HTMLElement | null;
    if (target?.closest(".search-input")) {
      return;
    }
    event.preventDefault();
    if (!target?.closest(".xterm")) {
      return;
    }
    const pane = target.closest<HTMLElement>(".terminal-pane");
    const tab = pane?.dataset.tabId ? this.tabById.get(pane.dataset.tabId) : undefined;
    if (tab && tab.id === this.activeId) {
      if (tab.view.hasSelection()) {
        void this.copySelection();
      } else if (tab.state !== "exited") {
        void this.pasteClipboard();
      }
    }
  };

  private readonly onBeforeUnload = (): void => {
    this.destroy();
  };

  // ---------------------------------------------------------------------------
  // Shells and tabs
  // ---------------------------------------------------------------------------

  private launchForShell(shell: ShellInfo): ShellLaunch {
    return { shellId: shell.id, wslDistro: shell.wslDistro };
  }

  private defaultLaunch(): ShellLaunch | null {
    const preferred = this.shells.find((shell) => shell.kind === "powershell") ?? this.shells[0];
    return preferred ? this.launchForShell(preferred) : null;
  }

  private shellForLaunch(launch: ShellLaunch): ShellInfo | undefined {
    const direct = this.shells.find((shell) => shell.id === launch.shellId);
    if (direct) {
      return direct;
    }
    if (launch.shellId === "wsl" && launch.wslDistro) {
      const distro = launch.wslDistro;
      return (
        this.shells.find((shell) => shell.kind === "wsl" && shell.wslDistro === distro) ?? {
          id: `wsl:${distro}`,
          kind: "wsl",
          label: distro,
          detail: "WSL distribution",
          wslDistro: distro,
        }
      );
    }
    if (launch.shellId.startsWith("wsl:")) {
      const distro = launch.wslDistro ?? launch.shellId.slice(4);
      return (
        this.shells.find((shell) => shell.kind === "wsl" && shell.wslDistro === distro) ?? {
          id: launch.shellId,
          kind: "wsl",
          label: distro,
          detail: "WSL distribution",
          wslDistro: distro,
        }
      );
    }
    if (launch.shellId === "wsl") {
      return { id: "wsl", kind: "wsl", label: "WSL", detail: "Default distribution", wslDistro: null };
    }
    if (launch.shellId === "powershell") {
      return { id: "powershell", kind: "powershell", label: "PowerShell", detail: "PowerShell", wslDistro: null };
    }
    if (launch.shellId === "cmd") {
      return { id: "cmd", kind: "cmd", label: "Command Prompt", detail: "cmd.exe", wslDistro: null };
    }
    return undefined;
  }

  private titleForShell(shell: ShellInfo): string {
    if (shell.kind === "powershell") {
      return "PowerShell";
    }
    if (shell.kind === "cmd") {
      return "Command Prompt";
    }
    if (shell.kind === "wsl") {
      return shell.wslDistro ? `WSL · ${shell.wslDistro}` : "WSL";
    }
    return shell.label;
  }

  private kindIcon(kind: string): string {
    if (kind === "cmd") {
      return icons.cmd;
    }
    if (kind === "wsl") {
      return icons.wsl;
    }
    return icons.powershell;
  }

  private activeTab(): Tab | undefined {
    return this.activeId ? this.tabById.get(this.activeId) : undefined;
  }

  private openDefaultTab(): void {
    const launch = this.lastLaunch ?? this.defaultLaunch();
    if (!launch) {
      this.showToast("No shell is available.");
      return;
    }
    this.openTab(launch, false);
  }

  /**
   * Create a tab, open its terminal immediately, then ask Rust to start the PTY.
   * Returns false if the terminal view or shell lookup failed before spawn.
   */
  private openTab(launch: ShellLaunch, updateLastShell: boolean): boolean {
    const shell = this.shellForLaunch(launch);
    if (!shell) {
      this.showToast("That shell is not available.");
      return false;
    }

    this.closeMenu(false);
    if (this.searchOpen) {
      this.closeSearch(false);
    }
    if (updateLastShell) {
      this.lastLaunch = this.launchForShell(shell);
    }

    const id = `tab-${crypto.randomUUID()}`;
    const pane = document.createElement("div");
    pane.className = "terminal-pane";
    pane.dataset.tabId = id;
    const host = document.createElement("div");
    host.className = "terminal-host";
    pane.appendChild(host);
    this.el.terminals.appendChild(pane);

    const tab: Tab = {
      id,
      shell,
      launch: this.launchForShell(shell),
      title: this.titleForShell(shell),
      pane,
      host,
      view: null as unknown as TerminalView,
      state: "starting",
      exitCode: null,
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
      tab.view = new TerminalView(host, {
        onData: (data) => this.onTerminalData(tab, data),
        onResize: (cols, rows) => this.onTerminalResize(tab, cols, rows),
        onSearchResults: (event) => this.onSearchResults(tab, event),
        onOpenLink: (uri) => {
          void this.openExternalLink(uri);
        },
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
      this.renderTabs();
      this.renderAdminSlot();
      this.showToast(`Could not open the terminal: ${errorMessage(error)}`);
      return false;
    }

    // The pane is already visible and active, so fit gives real initial dimensions.
    tab.view.fit();
    const initialCols = tab.view.cols;
    const initialRows = tab.view.rows;
    tab.sentCols = initialCols;
    tab.sentRows = initialRows;

    this.renderTabs();
    this.renderAdminSlot();
    tab.view.focus();

    const launchSpec = this.launchForShell(shell);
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
      this.renderTabs();
      this.renderAdminSlot();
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
    this.renderTabs();
    this.renderAdminSlot();
    if (this.activeId === tab.id) {
      tab.view.focus();
    }
  }

  private activateTab(id: string, focus: boolean): void {
    const tab = this.tabById.get(id);
    if (!tab) {
      return;
    }
    if (this.activeId !== id) {
      if (this.searchOpen) {
        this.closeSearch(false);
      }
      this.closeMenu(false);
      this.activeId = id;
      for (const candidate of this.tabs) {
        candidate.pane.classList.toggle("is-active", candidate.id === id);
      }
      this.renderTabs();
      this.renderAdminSlot();
      tab.view.fit();
      if (tab.state === "running" && (tab.view.cols !== tab.sentCols || tab.view.rows !== tab.sentRows)) {
        this.pushResize(tab, tab.view.cols, tab.view.rows);
      }
    }
    if (focus) {
      tab.view.focus();
    }
  }

  private cycleTab(direction: 1 | -1): void {
    if (this.tabs.length < 2) {
      return;
    }
    const current = this.tabs.findIndex((tab) => tab.id === this.activeId);
    const start = current < 0 ? 0 : current;
    const next = (start + direction + this.tabs.length) % this.tabs.length;
    this.activateTab(this.tabs[next].id, true);
  }

  private selectTabByIndex(index: number): void {
    const tab = this.tabs[index];
    if (tab) {
      this.activateTab(tab.id, true);
    }
  }

  private async closeTab(id: string): Promise<void> {
    const tab = this.tabById.get(id);
    if (!tab) {
      return;
    }
    const index = this.tabs.indexOf(tab);
    const wasActive = this.activeId === id;

    if (this.searchOpen && wasActive) {
      this.closeSearch(false);
    }
    this.closeMenu(false);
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
      this.renderTabs();
      this.renderAdminSlot();
      await this.closeWindow();
      return;
    }

    if (wasActive) {
      this.activeId = null;
      const next = this.tabs[Math.min(index, this.tabs.length - 1)];
      this.activateTab(next.id, true);
    } else {
      this.renderTabs();
      this.renderAdminSlot();
      this.activeTab()?.view.focus();
    }
  }

  private async closeWindow(): Promise<void> {
    try {
      await this.win.close();
    } catch (error) {
      this.showToast(`Could not close the window: ${errorMessage(error)}`);
    }
  }

  private tooltipForTab(tab: Tab): string {
    let tip = tab.title;
    if (tab.shell.kind !== "wsl" || !tab.shell.wslDistro) {
      tip += ` · ${tab.shell.detail}`;
    }
    if (this.elevated) {
      tip += " · Administrator";
    }
    if (tab.state === "starting") {
      tip += " · starting";
    } else if (tab.state === "exited") {
      tip += tab.exitCode === null ? " · ended" : ` · exited with code ${tab.exitCode}`;
    }
    return tip;
  }

  private renderTabs(): void {
    const fragment = document.createDocumentFragment();

    for (const tab of this.tabs) {
      const tabEl = document.createElement("div");
      tabEl.className = "tab";
      if (tab.id === this.activeId) {
        tabEl.classList.add("is-active");
      }
      if (tab.state === "starting") {
        tabEl.classList.add("is-starting");
      } else if (tab.state === "exited") {
        tabEl.classList.add("is-exited");
      }
      tabEl.dataset.tabId = tab.id;
      tabEl.setAttribute("role", "tab");
      tabEl.setAttribute("aria-selected", tab.id === this.activeId ? "true" : "false");
      tabEl.title = this.tooltipForTab(tab);

      const tabIcon = iconSpan("tab-icon", this.kindIcon(tab.shell.kind));
      const title = document.createElement("span");
      title.className = "tab-title";
      title.textContent = tab.title;
      tabEl.append(tabIcon, title);

      if (tab.state === "starting") {
        const starting = document.createElement("span");
        starting.className = "tab-spinner";
        starting.title = "Starting shell";
        starting.setAttribute("aria-label", "Starting shell");
        tabEl.append(starting);
      } else if (tab.state === "exited") {
        const status = document.createElement("span");
        status.className = "tab-status";
        status.title =
          tab.exitCode === null ? "Process ended" : `Process exited with code ${tab.exitCode}`;
        tabEl.append(status);
      }

      if (this.elevated) {
        const admin = iconSpan("tab-admin", icons.shield);
        admin.title = "Elevated session";
        tabEl.append(admin);
      }

      const close = document.createElement("button");
      close.type = "button";
      close.className = "tab-close";
      close.setAttribute("aria-label", `Close ${tab.title} tab`);
      close.title = "Close tab (Ctrl+Shift+W)";
      close.innerHTML = icons.closeSmall;
      tabEl.append(close);

      fragment.append(tabEl);
    }

    this.el.tabs.replaceChildren(fragment);

    // Keep the active tab visible without moving the whole page.
    const activeEl = this.el.tabs.querySelector<HTMLElement>(".tab.is-active");
    if (activeEl) {
      const left = activeEl.offsetLeft;
      const right = left + activeEl.offsetWidth;
      if (left < this.el.tabs.scrollLeft) {
        this.el.tabs.scrollLeft = left;
      } else if (right > this.el.tabs.scrollLeft + this.el.tabs.clientWidth) {
        this.el.tabs.scrollLeft = right - this.el.tabs.clientWidth;
      }
    }
  }

  private renderAdminSlot(): void {
    this.el.adminSlot.replaceChildren();
    if (this.elevated) {
      const badge = document.createElement("span");
      badge.className = "admin-badge";
      badge.title = "This window runs with administrator rights. Every tab is elevated.";
      badge.append(iconSpan("icon icon-13", icons.shield));
      const label = document.createElement("span");
      label.textContent = "Administrator";
      badge.append(label);
      this.el.adminSlot.append(badge);
      return;
    }

    const button = document.createElement("button");
    button.id = "admin-btn";
    button.type = "button";
    button.className = "admin-btn";
    const launch = this.activeTab()?.launch ?? this.lastLaunch;
    const shell = launch ? this.shellForLaunch(launch) : undefined;
    const shellTitle = shell ? this.titleForShell(shell) : "the selected shell";
    button.title = `Open a new elevated window with ${shellTitle} (UAC prompt)`;
    button.setAttribute("aria-label", `Open a new administrator window with ${shellTitle}`);
    button.append(iconSpan("icon icon-13", icons.shield));
    const label = document.createElement("span");
    label.textContent = "Admin";
    button.append(label);
    this.el.adminSlot.append(button);
  }

  // ---------------------------------------------------------------------------
  // PTY events and terminal callbacks
  // ---------------------------------------------------------------------------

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
        this.showToast(`Could not send input to the shell: ${message}`);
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

  private onOutput(payload: OutputPayload): void {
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

  private onExit(payload: ExitPayload): void {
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
    const detail = payload.code === null ? "Process ended" : `Process exited with code ${payload.code}`;
    tab.view.writeNotice(`\r\n\x1b[2m[${detail}]\x1b[0m\r\n`);
    this.renderTabs();
    this.renderAdminSlot();
  }

  // ---------------------------------------------------------------------------
  // Menu, search, clipboard, links, elevation
  // ---------------------------------------------------------------------------

  private toggleMenu(): void {
    if (this.menuOpen) {
      this.closeMenu(false);
    } else {
      this.openMenu();
    }
  }

  private openMenu(): void {
    if (this.menuOpen) {
      return;
    }
    this.renderMenu();
    this.el.menu.hidden = false;
    this.menuOpen = true;
    this.el.menuBtn.classList.add("is-open");
    this.el.menuBtn.setAttribute("aria-expanded", "true");

    const rect = this.el.menuBtn.getBoundingClientRect();
    const menuWidth = this.el.menu.offsetWidth;
    const maxLeft = Math.max(8, window.innerWidth - menuWidth - 8);
    const left = Math.min(Math.max(8, rect.left), maxLeft);
    this.el.menu.style.left = `${Math.round(left)}px`;
    this.el.menu.style.top = `${Math.round(rect.bottom + 7)}px`;

    this.menuItems = Array.from(this.el.menu.querySelectorAll<HTMLButtonElement>(".menu-item"));
    this.menuItems[0]?.focus({ preventScroll: true });
  }

  private closeMenu(focusButton: boolean): void {
    if (!this.menuOpen) {
      return;
    }
    this.menuOpen = false;
    this.menuItems = [];
    this.el.menu.hidden = true;
    this.el.menuBtn.classList.remove("is-open");
    this.el.menuBtn.setAttribute("aria-expanded", "false");
    if (focusButton) {
      this.el.menuBtn.focus({ preventScroll: true });
    }
  }

  private renderMenu(): void {
    const menu = this.el.menu;
    menu.replaceChildren();

    if (this.elevated) {
      const note = document.createElement("div");
      note.className = "menu-elevated-note";
      note.append(iconSpan("icon icon-14", icons.shield));
      const text = document.createElement("span");
      text.textContent = "This window is elevated. New tabs open as administrator.";
      note.append(text);
      menu.append(note);
    }

    const addHeading = (label: string, admin: boolean): void => {
      const heading = document.createElement("div");
      heading.className = `menu-heading${admin ? " is-admin" : ""}`;
      if (admin) {
        heading.append(iconSpan("icon icon-12", icons.shield));
      }
      const title = document.createElement("span");
      title.textContent = label;
      heading.append(title);
      if (admin) {
        const hint = document.createElement("span");
        hint.className = "menu-heading-hint";
        hint.textContent = "New window";
        heading.append(hint);
      }
      menu.append(heading);
    };

    const addItem = (shell: ShellInfo, admin: boolean): void => {
      const item = document.createElement("button");
      item.type = "button";
      item.className = `menu-item${admin ? " is-admin" : ""}`;
      item.setAttribute("role", "menuitem");
      item.dataset.shellId = shell.id;
      item.dataset.wslDistro = shell.wslDistro ?? "";
      item.dataset.action = admin ? "elevate" : "new-tab";
      item.title = admin
        ? `Open ${shell.label} as administrator in a new window`
        : `Open a new ${shell.label} tab`;

      item.append(iconSpan("menu-icon", admin ? icons.shield : this.kindIcon(shell.kind)));
      const text = document.createElement("span");
      text.className = "menu-item-text";
      const label = document.createElement("span");
      label.className = "menu-item-label";
      label.textContent = shell.label;
      const detail = document.createElement("span");
      detail.className = "menu-item-detail";
      detail.textContent = shell.detail;
      text.append(label, detail);
      item.append(text);
      menu.append(item);
    };

    addHeading("New tab", false);
    if (this.shells.length === 0) {
      const empty = document.createElement("div");
      empty.className = "menu-empty";
      empty.textContent = "No shells were found.";
      menu.append(empty);
    } else {
      for (const shell of this.shells) {
        addItem(shell, false);
      }
    }

    if (!this.elevated && this.shells.length > 0) {
      const separator = document.createElement("div");
      separator.className = "menu-separator";
      separator.setAttribute("role", "separator");
      menu.append(separator);
      addHeading("Run as administrator", true);
      for (const shell of this.shells) {
        addItem(shell, true);
      }
    }

    const footer = document.createElement("div");
    footer.className = "menu-footer";
    const version = document.createElement("span");
    version.textContent = `rterminal v${this.version}`;
    const status = document.createElement("span");
    status.textContent = this.elevated ? "Administrator" : "Standard user";
    footer.append(version, status);
    menu.append(footer);
  }

  private onMenuClick(event: MouseEvent): void {
    const item = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>(".menu-item");
    if (!item) {
      return;
    }
    const shellId = item.dataset.shellId;
    if (!shellId) {
      return;
    }
    const distro = item.dataset.wslDistro || null;
    const action = item.dataset.action;
    const shell = this.shellForLaunch({ shellId, wslDistro: distro });
    if (!shell) {
      this.showToast("That shell is not available.");
      return;
    }
    const launch = this.launchForShell(shell);
    if (action === "elevate") {
      this.closeMenu(false);
      void this.elevateLaunch(launch);
      return;
    }
    this.openTab(launch, true);
  }

  private onMenuKeyDown(event: KeyboardEvent): void {
    const count = this.menuItems.length;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.closeMenu(true);
      return;
    }
    if (event.key === "Tab") {
      this.closeMenu(false);
      return;
    }
    if (count === 0) {
      return;
    }
    const current = this.menuItems.indexOf(document.activeElement as HTMLButtonElement);
    let next = -1;
    if (event.key === "ArrowDown") {
      next = (current + 1 + count) % count;
    } else if (event.key === "ArrowUp") {
      next = (current - 1 + count) % count;
    } else if (event.key === "Home") {
      next = 0;
    } else if (event.key === "End") {
      next = count - 1;
    }
    if (next >= 0) {
      event.preventDefault();
      event.stopPropagation();
      this.menuItems[next]?.focus({ preventScroll: true });
    }
  }

  private toggleSearch(): void {
    if (this.searchOpen) {
      this.closeSearch(true);
    } else {
      this.openSearch();
    }
  }

  private openSearch(): void {
    const tab = this.activeTab();
    if (!tab) {
      return;
    }
    this.closeMenu(false);
    this.searchOpen = true;
    this.el.searchBar.hidden = false;
    this.el.searchInput.focus({ preventScroll: true });
    this.el.searchInput.select();
    if (this.el.searchInput.value.length > 0) {
      this.runSearch();
    } else {
      this.setSearchCount(null);
    }
  }

  private closeSearch(refocusTerminal: boolean): void {
    if (!this.searchOpen) {
      return;
    }
    this.searchOpen = false;
    this.el.searchBar.hidden = true;
    this.activeTab()?.view.clearSearch();
    this.setSearchCount(null);
    if (refocusTerminal) {
      this.activeTab()?.view.focus();
    }
  }

  private runSearch(): void {
    const query = this.el.searchInput.value;
    const tab = this.activeTab();
    if (!tab) {
      return;
    }
    if (query.length === 0) {
      tab.view.clearSearch();
      this.setSearchCount(null);
      return;
    }
    tab.view.searchNext(query);
  }

  private searchStep(backwards: boolean): void {
    const query = this.el.searchInput.value;
    const tab = this.activeTab();
    if (!tab || query.length === 0) {
      return;
    }
    if (backwards) {
      tab.view.searchPrevious(query);
    } else {
      tab.view.searchNext(query);
    }
  }

  private onSearchResults(tab: Tab, event: ISearchResultChangeEvent): void {
    if (!this.searchOpen || tab.id !== this.activeId || this.el.searchInput.value.length === 0) {
      return;
    }
    if (event.resultCount <= 0) {
      this.el.searchCount.textContent = "0/0";
      this.el.searchCount.classList.add("is-no-results");
      this.el.searchCount.title = "No matches";
      return;
    }
    const position = event.resultIndex >= 0 ? String(event.resultIndex + 1) : "?";
    this.el.searchCount.textContent = `${position}/${event.resultCount}`;
    this.el.searchCount.classList.remove("is-no-results");
    this.el.searchCount.title = `${event.resultCount} matches`;
  }

  private setSearchCount(text: string | null): void {
    this.el.searchCount.textContent = text ?? "";
    this.el.searchCount.classList.remove("is-no-results");
    this.el.searchCount.removeAttribute("title");
  }

  private async copySelection(): Promise<void> {
    const tab = this.activeTab();
    const text = tab?.view.getSelection() ?? "";
    if (!text) {
      return;
    }
    try {
      await api.clipboardWriteText(text);
    } catch (error) {
      this.showToast(errorMessage(error));
    }
  }

  private async pasteClipboard(): Promise<void> {
    const tab = this.activeTab();
    if (!tab || tab.state === "exited") {
      return;
    }
    try {
      const text = await api.clipboardReadText();
      if (!text) {
        return;
      }
      // Only paste if the same tab is still active and alive after the await.
      const current = this.activeTab();
      if (!current || current.id !== tab.id || this.tabById.get(tab.id) !== tab || current.state === "exited") {
        return;
      }
      tab.view.paste(text);
      tab.view.focus();
    } catch (error) {
      this.showToast(errorMessage(error));
    }
  }

  private async openExternalLink(uri: string): Promise<void> {
    try {
      await api.openExternalUrl(uri);
    } catch (error) {
      this.showToast(errorMessage(error));
    }
  }

  private async elevateLaunch(launch: ShellLaunch): Promise<void> {
    if (this.elevating) {
      return;
    }
    this.elevating = true;
    try {
      await api.elevateShell(launch.shellId, launch.wslDistro);
      this.showToast("Opened a new administrator window.", "success");
    } catch (error) {
      const message = errorMessage(error);
      this.showToast(message, /cancel/i.test(message) ? "info" : "error");
    } finally {
      this.elevating = false;
    }
  }

  // ---------------------------------------------------------------------------
  // Window sizing, toasts, cleanup
  // ---------------------------------------------------------------------------

  private scheduleFit(): void {
    if (this.fitFrame) {
      return;
    }
    this.fitFrame = requestAnimationFrame(() => {
      this.fitFrame = 0;
      const tab = this.activeTab();
      if (tab) {
        tab.view.fit();
      }
    });
  }

  private runWindowAction(action: Promise<void>): void {
    void action.catch((error: unknown) => {
      this.showToast(`Window action failed: ${errorMessage(error)}`);
    });
  }

  private async refreshMaximizedState(): Promise<void> {
    let maximized = false;
    try {
      maximized = await this.win.isMaximized();
    } catch {
      return;
    }
    this.el.shell.classList.toggle("is-maximized", maximized);
    this.el.maxBtn.innerHTML = iconHtml("icon icon-12", maximized ? icons.restore : icons.maximize);
    const label = maximized ? "Restore" : "Maximize";
    this.el.maxBtn.setAttribute("aria-label", label);
    this.el.maxBtn.title = label;
  }

  private showToast(message: string, kind: ToastKind = "error"): void {
    while (this.el.toastStack.children.length >= 3) {
      const first = this.el.toastStack.firstElementChild as HTMLElement | null;
      if (!first) {
        break;
      }
      this.removeToast(first);
    }

    const toast = document.createElement("div");
    toast.className = `toast toast-${kind}`;
    toast.setAttribute("role", kind === "error" ? "alert" : "status");
    const icon = kind === "error" ? icons.alert : kind === "success" ? icons.check : icons.info;
    toast.append(iconSpan("toast-icon", icon));
    const text = document.createElement("span");
    text.className = "toast-text";
    text.textContent = message;
    toast.append(text);
    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.className = "toast-dismiss";
    dismiss.setAttribute("aria-label", "Dismiss notification");
    dismiss.title = "Dismiss";
    dismiss.innerHTML = icons.closeSmall;
    dismiss.addEventListener("click", () => this.removeToast(toast));
    toast.append(dismiss);

    this.el.toastStack.append(toast);
    const timer = window.setTimeout(() => this.removeToast(toast), kind === "error" ? 6500 : 4200);
    this.toastTimers.set(toast, timer);
  }

  private removeToast(toast: HTMLElement): void {
    const timer = this.toastTimers.get(toast);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      this.toastTimers.delete(toast);
    }
    toast.remove();
  }

  // ---------------------------------------------------------------------------
  // Control API bridge (opt-in; called through the Rust loopback server)
  // ---------------------------------------------------------------------------

  private async onControlRequest(payload: ControlRequestPayload): Promise<void> {
    try {
      const data = await this.executeControlAction(payload.action, payload.args);
      await api.controlRespond(payload.requestId, true, data ?? null, null);
    } catch (error) {
      try {
        await api.controlRespond(payload.requestId, false, null, errorMessage(error));
      } catch {
        // The request may have timed out or the window may be closing.
      }
    }
  }

  private async executeControlAction(action: string, rawArgs: unknown): Promise<unknown> {
    const args = rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
      ? (rawArgs as Record<string, unknown>)
      : {};
    switch (action) {
      case "state":
        return this.controlState();
      case "terminal_text":
        return this.controlTerminalText(args);
      case "new_tab":
        return this.controlNewTab(args);
      case "close_tab":
        return this.controlCloseTab(args);
      case "select_tab":
        return this.controlSelectTab(args);
      case "send_text":
        return this.controlSendText(args);
      case "shortcut":
        return this.controlShortcut(args);
      case "search":
        return this.controlSearch(args);
      case "menu":
        return this.controlMenu(args);
      default:
        throw new Error(`Unknown control action: ${action}`);
    }
  }

  private controlTabArg(args: Record<string, unknown>): Tab {
    const tabId = typeof args.tabId === "string" ? args.tabId : null;
    const tab = tabId ? this.tabById.get(tabId) : this.activeTab();
    if (!tab) {
      throw new Error(tabId ? `Tab not found: ${tabId}` : "There is no active tab.");
    }
    return tab;
  }

  private controlSearchState(): Record<string, unknown> {
    return {
      open: this.searchOpen,
      query: this.el.searchInput.value,
      count: this.el.searchCount.textContent ?? "",
      noResults: this.el.searchCount.classList.contains("is-no-results"),
      activeTabId: this.activeId,
    };
  }

  private controlMenuState(): Record<string, unknown> {
    const items = this.menuOpen
      ? Array.from(this.el.menu.querySelectorAll<HTMLButtonElement>(".menu-item")).map((item, index) => ({
          index,
          shellId: item.dataset.shellId ?? "",
          wslDistro: item.dataset.wslDistro || null,
          action: item.dataset.action ?? "",
          label: item.querySelector(".menu-item-label")?.textContent ?? "",
          detail: item.querySelector(".menu-item-detail")?.textContent ?? "",
        }))
      : [];
    return { open: this.menuOpen, items };
  }

  private controlState(): Record<string, unknown> {
    const active = this.activeTab();
    return {
      version: this.version,
      elevated: this.elevated,
      activeTabId: this.activeId,
      lastShell: this.lastLaunch,
      tabs: this.tabs.map((tab) => ({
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
      })),
      shells: this.shells,
      search: this.controlSearchState(),
      menu: this.controlMenuState(),
      toasts: Array.from(this.el.toastStack.querySelectorAll<HTMLElement>(".toast-text")).map(
        (node) => node.textContent ?? "",
      ),
      selection: active?.view.getSelection() ?? "",
      diagnostics: [...this.diagnostics],
    };
  }

  private installDiagnostics(): void {
    // Gated by controlEnabled in init(): automations read diagnostics, users do not.
    const record = (level: string, values: unknown[]): void => {
      const text = values.map((value) => errorMessage(value)).join(" ").slice(0, 500);
      this.diagnostics.push(`${level}: ${text}`);
      if (this.diagnostics.length > 40) {
        this.diagnostics.shift();
      }
    };
    const originalWarn = console.warn.bind(console);
    const originalError = console.error.bind(console);
    console.warn = (...values: unknown[]) => {
      record("warn", values);
      originalWarn(...values);
    };
    console.error = (...values: unknown[]) => {
      record("error", values);
      originalError(...values);
    };
    window.addEventListener("error", this.onWindowError);
    window.addEventListener("unhandledrejection", this.onUnhandledRejection);
  }

  private readonly onWindowError = (event: ErrorEvent): void => {
    this.diagnostics.push(`window-error: ${event.message}`);
    if (this.diagnostics.length > 40) {
      this.diagnostics.shift();
    }
  };

  private readonly onUnhandledRejection = (event: PromiseRejectionEvent): void => {
    this.diagnostics.push(`unhandled-rejection: ${errorMessage(event.reason)}`);
    if (this.diagnostics.length > 40) {
      this.diagnostics.shift();
    }
  };

  private controlTerminalText(args: Record<string, unknown>): Record<string, unknown> {
    const tab = this.controlTabArg(args);
    const buffer = tab.view.term.buffer.active;
    const requested = typeof args.maxLines === "number" && Number.isFinite(args.maxLines) ? Math.floor(args.maxLines) : 2000;
    const maxLines = Math.max(1, Math.min(20000, requested));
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

  private controlNewTab(args: Record<string, unknown>): Record<string, unknown> {
    const shellId = typeof args.shellId === "string" && args.shellId.length > 0 ? args.shellId : null;
    const wslDistro = typeof args.wslDistro === "string" && args.wslDistro.length > 0 ? args.wslDistro : null;
    const explicit = shellId !== null;
    let launch: ShellLaunch | null;
    if (shellId !== null) {
      launch = { shellId, wslDistro };
    } else {
      launch = this.lastLaunch ?? this.defaultLaunch();
    }
    if (!launch) {
      throw new Error("No shell is available.");
    }
    if (!this.shellForLaunch(launch)) {
      throw new Error(`Shell is not available: ${launch.shellId}`);
    }
    if (!this.openTab(launch, explicit)) {
      throw new Error("Could not open the tab.");
    }
    return { tabId: this.activeId, opened: true };
  }

  private controlCloseTab(args: Record<string, unknown>): Record<string, unknown> {
    const tab = this.controlTabArg(args);
    const remainingTabs = this.tabs.length - 1;
    const id = tab.id;
    if (remainingTabs === 0) {
      // Let controlRespond reach the HTTP client before the window starts to close.
      window.setTimeout(() => {
        void this.closeTab(id);
      }, 60);
    } else {
      void this.closeTab(id);
    }
    return { tabId: id, closed: true, remainingTabs, closingWindow: remainingTabs === 0 };
  }

  private controlSelectTab(args: Record<string, unknown>): Record<string, unknown> {
    let tab: Tab | undefined;
    if (typeof args.tabId === "string") {
      tab = this.tabById.get(args.tabId);
    } else if (typeof args.index === "number" && Number.isFinite(args.index)) {
      const index = Math.floor(args.index);
      if (index >= 0 && index < this.tabs.length) {
        tab = this.tabs[index];
      }
    } else {
      throw new Error("Provide tabId or index.");
    }
    if (!tab) {
      throw new Error("Tab not found.");
    }
    this.activateTab(tab.id, false);
    return { tabId: tab.id, activeTabId: this.activeId };
  }

  private async controlSendText(args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const tab = this.controlTabArg(args);
    const text = typeof args.text === "string" ? args.text : "";
    if (text.length === 0) {
      throw new Error("text must be a non-empty string.");
    }
    if (tab.state === "exited") {
      throw new Error("The shell in this tab has exited.");
    }
    const payload = args.appendNewline === true ? `${text}\r` : text;
    if (tab.state === "starting") {
      this.onTerminalData(tab, payload);
      return { tabId: tab.id, sent: true, buffered: true, chars: payload.length };
    }
    await api.writeSession(tab.id, payload);
    return { tabId: tab.id, sent: true, buffered: false, chars: payload.length };
  }

  private controlShortcut(args: Record<string, unknown>): Record<string, unknown> {
    const rawKeys = Array.isArray(args.keys)
      ? args.keys.filter((key): key is string => typeof key === "string" && key.length > 0)
      : [];
    if (rawKeys.length === 0) {
      throw new Error("keys must be a non-empty array of key names.");
    }
    let ctrlKey = false;
    let shiftKey = false;
    let altKey = false;
    let metaKey = false;
    let keyName: string | null = null;
    for (const raw of rawKeys) {
      const token = raw.toLowerCase();
      if (token === "ctrl" || token === "control") {
        ctrlKey = true;
      } else if (token === "shift") {
        shiftKey = true;
      } else if (token === "alt") {
        altKey = true;
      } else if (token === "meta" || token === "win") {
        metaKey = true;
      } else {
        if (keyName !== null) {
          throw new Error("Only one non-modifier key is allowed.");
        }
        keyName = raw;
      }
    }
    if (keyName === null) {
      throw new Error("keys must include a non-modifier key.");
    }
    const lower = keyName.toLowerCase();
    let key: string;
    let code: string;
    if (lower === "tab") {
      key = "Tab";
      code = "Tab";
    } else if (lower === "enter" || lower === "return") {
      key = "Enter";
      code = "Enter";
    } else if (lower === "escape" || lower === "esc") {
      key = "Escape";
      code = "Escape";
    } else if (lower === "space") {
      key = " ";
      code = "Space";
    } else if (/^[a-z]$/.test(lower)) {
      key = shiftKey ? lower.toUpperCase() : lower;
      code = `Key${lower.toUpperCase()}`;
    } else if (/^[0-9]$/.test(lower)) {
      key = lower;
      code = `Digit${lower}`;
    } else {
      key = keyName;
      code = keyName;
    }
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
      activeTabId: this.activeId,
      tabCount: this.tabs.length,
    };
  }

  private controlSearch(args: Record<string, unknown>): Record<string, unknown> {
    const operation = typeof args.operation === "string" ? args.operation : "";
    if (!this.activeTab()) {
      throw new Error("There is no active tab.");
    }
    switch (operation) {
      case "open":
        this.openSearch();
        break;
      case "close":
        this.closeSearch(false);
        break;
      case "toggle":
        this.toggleSearch();
        break;
      case "query": {
        if (!this.searchOpen) {
          this.openSearch();
        }
        this.el.searchInput.value = typeof args.query === "string" ? args.query : "";
        this.runSearch();
        break;
      }
      case "next":
        if (!this.searchOpen) {
          throw new Error("Search is not open.");
        }
        this.searchStep(false);
        break;
      case "previous":
        if (!this.searchOpen) {
          throw new Error("Search is not open.");
        }
        this.searchStep(true);
        break;
      default:
        throw new Error(`Unknown search operation: ${operation}`);
    }
    return this.controlSearchState();
  }

  private controlMenu(args: Record<string, unknown>): Record<string, unknown> {
    const operation = typeof args.operation === "string" ? args.operation : "";
    switch (operation) {
      case "open":
        this.openMenu();
        break;
      case "close":
        this.closeMenu(false);
        break;
      case "toggle":
        this.toggleMenu();
        break;
      case "pick": {
        if (!this.menuOpen) {
          throw new Error("Open the menu before picking an item.");
        }
        const shellId = typeof args.shellId === "string" ? args.shellId : null;
        const wslDistro = typeof args.wslDistro === "string" ? args.wslDistro : null;
        const action = typeof args.action === "string" ? args.action : "new-tab";
        const items = Array.from(this.el.menu.querySelectorAll<HTMLButtonElement>(".menu-item"));
        const item = items.find(
          (candidate) =>
            candidate.dataset.action === action &&
            (shellId === null || candidate.dataset.shellId === shellId) &&
            (wslDistro === null || (candidate.dataset.wslDistro || null) === wslDistro),
        );
        if (!item) {
          throw new Error("Menu item not found.");
        }
        item.click();
        break;
      }
      default:
        throw new Error(`Unknown menu operation: ${operation}`);
    }
    return this.controlMenuState();
  }

  private destroy(): void {
    for (const unlisten of this.unlistenFns.splice(0)) {
      try {
        unlisten();
      } catch {
        // The window is unloading; ignore listener cleanup errors.
      }
    }
    for (const unlisten of this.uiUnlistenFns.splice(0)) {
      try {
        unlisten();
      } catch {
        // The window is unloading; ignore listener cleanup errors.
      }
    }
    if (this.fitFrame) {
      cancelAnimationFrame(this.fitFrame);
      this.fitFrame = 0;
    }
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    window.removeEventListener("keydown", this.onGlobalKeyDown, true);
    window.removeEventListener("error", this.onWindowError);
    window.removeEventListener("unhandledrejection", this.onUnhandledRejection);
    document.removeEventListener("pointerdown", this.onDocumentPointerDown, true);
    document.removeEventListener("contextmenu", this.onDocumentContextMenu);
    window.removeEventListener("beforeunload", this.onBeforeUnload);
    for (const timer of this.toastTimers.values()) {
      window.clearTimeout(timer);
    }
    this.toastTimers.clear();
    for (const tab of this.tabs) {
      if (tab.resizeTimer) {
        window.clearTimeout(tab.resizeTimer);
        tab.resizeTimer = 0;
      }
      tab.view.dispose();
    }
    this.tabs = [];
    this.tabById.clear();
    this.activeId = null;
  }
}
