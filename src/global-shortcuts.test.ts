import { afterEach, describe, expect, it, vi } from "vitest";
import { GlobalShortcuts, type GlobalShortcutTargets } from "./global-shortcuts";

const active: GlobalShortcuts[] = [];

function setup(hasSelection = false) {
  const view = { hasSelection: vi.fn(() => hasSelection) };
  const targets: GlobalShortcutTargets = {
    activeTab: vi.fn(() => ({ id: "t1", view })),
    openDefaultTab: vi.fn(),
    closeTab: vi.fn(),
    cycleTab: vi.fn(),
    selectTabByIndex: vi.fn(),
    toggleSearch: vi.fn(),
    copySelection: vi.fn(),
    pasteClipboard: vi.fn(),
  };
  const shortcuts = new GlobalShortcuts(targets);
  shortcuts.bind();
  active.push(shortcuts);
  return { targets, view, shortcuts };
}

function press(target: EventTarget, key: string, ctrl = false, shift = false): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key,
    ctrlKey: ctrl,
    shiftKey: shift,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
}

afterEach(() => {
  while (active.length > 0) {
    active.pop()!.destroy();
  }
  document.body.replaceChildren();
});

describe("GlobalShortcuts", () => {
  it("routes tab and search shortcuts and consumes the key event", () => {
    const h = setup();

    expect(press(window, "T", true, true).defaultPrevented).toBe(true);
    expect(h.targets.openDefaultTab).toHaveBeenCalledTimes(1);

    press(window, "W", true, true);
    expect(h.targets.closeTab).toHaveBeenCalledWith("t1");

    press(window, "Tab", true, false);
    expect(h.targets.cycleTab).toHaveBeenLastCalledWith(1);
    press(window, "Tab", true, true);
    expect(h.targets.cycleTab).toHaveBeenLastCalledWith(-1);

    press(window, "3", true, false);
    expect(h.targets.selectTabByIndex).toHaveBeenCalledWith(2);

    press(window, "F", true, true);
    expect(h.targets.toggleSearch).toHaveBeenCalledTimes(1);
  });

  it("handles copy and paste based on selection and modifiers", () => {
    const h = setup(false);
    expect(press(window, "C", true, false).defaultPrevented).toBe(false);
    expect(h.targets.copySelection).not.toHaveBeenCalled();
    expect(press(window, "V", true, false).defaultPrevented).toBe(true);
    expect(h.targets.pasteClipboard).toHaveBeenCalledTimes(1);
    expect(press(window, "C", true, true).defaultPrevented).toBe(true);
    expect(h.targets.copySelection).toHaveBeenCalledTimes(1);
  });

  it("copies plain Ctrl+C when the active terminal has a selection", () => {
    const h = setup(true);
    expect(press(window, "c", true, false).defaultPrevented).toBe(true);
    expect(h.targets.copySelection).toHaveBeenCalledTimes(1);
  });

  it("leaves copy and paste to editable fields but keeps tab shortcuts", () => {
    document.body.innerHTML = `<input id="field" />`;
    const field = document.querySelector<HTMLInputElement>("#field")!;
    const h = setup(true);

    const paste = new KeyboardEvent("keydown", {
      key: "v",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    field.dispatchEvent(paste);
    expect(paste.defaultPrevented).toBe(false);
    expect(h.targets.pasteClipboard).not.toHaveBeenCalled();

    const newTab = new KeyboardEvent("keydown", {
      key: "T",
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    field.dispatchEvent(newTab);
    expect(newTab.defaultPrevented).toBe(true);
    expect(h.targets.openDefaultTab).toHaveBeenCalledTimes(1);
  });

  it("ignores already handled events and stops handling after destroy", () => {
    const h = setup();
    const handled = new KeyboardEvent("keydown", {
      key: "T",
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    handled.preventDefault();
    window.dispatchEvent(handled);
    expect(h.targets.openDefaultTab).not.toHaveBeenCalled();

    h.shortcuts.destroy();
    const afterDestroy = press(window, "T", true, true);
    expect(afterDestroy.defaultPrevented).toBe(false);
    expect(h.targets.openDefaultTab).not.toHaveBeenCalled();
  });
});
