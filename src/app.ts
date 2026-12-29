import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, errorMessage, listenControlRequests, listenPtyExit, listenPtyOutput } from "./api";
import type { ShellInfo } from "./api";
import { renderAdminSlot } from "./admin-slot";
import { ClipboardActions } from "./clipboard-actions";
import { ControlBridge } from "./control-bridge";
import { createControlHost } from "./control-host";
import { icons } from "./icons";
import { ShellMenu } from "./menu";
import { SearchController } from "./search";
import { launchForShell } from "./shell-meta";
import { mountAppShell, type AppElements } from "./shell-view";
import { resolveShortcut } from "./shortcuts";
import { TabStrip } from "./tab-strip";
import { TabManager } from "./tabs";
import { ToastStack } from "./toasts";
import { iconHtml } from "./ui";
import { WindowLauncher } from "./window-launch";

/**
 * App shell: window chrome, elevation, links, and wiring between the tab/session
 * manager, find bar, shell menu, clipboard actions, toasts, and optional control bridge.
 */
export class App {
  private readonly root: HTMLElement;
  private readonly win = getCurrentWindow();

  private elevated = false;
  private version = "";
  private shells: ShellInfo[] = [];
  private controlEnabled = false;

  private el!: AppElements;
  private toasts!: ToastStack;
  private launcher!: WindowLauncher;
  private clipboard!: ClipboardActions;
  private resizeObserver: ResizeObserver | null = null;
  private tabStrip!: TabStrip;
  private tabs!: TabManager;
  private menu!: ShellMenu;
  private search!: SearchController;
  private bridge: ControlBridge | null = null;

  private readonly unlistenFns: Array<() => void> = [];
  private readonly uiUnlistenFns: Array<() => void> = [];

  constructor(root: HTMLElement) {
    this.root = root;
  }

  async init(): Promise<void> {
    const info = await api.bootstrap();
    this.version = info.version;
    this.elevated = info.elevated;
    this.shells = info.shells;
    this.controlEnabled = info.controlEnabled;

    this.el = mountAppShell(this.root);
    this.toasts = new ToastStack(this.el.toastStack);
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
  // Controllers and UI bindings
  // ---------------------------------------------------------------------------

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
        onSelectShell: (shell, mode) => {
          const launch = launchForShell(shell);
          if (mode === "elevate") {
            void this.launcher.elevate(launch);
          } else if (mode === "deelevate") {
            void this.launcher.deelevate(launch);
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
      showToast: (message) => this.toasts.show(message),
      onOpenLink: (uri) => {
        void this.openExternalLink(uri);
      },
      onSearchResults: (tabId, event) => this.search.onResults(tabId, event),
      closeWindow: () => this.closeWindow(),
    });

    this.launcher = new WindowLauncher((message, kind) => this.toasts.show(message, kind));
    this.clipboard = new ClipboardActions(this.tabs, api, (message) => this.toasts.show(message));

    this.bridge = new ControlBridge(
      createControlHost({
        version: () => this.version,
        elevated: () => this.elevated,
        shells: () => this.shells,
        tabs: this.tabs,
        toasts: () => this.toasts.texts(),
        search: this.search,
        menu: this.menu,
      }),
    );

    this.tabStrip.bind();
    this.menu.bind();
    this.search.bind();
  }

  private bindUi(): void {
    // New tab and shell menu.
    this.el.newTabBtn.addEventListener("click", () => this.tabs.openDefaultTab());
    this.el.menuBtn.addEventListener("click", () => this.menu.toggle());
    this.el.adminSlot.addEventListener("click", (event) => {
      const target = event.target as HTMLElement | null;
      const launch = this.tabs.activeTab()?.launch ?? this.tabs.lastShell;
      if (!launch) {
        return;
      }
      if (target?.closest("#admin-btn")) {
        void this.launcher.elevate(launch);
      } else if (target?.closest("#standard-btn")) {
        void this.launcher.deelevate(launch);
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
  // Global shortcuts, context menu, links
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
        void this.clipboard.copySelection();
        break;
      case "paste":
        void this.clipboard.pasteClipboard();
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
        void this.clipboard.copySelection();
      } else if (tab.state !== "exited") {
        void this.clipboard.pasteClipboard();
      }
    }
  };

  private readonly onBeforeUnload = (): void => {
    this.destroy();
  };

  private async openExternalLink(uri: string): Promise<void> {
    try {
      await api.openExternalUrl(uri);
    } catch (error) {
      this.toasts.show(errorMessage(error));
    }
  }

  // ---------------------------------------------------------------------------
  // Window controls and cleanup
  // ---------------------------------------------------------------------------

  private async closeWindow(): Promise<void> {
    try {
      await this.win.close();
    } catch (error) {
      this.toasts.show(`Could not close the window: ${errorMessage(error)}`);
    }
  }

  private runWindowAction(action: Promise<void>): void {
    void action.catch((error: unknown) => {
      this.toasts.show(`Window action failed: ${errorMessage(error)}`);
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
    this.toasts.destroy();
  }
}
