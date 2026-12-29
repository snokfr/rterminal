import { api, errorMessage } from "./api";
import type { ShellLaunch } from "./api";
import type { ToastKind } from "./toasts";

export interface LaunchApi {
  elevateShell(shellId: string, wslDistro: string | null): Promise<void>;
  deelevateShell(shellId: string, wslDistro: string | null): Promise<void>;
}

export type LaunchNotify = (message: string, kind?: ToastKind) => void;

/**
 * Starts a new elevated or no-admin window for a shell. Only one launch request
 * can be in flight at a time so a double click cannot open two windows.
 */
export class WindowLauncher {
  private busy = false;

  constructor(
    private readonly notify: LaunchNotify,
    private readonly invoke: LaunchApi = api,
  ) {}

  elevate(launch: ShellLaunch): Promise<boolean> {
    return this.run(
      () => this.invoke.elevateShell(launch.shellId, launch.wslDistro),
      "Opened a new administrator window.",
      true,
    );
  }

  deelevate(launch: ShellLaunch): Promise<boolean> {
    return this.run(
      () => this.invoke.deelevateShell(launch.shellId, launch.wslDistro),
      "Opened a new window without administrator rights.",
      false,
    );
  }

  private async run(
    action: () => Promise<void>,
    successMessage: string,
    showCancelledAsInfo: boolean,
  ): Promise<boolean> {
    if (this.busy) {
      return false;
    }
    this.busy = true;
    try {
      await action();
      this.notify(successMessage, "success");
      return true;
    } catch (error) {
      const message = errorMessage(error);
      this.notify(message, showCancelledAsInfo && /cancel/i.test(message) ? "info" : "error");
      return false;
    } finally {
      this.busy = false;
    }
  }
}
