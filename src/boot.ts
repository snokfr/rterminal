import { errorMessage } from "./api";

export interface BootDeps {
  /** Initialize the app and open the first tab. */
  initApp(): Promise<void>;
  showWindow(): Promise<void>;
  focusWindow(): Promise<void>;
  renderFatal(message: string): void;
  /** Tell a parent window that launched this one through runas that the UI is ready. */
  signalReady(): Promise<void>;
  /** Tell a parent window that launched this one through runas that startup failed. */
  signalFailed(): Promise<void>;
  logError(message: string, error: unknown): void;
}

/**
 * Run startup in order: initialize the app, show and focus the window, then report
 * the launch outcome to the parent. A failed init or a failed show reports failure
 * and never reports ready.
 */
export async function bootApp(deps: BootDeps): Promise<boolean> {
  let healthy = false;
  try {
    await deps.initApp();
    healthy = true;
  } catch (error) {
    deps.logError("rterminal startup failed.", error);
    try {
      deps.renderFatal(errorMessage(error));
    } catch (renderError) {
      deps.logError("Could not render the startup error.", renderError);
    }
  }

  let shown = false;
  try {
    await deps.showWindow();
    shown = true;
  } catch (error) {
    deps.logError("Could not show the rterminal window.", error);
  }
  try {
    await deps.focusWindow();
  } catch (error) {
    deps.logError("Could not focus the rterminal window.", error);
  }

  const ready = healthy && shown;
  try {
    if (ready) {
      await deps.signalReady();
    } else {
      await deps.signalFailed();
    }
  } catch (error) {
    deps.logError("Could not signal launch status.", error);
  }
  return ready;
}
