export type ShortcutAction =
  | "new-tab"
  | "close-tab"
  | "next-tab"
  | "previous-tab"
  | "select-tab"
  | "toggle-search"
  | "copy"
  | "paste";

export interface ShortcutInput {
  key: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  /** True when focus is in a text field that is not the terminal. */
  editable: boolean;
  /** True when the active terminal has selected text. */
  hasSelection: boolean;
}

export interface ShortcutMatch {
  action: ShortcutAction;
  /** Zero-based tab index for `select-tab` (Ctrl+1..9). */
  tabIndex?: number;
}

/**
 * Resolve one keydown event to an app shortcut. Pure so routing stays testable and
 * the global handler in `app.ts` only performs the returned action.
 */
export function resolveShortcut(input: ShortcutInput): ShortcutMatch | null {
  if (!input.ctrlKey || input.altKey || input.metaKey) {
    return null;
  }
  const key = input.key.toLowerCase();
  const shift = input.shiftKey;

  // Windows Terminal style tab shortcuts work even while the search box is focused.
  if (shift && key === "t") {
    return { action: "new-tab" };
  }
  if (shift && key === "w") {
    return { action: "close-tab" };
  }
  if (key === "tab") {
    return { action: shift ? "previous-tab" : "next-tab" };
  }
  if (!shift && key >= "1" && key <= "9") {
    return { action: "select-tab", tabIndex: Number(key) - 1 };
  }
  if (shift && key === "f") {
    return { action: "toggle-search" };
  }

  // Leave copy, paste, and select-all in text fields to the browser/input.
  if (input.editable) {
    return null;
  }

  if (shift && key === "c") {
    return { action: "copy" };
  }
  if (key === "c") {
    // Plain Ctrl+C copies only when text is selected; otherwise xterm sends ^C.
    return input.hasSelection ? { action: "copy" } : null;
  }
  if (key === "v") {
    return { action: "paste" };
  }
  return null;
}
