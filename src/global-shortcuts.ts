import { resolveShortcut } from "./shortcuts";

export interface GlobalShortcutTargets {
  activeTab(): { id: string; view: { hasSelection(): boolean } } | undefined;
  openDefaultTab(): void;
  closeTab(id: string): void;
  cycleTab(direction: 1 | -1): void;
  selectTabByIndex(index: number): void;
  toggleSearch(): void;
  copySelection(): void;
  pasteClipboard(): void;
}

/** Routes window-level keyboard shortcuts to tab, search, and clipboard actions. */
export class GlobalShortcuts {
  constructor(private readonly targets: GlobalShortcutTargets) {}

  bind(): void {
    window.addEventListener("keydown", this.onKeyDown, true);
  }

  destroy(): void {
    window.removeEventListener("keydown", this.onKeyDown, true);
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.isComposing) {
      return;
    }
    const active = this.targets.activeTab();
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
    event.preventDefault();
    event.stopPropagation();
    switch (match.action) {
      case "new-tab":
        this.targets.openDefaultTab();
        break;
      case "close-tab":
        if (active) {
          this.targets.closeTab(active.id);
        }
        break;
      case "next-tab":
        this.targets.cycleTab(1);
        break;
      case "previous-tab":
        this.targets.cycleTab(-1);
        break;
      case "select-tab":
        if (match.tabIndex !== undefined) {
          this.targets.selectTabByIndex(match.tabIndex);
        }
        break;
      case "toggle-search":
        this.targets.toggleSearch();
        break;
      case "copy":
        this.targets.copySelection();
        break;
      case "paste":
        this.targets.pasteClipboard();
        break;
    }
  };

  private isEditableTarget(target: EventTarget | null): boolean {
    const element = target instanceof HTMLElement ? target : null;
    if (!element || element.closest(".xterm")) {
      return false;
    }
    return Boolean(element.closest("input, textarea, [contenteditable='true']"));
  }
}
