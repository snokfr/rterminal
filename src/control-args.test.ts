// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_LINES,
  controlArgs,
  parseMaxLines,
  parseMenuArgs,
  parseNewTabArgs,
  parseSearchArgs,
  parseSelectTabArgs,
  parseSendTextArgs,
  parseShortcutKeys,
  parseTerminalTextArgs,
  tabIdArg,
} from "./control-args";

describe("control argument validation", () => {
  it("coerces non-object args to an empty object", () => {
    expect(controlArgs({ text: "hi" })).toEqual({ text: "hi" });
    expect(controlArgs(null)).toEqual({});
    expect(controlArgs("text")).toEqual({});
    expect(controlArgs(["a"])).toEqual({});
    expect(controlArgs(undefined)).toEqual({});
  });

  it("reads an optional tab id", () => {
    expect(tabIdArg({ tabId: "tab-1" })).toBe("tab-1");
    expect(tabIdArg({ tabId: "" })).toBe("");
    expect(tabIdArg({ tabId: 7 })).toBeNull();
    expect(tabIdArg({})).toBeNull();
  });

  it("clamps maxLines to 1..20000 with a 2000 default", () => {
    expect(DEFAULT_MAX_LINES).toBe(2000);
    expect(parseMaxLines(undefined)).toBe(2000);
    expect(parseMaxLines("50")).toBe(2000);
    expect(parseMaxLines(Number.NaN)).toBe(2000);
    expect(parseMaxLines(Infinity)).toBe(2000);
    expect(parseMaxLines(0)).toBe(1);
    expect(parseMaxLines(-10)).toBe(1);
    expect(parseMaxLines(2.9)).toBe(2);
    expect(parseMaxLines(50_000)).toBe(20_000);
    expect(parseTerminalTextArgs({ tabId: "t1", maxLines: 0 })).toEqual({
      tabId: "t1",
      maxLines: 1,
    });
  });

  it("parses new_tab arguments without inventing a shell", () => {
    expect(parseNewTabArgs({})).toEqual({
      shellId: null,
      wslDistro: null,
      explicit: false,
    });
    expect(parseNewTabArgs({ shellId: "cmd", wslDistro: "" })).toEqual({
      shellId: "cmd",
      wslDistro: null,
      explicit: true,
    });
    expect(parseNewTabArgs({ wslDistro: "Ubuntu" })).toEqual({
      shellId: null,
      wslDistro: "Ubuntu",
      explicit: false,
    });
  });

  it("parses select_tab arguments and rejects invalid ones", () => {
    expect(parseSelectTabArgs({ tabId: "t1" })).toEqual({ tabId: "t1" });
    expect(parseSelectTabArgs({ tabId: "t1", index: 2 })).toEqual({ tabId: "t1" });
    expect(parseSelectTabArgs({ index: 1.9 })).toEqual({ index: 1 });
    expect(() => parseSelectTabArgs({ index: -1 })).toThrow("Tab not found.");
    expect(() => parseSelectTabArgs({ index: Number.NaN })).toThrow("Provide tabId or index.");
    expect(() => parseSelectTabArgs({})).toThrow("Provide tabId or index.");
  });

  it("validates send_text arguments", () => {
    expect(parseSendTextArgs({ text: "echo hi", appendNewline: true })).toEqual({
      tabId: null,
      text: "echo hi",
      appendNewline: true,
    });
    expect(parseSendTextArgs({ tabId: "t1", text: "x", appendNewline: "yes" })).toEqual({
      tabId: "t1",
      text: "x",
      appendNewline: false,
    });
    expect(() => parseSendTextArgs({})).toThrow("text must be a non-empty string.");
    expect(() => parseSendTextArgs({ text: "" })).toThrow("text must be a non-empty string.");
    expect(() => parseSendTextArgs({ text: 42 })).toThrow("text must be a non-empty string.");
  });

  it("parses shortcut keys and modifiers", () => {
    expect(parseShortcutKeys({ keys: ["ctrl", "shift", "t"] })).toEqual({
      key: "T",
      code: "KeyT",
      ctrlKey: true,
      shiftKey: true,
      altKey: false,
      metaKey: false,
    });
    expect(parseShortcutKeys({ keys: ["control", "tab"] })).toMatchObject({
      key: "Tab",
      code: "Tab",
      ctrlKey: true,
    });
    expect(parseShortcutKeys({ keys: ["shift", "tab"] })).toMatchObject({
      key: "Tab",
      shiftKey: true,
    });
    expect(parseShortcutKeys({ keys: ["win", "space"] })).toMatchObject({
      key: " ",
      code: "Space",
      metaKey: true,
    });
    expect(parseShortcutKeys({ keys: ["alt", "esc"] })).toMatchObject({
      key: "Escape",
      code: "Escape",
      altKey: true,
    });
    expect(parseShortcutKeys({ keys: ["ctrl", "return"] })).toMatchObject({
      key: "Enter",
      code: "Enter",
    });
    expect(parseShortcutKeys({ keys: ["ctrl", "7"] })).toMatchObject({
      key: "7",
      code: "Digit7",
    });
    expect(parseShortcutKeys({ keys: ["ctrl", "F5"] })).toMatchObject({
      key: "F5",
      code: "F5",
    });
    expect(() => parseShortcutKeys({ keys: [] })).toThrow("non-empty array");
    expect(() => parseShortcutKeys({ keys: "ctrl+t" })).toThrow("non-empty array");
    expect(() => parseShortcutKeys({ keys: ["ctrl", "shift"] })).toThrow("non-modifier key");
    expect(() => parseShortcutKeys({ keys: ["ctrl", "a", "b"] })).toThrow(
      "Only one non-modifier key",
    );
  });

  it("parses search and menu arguments", () => {
    expect(parseSearchArgs({ operation: "query", query: "BETA" })).toEqual({
      operation: "query",
      query: "BETA",
    });
    expect(parseSearchArgs({ operation: 3 })).toEqual({ operation: "", query: null });
    expect(parseMenuArgs({ operation: "pick", shellId: "cmd", wslDistro: "", action: "elevate" })).toEqual({
      operation: "pick",
      shellId: "cmd",
      wslDistro: "",
      action: "elevate",
    });
    expect(parseMenuArgs({})).toEqual({
      operation: "",
      shellId: null,
      wslDistro: null,
      action: "new-tab",
    });
  });
});
