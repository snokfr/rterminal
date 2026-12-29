import { api, errorMessage } from "./api";

/** Errors caused by a session closing while input or resize calls are in flight. */
export function isBenignSessionError(message: string): boolean {
  const lower = message.toLowerCase();
  return lower.includes("session has ended") || lower.includes("session not found");
}

/** Send input to a running PTY session and report unexpected failures. */
export function writeSessionInput(
  tabId: string,
  data: string,
  isCurrent: () => boolean,
  notifyError: (message: string) => void,
): void {
  if (!data) {
    return;
  }
  void api.writeSession(tabId, data).catch((error: unknown) => {
    if (!isCurrent()) {
      return;
    }
    const message = errorMessage(error);
    if (!isBenignSessionError(message)) {
      notifyError(`Could not send input to the shell: ${message}`);
    }
  });
}

/** Send a PTY resize and log unexpected failures. */
export function resizeSession(tabId: string, cols: number, rows: number): void {
  void api.resizeSession(tabId, cols, rows).catch((error: unknown) => {
    const message = errorMessage(error);
    if (!isBenignSessionError(message)) {
      console.warn("Terminal resize failed.", message);
    }
  });
}
