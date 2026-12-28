import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, errorMessage, listenControlRequests, listenPtyExit, listenPtyOutput } from "./api";
import type { ShellInfo, ShellLaunch } from "./api";
import { renderAdminSlot } from "./admin-slot";
import { ControlBridge } from "./control-bridge";
import { icons } from "./icons";
import { ShellMenu } from "./menu";
import { SearchController } from "./search";
import { findShell, launchForShell } from "./shell-meta";
import { resolveShortcut } from "./shortcuts";
import { TabStrip } from "./tab-strip";
import { TabManager } from "./tabs";
import { iconHtml, iconSpan } from "./ui";

type ToastKind = "error" | "info" | "success";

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

/**
 * App shell: window chrome, elevation, clipboard, links, toasts, and wiring between
 * the tab/session manager, find bar, shell menu, and optional control bridge.
 */
export class App {
  private readonly root: HTMLElement;
  private readonly win = getCurrentWindow();

  private elevated = false;
  private version = "";
  private shells: ShellInfo[] = [];
  private controlEnabled = false;
  private elevating = false;

  private el!: Elements;
  private resizeObserver: ResizeObserver | null = null;
  private tabStrip!: TabStrip;
  private tabs!: TabManager;
  private menu!: ShellMenu;
  private search!: SearchController;
  private bridge: ControlBridge | null = null;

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

    this.buildDom();
    this.createControllers();
    this.applyElevatedState();
    this.bindUi();

    // Diagnostics only exist for API-driven runs. Normal sessions keep clean consoles.
    if (this.controlEnabled) {
      this.bridge?.enableDiagnostics();
    }

    // Register PTY listeners before any tab exists so no early output can be lost.
    const unlistenOutput = await listenPtyOutput((payload) => this.tabs.onOutput(payload));
    const unlistenExit = await listenPtyExit((payload) => this.tabs.onExit(payload));
    this.unlistenFns.push(unlistenOutput, unlistenExit);

    this.resizeObserver = new ResizeObserver(() => this.tabs.scheduleFit());
    this.resizeObserver.observe(this.el.terminals);

    try {
      const unlistenResized = await this.win.onResized(() => {
        this.tabs.scheduleFit();
        void this.refreshMaximizedState();
      });
      this.uiUnlistenFns.push(unlistenResized);
    } catch (error) {
      console.warn("Window resize listener was not available.", error);
    }
    void this.refreshMaximizedState();

    this.tabs.init(info.launchShell);

