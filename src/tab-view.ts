import type { ISearchResultChangeEvent } from "@xterm/addon-search";
import { TerminalView } from "./terminal";

export interface TabViewCallbacks {
  onData: (data: string) => void;
  onResize: (cols: number, rows: number) => void;
  onSearchResults: (event: ISearchResultChangeEvent) => void;
  onOpenLink: (uri: string) => void;
}

export interface TabViewMount {
  pane: HTMLDivElement;
  host: HTMLDivElement;
  view: TerminalView;
}

/** Append one terminal pane and create its xterm.js view. Removes the pane on failure. */
export function mountTabView(
  terminals: HTMLElement,
  tabId: string,
  callbacks: TabViewCallbacks,
): TabViewMount {
  const pane = document.createElement("div");
  pane.className = "terminal-pane";
  pane.dataset.tabId = tabId;
  const host = document.createElement("div");
  host.className = "terminal-host";
  pane.append(host);
  terminals.append(pane);
  try {
    const view = new TerminalView(host, callbacks);
    return { pane, host, view };
  } catch (error) {
    pane.remove();
    throw error;
  }
}
