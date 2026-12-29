import { errorMessage } from "./api";

export interface ClipboardView {
  hasSelection(): boolean;
  getSelection(): string;
  paste(text: string): void;
  focus(): void;
}

export interface ClipboardTab {
  id: string;
  state: string;
  view: ClipboardView;
}

export interface ClipboardTabs {
  activeTab(): ClipboardTab | undefined;
}

export interface ClipboardApi {
  clipboardWriteText(text: string): Promise<void>;
  clipboardReadText(): Promise<string>;
}

/** Copy and paste actions for the active tab, including async paste safety checks. */
export class ClipboardActions {
  constructor(
    private readonly tabs: ClipboardTabs,
    private readonly invoke: ClipboardApi,
    private readonly notify: (message: string) => void,
  ) {}

  async copySelection(): Promise<void> {
    const text = this.tabs.activeTab()?.view.getSelection() ?? "";
    if (!text) {
      return;
    }
    try {
      await this.invoke.clipboardWriteText(text);
    } catch (error) {
      this.notify(errorMessage(error));
    }
  }

  async pasteClipboard(): Promise<void> {
    const tab = this.tabs.activeTab();
    if (!tab || tab.state === "exited") {
      return;
    }
    try {
      const text = await this.invoke.clipboardReadText();
      if (!text) {
        return;
      }
      // Paste only if the same tab is still active and alive after the await.
      const current = this.tabs.activeTab();
      if (!current || current.id !== tab.id || current.state === "exited") {
        return;
      }
      tab.view.paste(text);
      tab.view.focus();
    } catch (error) {
      this.notify(errorMessage(error));
    }
  }
}