    if (this.controlEnabled) {
      try {
        const unlistenControl = await listenControlRequests((payload) => {
          void this.bridge?.handleRequest(payload);
        });
        this.unlistenFns.push(unlistenControl);
        await api.controlReady();
      } catch (error) {
        console.warn("The control API was not started.", error);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // DOM construction, controllers, bindings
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

  private createControllers(): void {
    this.search = new SearchController(
      {
        bar: this.el.searchBar,
        input: this.el.searchInput,
        count: this.el.searchCount,
        prev: this.el.searchPrev,
        next: this.el.searchNext,
        close: this.el.searchClose,
      },
      {
        activeTarget: () => this.tabs.activeTab()?.view ?? null,
        activeTabId: () => this.tabs.activeTabId,
        beforeOpen: () => this.menu.close(false),
      },
    );

    this.menu = new ShellMenu(
      { menu: this.el.menu, button: this.el.menuBtn },
      {
        shells: () => this.shells,
        isElevated: () => this.elevated,
        version: () => this.version,
        onSelectShell: (shell, admin) => {
          const launch = launchForShell(shell);
          if (admin) {
            void this.elevateLaunch(launch);
          } else {
            this.tabs.openTab(launch, true);
          }
        },
      },
    );

    this.tabStrip = new TabStrip(this.el.tabs, {
      onActivateTab: (id) => this.tabs.activateTab(id, true),
      onCloseTab: (id) => {
        void this.tabs.closeTab(id);
      },
    });

    this.tabs = new TabManager(this.el.terminals, this.tabStrip, {
      shells: () => this.shells,
      isElevated: () => this.elevated,
      onTabsChanged: () => this.updateAdminSlot(),
      closeTransientUi: () => {
        this.menu.close(false);
        this.search.close(false);
      },
      showToast: (message) => this.showToast(message),
      onOpenLink: (uri) => {
        void this.openExternalLink(uri);
      },
      onSearchResults: (tabId, event) => this.search.onResults(tabId, event),
      closeWindow: () => this.closeWindow(),
    });

    this.bridge = new ControlBridge({
      version: () => this.version,
      elevated: () => this.elevated,
      shells: () => this.shells,
      activeTabId: () => this.tabs.activeTabId,
      lastShell: () => this.tabs.lastShell,
      tabs: () => this.tabs.controlTabs(),
      defaultLaunch: () => this.tabs.defaultLaunch(),
      hasShell: (launch) => Boolean(findShell(this.shells, launch)),
      openTab: (launch, updateLastShell) => this.tabs.openTab(launch, updateLastShell),
      closeTab: (id) => {
        void this.tabs.closeTab(id);
      },
      activateTab: (id) => this.tabs.activateTab(id, false),
      terminalText: (tabId, maxLines) => {
        const tab = this.tabs.getTab(tabId);
        if (!tab) {
          throw new Error(`Tab not found: ${tabId}`);
        }
        return this.tabs.terminalText(tab, maxLines);
      },
      sendText: (tabId, text, appendNewline) => {
        const tab = this.tabs.getTab(tabId);
        if (!tab) {
          throw new Error(`Tab not found: ${tabId}`);
        }
        return this.tabs.sendText(tab, text, appendNewline);
      },
      selection: () => this.tabs.activeSelection(),
      toasts: () =>
        Array.from(this.el.toastStack.querySelectorAll<HTMLElement>(".toast-text")).map(
          (node) => node.textContent ?? "",
        ),
      search: this.search,
      menu: this.menu,
    });

    this.tabStrip.bind();
    this.menu.bind();
    this.search.bind();
  }

  private bindUi(): void {
    // New tab and shell menu.
    this.el.newTabBtn.addEventListener("click", () => this.tabs.openDefaultTab());
    this.el.menuBtn.addEventListener("click", () => this.menu.toggle());
    this.el.adminSlot.addEventListener("click", (event) => {
      if ((event.target as HTMLElement | null)?.closest("#admin-btn")) {
        const launch = this.tabs.activeTab()?.launch ?? this.tabs.lastShell;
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

    // Global handlers. Menu, search, and tab-strip listeners live in their controllers.
    window.addEventListener("keydown", this.onGlobalKeyDown, true);
    document.addEventListener("contextmenu", this.onDocumentContextMenu);
    window.addEventListener("beforeunload", this.onBeforeUnload);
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

  private updateAdminSlot(): void {
    const launch = this.tabs.activeTab()?.launch ?? this.tabs.lastShell;
    renderAdminSlot(this.el.adminSlot, this.elevated, this.shells, launch);
  }

  // ---------------------------------------------------------------------------
  // Global shortcuts, context menu, clipboard, links, elevation
  // ---------------------------------------------------------------------------

  private readonly onGlobalKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.isComposing) {
      return;
    }
    const active = this.tabs.activeTab();
    const match = resolveShortcut({
      key: event.key,
      ctrlKey: event.ctrlKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      metaKey: event.metaKey,
      editable: this.isEditableTarget(event.target),
      hasSelection: active?.view.hasSelection() ?? false,
    });
    if (!match) {
      return;
    }
    this.consumeShortcut(event);
    switch (match.action) {
      case "new-tab":
        this.tabs.openDefaultTab();
        break;
      case "close-tab":
        if (active) {
          void this.tabs.closeTab(active.id);
        }
        break;
      case "next-tab":
        this.tabs.cycleTab(1);
        break;
      case "previous-tab":
        this.tabs.cycleTab(-1);
        break;
      case "select-tab":
        if (match.tabIndex !== undefined) {
          this.tabs.selectTabByIndex(match.tabIndex);
        }
        break;
      case "toggle-search":
        this.search.toggle();
        break;
      case "copy":
        void this.copySelection();
        break;
      case "paste":
        void this.pasteClipboard();
        break;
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
    const tab = pane?.dataset.tabId ? this.tabs.getTab(pane.dataset.tabId) : undefined;
    if (tab && tab.id === this.tabs.activeTabId) {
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

  private async copySelection(): Promise<void> {
    const text = this.tabs.activeTab()?.view.getSelection() ?? "";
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
    const tab = this.tabs.activeTab();
    if (!tab || tab.state === "exited") {
      return;
    }
    try {
      const text = await api.clipboardReadText();
      if (!text) {
        return;
      }
      // Only paste if the same tab is still active and alive after the await.
      const current = this.tabs.activeTab();
      if (!current || current.id !== tab.id || current.state === "exited") {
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
  // Window controls, toasts, cleanup
  // ---------------------------------------------------------------------------

  private async closeWindow(): Promise<void> {
    try {
      await this.win.close();
    } catch (error) {
      this.showToast(`Could not close the window: ${errorMessage(error)}`);
    }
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
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    window.removeEventListener("keydown", this.onGlobalKeyDown, true);
    document.removeEventListener("contextmenu", this.onDocumentContextMenu);
    window.removeEventListener("beforeunload", this.onBeforeUnload);
    this.menu.destroy();
    this.search.destroy();
    this.tabStrip.destroy();
    this.tabs.destroy();
    this.bridge?.destroy();
    for (const timer of this.toastTimers.values()) {
      window.clearTimeout(timer);
    }
    this.toastTimers.clear();
  }
}
