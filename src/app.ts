import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  api,
  errorMessage,
  listenControlRequests,
  listenLaunchLate,
  listenPtyExit,
  listenPtyOutput,
} from "./api";
import type { ShellInfo } from "./api";
import { renderAdminSlot } from "./admin-slot";
import { ClipboardActions } from "./clipboard-actions";
import { ContextMenuActions } from "./context-menu";
import { ControlBridge } from "./control-bridge";
import { createControlHost } from "./control-host";
import { GlobalShortcuts } from "./global-shortcuts";
import { ShellMenu } from "./menu";
import { SearchController } from "./search";
import { launchForShell } from "./shell-meta";
import { mountAppShell, type AppElements } from "./shell-view";
import { TabStrip } from "./tab-strip";
import { TabManager } from "./tabs";
import { ToastStack } from "./toasts";
import { WindowChrome } from "./window-chrome";
import { WindowLauncher } from "./window-launch";

/**
 * App shell: bootstrap wiring between the DOM view and the independent controllers
 * for tabs, menu, search, clipboard, shortcuts, context menu, window chrome, and
 * the optional control bridge.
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
  private chrome!: WindowChrome;
  private launcher!: WindowLauncher;
  private clipboard!: ClipboardActions;
  private shortcuts!: GlobalShortcuts;
  private contextMenu!: ContextMenuActions;
  private resizeObserver: ResizeObserver | null = null;
  private tabStrip!: TabStrip;
  private tabs!: TabManager;
  private menu!: ShellMenu;
  private search!: SearchController;
  private bridge: ControlBridge | null = null;

  private readonly unlistenFns: Array<() => void> = [];
  private readonly uiUnlistenFns: Array<() => void> = [];

  // Shared actions passed to every controller that triggers them.
  private readonly newTab = (): void => this.tabs.openDefaultTab();
  private readonly closeTab = (id: string): void => {
    void this.tabs.closeTab(id);
  };
  private readonly copySelection = (): void => {
    void this.clipboard.copySelection();
  };
  private readonly pasteClipboard = (): void => {
    void this.clipboard.pasteClipboard();
  };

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
    this.chrome = new WindowChrome(
      {
        shell: this.el.shell,
        minBtn: this.el.minBtn,
        maxBtn: this.el.maxBtn,
        closeBtn: this.el.closeBtn,
      },
      this.win,
      (message) => this.toasts.show(message),
    );
    this.createControllers();
    this.chrome.init(this.elevated);
    this.bindUi();

    // Diagnostics only exist for API-driven runs. Normal sessions keep clean consoles.
    if (this.controlEnabled) {
      this.bridge?.enableDiagnostics();
    }

    // Register PTY listeners before any tab exists so no early output can be lost.
    const unlistenOutput = await listenPtyOutput((payload) => this.tabs.onOutput(payload));
    const unlistenExit = await listenPtyExit((payload) => this.tabs.onExit(payload));
    this.unlistenFns.push(unlistenOutput, unlistenExit);
    try {
      const unlistenLate = await listenLaunchLate((message) => this.toasts.show(message));
      this.unlistenFns.push(unlistenLate);
    } catch (error) {
      console.warn("The slow-launch status listener was not available.", error);
    }

    this.resizeObserver = new ResizeObserver(() => this.tabs.scheduleFit());
    this.resizeObserver.observe(this.el.terminals);

    try {
      const unlistenResized = await this.win.onResized(() => {
        this.tabs.scheduleFit();
        this.chrome.handleResized();
      });
      this.uiUnlistenFns.push(unlistenResized);
    } catch (error) {
      console.warn("Window resize listener was not available.", error);
    }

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
      onCloseTab: this.closeTab,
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
      closeWindow: () => this.chrome.closeWindow(),
    });

    this.launcher = new WindowLauncher((message, kind) => this.toasts.show(message, kind));
    this.clipboard = new ClipboardActions(this.tabs, api, (message) => this.toasts.show(message));
    this.shortcuts = new GlobalShortcuts({
      activeTab: () => this.tabs.activeTab(),
      openDefaultTab: this.newTab,
      closeTab: this.closeTab,
      cycleTab: (direction) => this.tabs.cycleTab(direction),
      selectTabByIndex: (index) => this.tabs.selectTabByIndex(index),
      toggleSearch: () => this.search.toggle(),
      copySelection: this.copySelection,
      pasteClipboard: this.pasteClipboard,
    });
    this.contextMenu = new ContextMenuActions({
      getTab: (id) => this.tabs.getTab(id),
      activeTabId: () => this.tabs.activeTabId,
      copySelection: this.copySelection,
      pasteClipboard: this.pasteClipboard,
    });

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
    this.el.newTabBtn.addEventListener("click", this.newTab);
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

    this.shortcuts.bind();
    this.contextMenu.bind();
    window.addEventListener("beforeunload", this.onBeforeUnload);
  }

  private updateAdminSlot(): void {
    const launch = this.tabs.activeTab()?.launch ?? this.tabs.lastShell;
    renderAdminSlot(this.el.adminSlot, this.elevated, this.shells, launch);
  }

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
    window.removeEventListener("beforeunload", this.onBeforeUnload);
    this.contextMenu.destroy();
    this.shortcuts.destroy();
    this.chrome.destroy();
    this.menu.destroy();
    this.search.destroy();
    this.tabStrip.destroy();
    this.tabs.destroy();
    this.bridge?.destroy();
    this.toasts.destroy();
  }
}
