// @vitest-environment node
import { describe, expect, it } from "vitest";
import { resolveShortcut, type ShortcutInput } from "./shortcuts";

function input(overrides: Partial<ShortcutInput>): ShortcutInput {
  return {
    key: "",
    ctrlKey: true,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    editable: false,
    hasSelection: false,
    ...overrides,
  };
}

describe("resolveShortcut", () => {
  it("routes tab and search shortcuts", () => {
    expect(resolveShortcut(input({ key: "t", shiftKey: true }))).toEqual({
      action: "new-tab",
    });
    expect(resolveShortcut(input({ key: "w", shiftKey: true }))).toEqual({
      action: "close-tab",
    });
    expect(resolveShortcut(input({ key: "Tab" }))).toEqual({ action: "next-tab" });
    expect(resolveShortcut(input({ key: "Tab", shiftKey: true }))).toEqual({
      action: "previous-tab",
    });
    expect(resolveShortcut(input({ key: "f", shiftKey: true }))).toEqual({
      action: "toggle-search",
    });
  });

  it("maps Ctrl+1..9 to zero-based tab indexes", () => {
    expect(resolveShortcut(input({ key: "1" }))).toEqual({
      action: "select-tab",
      tabIndex: 0,
    });
    expect(resolveShortcut(input({ key: "9" }))).toEqual({
      action: "select-tab",
      tabIndex: 8,
    });
    expect(resolveShortcut(input({ key: "0" }))).toBeNull();
    expect(resolveShortcut(input({ key: "1", shiftKey: true }))).toBeNull();
  });

  it("ignores events without plain Ctrl or with Alt/Meta", () => {
    expect(resolveShortcut(input({ key: "t", ctrlKey: false, shiftKey: true }))).toBeNull();
    expect(resolveShortcut(input({ key: "t", shiftKey: true, altKey: true }))).toBeNull();
    expect(resolveShortcut(input({ key: "t", shiftKey: true, metaKey: true }))).toBeNull();
    expect(resolveShortcut(input({ key: "x", shiftKey: true }))).toBeNull();
  });

  it("copies with Ctrl+C only when text is selected", () => {
    expect(resolveShortcut(input({ key: "c" }))).toBeNull();
    expect(resolveShortcut(input({ key: "c", hasSelection: true }))).toEqual({
      action: "copy",
    });
    expect(resolveShortcut(input({ key: "c", shiftKey: true }))).toEqual({
      action: "copy",
    });
  });

  it("pastes with Ctrl+V and Ctrl+Shift+V", () => {
    expect(resolveShortcut(input({ key: "v" }))).toEqual({ action: "paste" });
    expect(resolveShortcut(input({ key: "v", shiftKey: true }))).toEqual({
      action: "paste",
    });
  });

  it("leaves editing shortcuts to focused text fields", () => {
    expect(
      resolveShortcut(input({ key: "c", shiftKey: true, editable: true })),
    ).toBeNull();
    expect(
      resolveShortcut(input({ key: "c", hasSelection: true, editable: true })),
    ).toBeNull();
    expect(resolveShortcut(input({ key: "v", editable: true }))).toBeNull();
  });

  it("keeps tab and search shortcuts alive in the search box", () => {
    expect(
      resolveShortcut(input({ key: "t", shiftKey: true, editable: true })),
    ).toEqual({ action: "new-tab" });
    expect(
      resolveShortcut(input({ key: "f", shiftKey: true, editable: true })),
    ).toEqual({ action: "toggle-search" });
    expect(resolveShortcut(input({ key: "Tab", editable: true }))).toEqual({
      action: "next-tab",
    });
    expect(resolveShortcut(input({ key: "2", editable: true }))).toEqual({
      action: "select-tab",
      tabIndex: 1,
    });
  });
});
