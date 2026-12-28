/** Pure argument parsing and validation for control API requests. */

export type ControlArgs = Record<string, unknown>;

export const DEFAULT_MAX_LINES = 2000;
export const MIN_MAX_LINES = 1;
export const MAX_MAX_LINES = 20000;

export interface TerminalTextArgs {
  tabId: string | null;
  maxLines: number;
}

export interface NewTabArgs {
  shellId: string | null;
  wslDistro: string | null;
  explicit: boolean;
}

export interface SelectTabArgs {
  tabId?: string;
  index?: number;
}

export interface SendTextArgs {
  tabId: string | null;
  text: string;
  appendNewline: boolean;
}

export interface ShortcutDescriptor {
  key: string;
  code: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}

export interface SearchArgs {
  operation: string;
  query: string | null;
}

export interface MenuArgs {
  operation: string;
  shellId: string | null;
  wslDistro: string | null;
  action: string;
}

/** Treat non-object args as an empty object instead of rejecting the request. */
export function controlArgs(raw: unknown): ControlArgs {
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as ControlArgs)
    : {};
}

/** Tab id argument; an absent or non-string value selects the active tab. */
export function tabIdArg(args: ControlArgs): string | null {
  return typeof args.tabId === "string" ? args.tabId : null;
}

/** Clamp requested buffer lines to 1..20000; default 2000. */
export function parseMaxLines(value: unknown): number {
  const requested =
    typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : DEFAULT_MAX_LINES;
  return Math.max(MIN_MAX_LINES, Math.min(MAX_MAX_LINES, requested));
}

export function parseTerminalTextArgs(args: ControlArgs): TerminalTextArgs {
  return { tabId: tabIdArg(args), maxLines: parseMaxLines(args.maxLines) };
}

function optionalNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function parseNewTabArgs(args: ControlArgs): NewTabArgs {
  const shellId = optionalNonEmptyString(args.shellId);
  return {
    shellId,
    wslDistro: optionalNonEmptyString(args.wslDistro),
    explicit: shellId !== null,
  };
}

/**
 * Parse `select_tab` arguments. A string tabId wins over an index, matching the
 * original routing. Invalid values throw before the page touches any tab.
 */
export function parseSelectTabArgs(args: ControlArgs): SelectTabArgs {
  if (typeof args.tabId === "string") {
    return { tabId: args.tabId };
  }
  if (typeof args.index === "number" && Number.isFinite(args.index)) {
    const index = Math.floor(args.index);
    if (index < 0) {
      throw new Error("Tab not found.");
    }
    return { index };
  }
  throw new Error("Provide tabId or index.");
}

export function parseSendTextArgs(args: ControlArgs): SendTextArgs {
  const text = typeof args.text === "string" ? args.text : "";
  if (text.length === 0) {
    throw new Error("text must be a non-empty string.");
  }
  return { tabId: tabIdArg(args), text, appendNewline: args.appendNewline === true };
}

/** Convert `shortcut` key names to a keyboard event descriptor. */
export function parseShortcutKeys(args: ControlArgs): ShortcutDescriptor {
  const rawKeys = Array.isArray(args.keys)
    ? args.keys.filter((key): key is string => typeof key === "string" && key.length > 0)
    : [];
  if (rawKeys.length === 0) {
    throw new Error("keys must be a non-empty array of key names.");
  }

  let ctrlKey = false;
  let shiftKey = false;
  let altKey = false;
  let metaKey = false;
  let keyName: string | null = null;
  for (const raw of rawKeys) {
    const token = raw.toLowerCase();
    if (token === "ctrl" || token === "control") {
      ctrlKey = true;
    } else if (token === "shift") {
      shiftKey = true;
    } else if (token === "alt") {
      altKey = true;
    } else if (token === "meta" || token === "win") {
      metaKey = true;
    } else {
      if (keyName !== null) {
        throw new Error("Only one non-modifier key is allowed.");
      }
      keyName = raw;
    }
  }
  if (keyName === null) {
    throw new Error("keys must include a non-modifier key.");
  }

  const lower = keyName.toLowerCase();
  let key: string;
  let code: string;
  if (lower === "tab") {
    key = "Tab";
    code = "Tab";
  } else if (lower === "enter" || lower === "return") {
    key = "Enter";
    code = "Enter";
  } else if (lower === "escape" || lower === "esc") {
    key = "Escape";
    code = "Escape";
  } else if (lower === "space") {
    key = " ";
    code = "Space";
  } else if (/^[a-z]$/.test(lower)) {
    key = shiftKey ? lower.toUpperCase() : lower;
    code = `Key${lower.toUpperCase()}`;
  } else if (/^[0-9]$/.test(lower)) {
    key = lower;
    code = `Digit${lower}`;
  } else {
    key = keyName;
    code = keyName;
  }
  return { key, code, ctrlKey, shiftKey, altKey, metaKey };
}

export function parseSearchArgs(args: ControlArgs): SearchArgs {
  return {
    operation: typeof args.operation === "string" ? args.operation : "",
    query: typeof args.query === "string" ? args.query : null,
  };
}

export function parseMenuArgs(args: ControlArgs): MenuArgs {
  return {
    operation: typeof args.operation === "string" ? args.operation : "",
    shellId: typeof args.shellId === "string" ? args.shellId : null,
    wslDistro: typeof args.wslDistro === "string" ? args.wslDistro : null,
    action: typeof args.action === "string" ? args.action : "new-tab",
  };
}
