import { icons } from "./icons";
import { iconHtml } from "./ui";

/** Element lookups for the static app shell markup. */
export interface AppElements {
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

/** Build the static app shell inside the root container and return its elements. */
export function mountAppShell(root: HTMLElement): AppElements {
  root.innerHTML = `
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

  return {
    shell: must<HTMLElement>(root, "#app-shell"),
    tabs: must<HTMLElement>(root, "#tabs"),
    newTabBtn: must<HTMLButtonElement>(root, "#new-tab-btn"),
    menuBtn: must<HTMLButtonElement>(root, "#shell-menu-btn"),
    adminSlot: must<HTMLElement>(root, "#admin-slot"),
    minBtn: must<HTMLButtonElement>(root, "#win-min"),
    maxBtn: must<HTMLButtonElement>(root, "#win-max"),
    closeBtn: must<HTMLButtonElement>(root, "#win-close"),
    terminals: must<HTMLElement>(root, "#terminals"),
    searchBar: must<HTMLElement>(root, "#search-bar"),
    searchInput: must<HTMLInputElement>(root, "#search-input"),
    searchCount: must<HTMLElement>(root, "#search-count"),
    searchPrev: must<HTMLButtonElement>(root, "#search-prev"),
    searchNext: must<HTMLButtonElement>(root, "#search-next"),
    searchClose: must<HTMLButtonElement>(root, "#search-close"),
    toastStack: must<HTMLElement>(root, "#toast-stack"),
    menu: must<HTMLElement>(root, "#shell-menu"),
  };
}

function must<T extends Element>(root: HTMLElement, selector: string): T {
  const element = root.querySelector<T>(selector);
  if (!element) {
    throw new Error(`Missing UI element: ${selector}`);
  }
  return element;
}
