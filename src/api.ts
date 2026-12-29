import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export const PTY_OUTPUT_EVENT = "pty://output";
export const PTY_EXIT_EVENT = "pty://exit";
export const CONTROL_REQUEST_EVENT = "control://request";
export const LAUNCH_LATE_EVENT = "launch://late";

export interface ShellInfo {
  id: string;
  kind: string;
  label: string;
  detail: string;
  wslDistro: string | null;
}

export interface ShellLaunch {
  shellId: string;
  wslDistro: string | null;
}

export interface BootstrapInfo {
  version: string;
  elevated: boolean;
  integrity: string;
  launchShell: ShellLaunch | null;
  shells: ShellInfo[];
  controlEnabled: boolean;
}

export interface ControlRequestPayload {
  requestId: string;
  action: string;
  args: unknown;
}

export interface OutputPayload {
  id: string;
  data: string;
}

export interface ExitPayload {
  id: string;
  code: number | null;
}

export const api = {
  bootstrap: (): Promise<BootstrapInfo> => invoke<BootstrapInfo>("bootstrap"),

  createSession: (
    id: string,
    shellId: string,
    wslDistro: string | null,
    cols: number,
    rows: number,
  ): Promise<void> =>
    invoke<void>("create_session", { id, shellId, wslDistro, cols, rows }),

  writeSession: (id: string, data: string): Promise<void> =>
    invoke<void>("write_session", { id, data }),

  resizeSession: (id: string, cols: number, rows: number): Promise<void> =>
    invoke<void>("resize_session", { id, cols, rows }),

  closeSession: (id: string): Promise<void> => invoke<void>("close_session", { id }),

  elevateShell: (shellId: string, wslDistro: string | null): Promise<void> =>
    invoke<void>("elevate_shell", { shellId, wslDistro }),

  deelevateShell: (shellId: string, wslDistro: string | null): Promise<void> =>
    invoke<void>("deelevate_shell", { shellId, wslDistro }),

  openExternalUrl: (url: string): Promise<void> =>
    invoke<void>("open_external_url", { url }),

  clipboardReadText: (): Promise<string> => invoke<string>("clipboard_read_text"),

  clipboardWriteText: (text: string): Promise<void> =>
    invoke<void>("clipboard_write_text", { text }),

  controlReady: (): Promise<boolean> => invoke<boolean>("control_ready"),

  controlRespond: (
    requestId: string,
    ok: boolean,
    data: unknown,
    error: string | null,
  ): Promise<void> => invoke<void>("control_respond", { requestId, ok, data, error }),

  launchReady: (): Promise<void> => invoke<void>("launch_ready"),

  launchFailed: (): Promise<void> => invoke<void>("launch_failed"),
};

export function listenPtyOutput(handler: (payload: OutputPayload) => void): Promise<UnlistenFn> {
  return listen<OutputPayload>(PTY_OUTPUT_EVENT, (event) => handler(event.payload));
}

export function listenPtyExit(handler: (payload: ExitPayload) => void): Promise<UnlistenFn> {
  return listen<ExitPayload>(PTY_EXIT_EVENT, (event) => handler(event.payload));
}

export function listenControlRequests(handler: (payload: ControlRequestPayload) => void): Promise<UnlistenFn> {
  return listen<ControlRequestPayload>(CONTROL_REQUEST_EVENT, (event) => handler(event.payload));
}

/** Listen for a slow no-admin launch that reports ready or failed after the wait timeout. */
export function listenLaunchLate(handler: (message: string) => void): Promise<UnlistenFn> {
  return listen<string>(LAUNCH_LATE_EVENT, (event) => handler(event.payload));
}

/** Decode a base64 payload from the Rust batcher into raw bytes for xterm.js. */
export function decodeBase64(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function errorMessage(error: unknown): string {
  if (typeof error === "string") {
    return error;
  }
  if (error instanceof Error) {
    return error.message;
  }
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string") {
      return message;
    }
  }
  return "An unexpected error occurred.";
}
