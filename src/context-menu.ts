export interface ContextMenuTargets {
  getTab(id: string): { id: string; state: string; view: { hasSelection(): boolean } } | undefined;
  activeTabId(): string | null;
  copySelection(): void;
  pasteClipboard(): void;
}

/** Handles right-clicks inside terminals: copy selection or paste when none is selected. */
export class ContextMenuActions {
  constructor(private readonly targets: ContextMenuTargets) {}

  bind(): void {
    document.addEventListener("contextmenu", this.onContextMenu);
  }

  destroy(): void {
    document.removeEventListener("contextmenu", this.onContextMenu);
  }

  private readonly onContextMenu = (event: MouseEvent): void => {
    const target = event.target as HTMLElement | null;
    if (target?.closest(".search-input")) {
      return;
    }
    event.preventDefault();
    if (!target?.closest(".xterm")) {
      return;
    }
    const pane = target.closest<HTMLElement>(".terminal-pane");
    const tab = pane?.dataset.tabId ? this.targets.getTab(pane.dataset.tabId) : undefined;
    if (!tab || tab.id !== this.targets.activeTabId()) {
      return;
    }
    if (tab.view.hasSelection()) {
      this.targets.copySelection();
    } else if (tab.state !== "exited") {
      this.targets.pasteClipboard();
    }
  };
}
