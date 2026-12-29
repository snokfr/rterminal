import { errorMessage } from "./api";
import { icons } from "./icons";
import { iconHtml } from "./ui";

export interface WindowChromeElements {
  shell: HTMLElement;
  minBtn: HTMLButtonElement;
  maxBtn: HTMLButtonElement;
  closeBtn: HTMLButtonElement;
}

export interface WindowChromeApi {
  minimize(): Promise<void>;
  toggleMaximize(): Promise<void>;
  isMaximized(): Promise<boolean>;
  close(): Promise<void>;
  setTitle(title: string): Promise<void>;
}

/** Owns custom title-bar window buttons, window title, and maximize/restore state. */
export class WindowChrome {
  constructor(
    private readonly el: WindowChromeElements,
    private readonly win: WindowChromeApi,
    private readonly notify: (message: string) => void,
  ) {}

  init(elevated: boolean): void {
    this.applyElevatedState(elevated);
    this.el.minBtn.addEventListener("click", this.onMinimize);
    this.el.maxBtn.addEventListener("click", this.onMaximize);
    this.el.closeBtn.addEventListener("click", this.onClose);
    void this.refreshMaximizedState();
  }

  destroy(): void {
    this.el.minBtn.removeEventListener("click", this.onMinimize);
    this.el.maxBtn.removeEventListener("click", this.onMaximize);
    this.el.closeBtn.removeEventListener("click", this.onClose);
  }

  handleResized(): void {
    void this.refreshMaximizedState();
  }

  async closeWindow(): Promise<void> {
    try {
      await this.win.close();
    } catch (error) {
      this.notify(`Could not close the window: ${errorMessage(error)}`);
    }
  }

  private applyElevatedState(elevated: boolean): void {
    this.el.shell.classList.toggle("is-elevated", elevated);
    const title = elevated ? "rterminal - Administrator" : "rterminal";
    document.documentElement.dataset.elevated = String(elevated);
    try {
      Object.defineProperty(document, "title", { value: title, configurable: true });
    } catch {
      // The OS title is a secondary indicator; the admin badge in the UI is primary.
    }
    void this.win.setTitle(title).catch(() => {
      // Missing window title permission does not affect the in-app admin badge.
    });
  }

  private readonly onMinimize = (): void => {
    this.runAction(this.win.minimize());
  };

  private readonly onMaximize = (): void => {
    this.runAction(
      this.win.toggleMaximize().then(() => {
        void this.refreshMaximizedState();
      }),
    );
  };

  private readonly onClose = (): void => {
    void this.closeWindow();
  };

  private runAction(action: Promise<void>): void {
    void action.catch((error: unknown) => {
      this.notify(`Window action failed: ${errorMessage(error)}`);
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
}
