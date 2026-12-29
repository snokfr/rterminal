import type { ShellInfo } from "./api";
import type {
  ControlHost,
  ControlMenuTarget,
  ControlSearchTarget,
} from "./control-bridge";
import { findShell } from "./shell-meta";
import { controlTabSnapshots, terminalTextSnapshot } from "./tab-snapshots";
import type { TabManager } from "./tabs";

/** Tab operations the control host needs from the tab manager. */
export type ControlTabSource = Pick<
  TabManager,
  | "activeTabId"
  | "lastShell"
  | "allTabs"
  | "defaultLaunch"
  | "openTab"
  | "closeTab"
  | "activateTab"
  | "getTab"
  | "sendText"
  | "activeSelection"
>;

export interface ControlHostSources {
  version(): string;
  elevated(): boolean;
  shells(): readonly ShellInfo[];
  tabs: ControlTabSource;
  toasts(): string[];
  search: ControlSearchTarget;
  menu: ControlMenuTarget;
}

/** Build the control bridge's host adapter from app controllers. */
export function createControlHost(sources: ControlHostSources): ControlHost {
  return {
    version: () => sources.version(),
    elevated: () => sources.elevated(),
    shells: () => sources.shells(),
    activeTabId: () => sources.tabs.activeTabId,
    lastShell: () => sources.tabs.lastShell,
    tabs: () => controlTabSnapshots(sources.tabs.allTabs(), sources.tabs.activeTabId),
    defaultLaunch: () => sources.tabs.defaultLaunch(),
    hasShell: (launch) => Boolean(findShell(sources.shells(), launch)),
    openTab: (launch, updateLastShell) => sources.tabs.openTab(launch, updateLastShell),
    closeTab: (id) => {
      void sources.tabs.closeTab(id);
    },
    activateTab: (id) => sources.tabs.activateTab(id, false),
    terminalText: (tabId, maxLines) => {
      const tab = sources.tabs.getTab(tabId);
      if (!tab) {
        throw new Error(`Tab not found: ${tabId}`);
      }
      return terminalTextSnapshot(tab, maxLines);
    },
    sendText: (tabId, text, appendNewline) => {
      const tab = sources.tabs.getTab(tabId);
      if (!tab) {
        throw new Error(`Tab not found: ${tabId}`);
      }
      return sources.tabs.sendText(tab, text, appendNewline);
    },
    selection: () => sources.tabs.activeSelection(),
    toasts: () => sources.toasts(),
    search: sources.search,
    menu: sources.menu,
  };
}
