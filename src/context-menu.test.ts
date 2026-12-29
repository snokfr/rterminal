import { afterEach, describe, expect, it, vi } from "vitest";
import { ContextMenuActions, type ContextMenuTargets } from "./context-menu";

const activeMenus: ContextMenuActions[] = [];

function setup() {
  document.body.innerHTML = `
    <input class="search-input" id="search" />
    <div class="terminal-pane" data-tab-id="t1"><div class="xterm" id="x1"></div></div>
    <div class="terminal-pane" data-tab-id="t2"><div class="xterm" id="x2"></div></div>
  `;
  let activeId: string | null = "t1";
  const selections = new Map<string, boolean>([
    ["t1", true],
    ["t2", false],
  ]);
  const states = new Map<string, string>([
    ["t1", "running"],
    ["t2", "running"],
  ]);
  const targets: ContextMenuTargets = {
    getTab: vi.fn((id: string) => ({
      id,
      state: states.get(id) ?? "running",
      view: { hasSelection: () => selections.get(id) ?? false },
    })),
    activeTabId: () => activeId,
    copySelection: vi.fn(),
    pasteClipboard: vi.fn(),
  };
  const menu = new ContextMenuActions(targets);
  menu.bind();
  activeMenus.push(menu);
  return {
    targets,
    menu,
    setActive(id: string | null) {
      activeId = id;
    },
    setSelection(id: string, value: boolean) {
      selections.set(id, value);
    },
    setState(id: string, state: string) {
      states.set(id, state);
    },
  };
}

function rightClick(selector: string): MouseEvent {
  const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
  document.querySelector(selector)!.dispatchEvent(event);
  return event;
}

afterEach(() => {
  while (activeMenus.length > 0) {
    activeMenus.pop()!.destroy();
  }
  document.body.replaceChildren();
});

describe("ContextMenuActions", () => {
  it("leaves the search input context menu untouched", () => {
    const h = setup();
    const event = rightClick("#search");
    expect(event.defaultPrevented).toBe(false);
    expect(h.targets.getTab).not.toHaveBeenCalled();
    expect(h.targets.copySelection).not.toHaveBeenCalled();
    expect(h.targets.pasteClipboard).not.toHaveBeenCalled();
  });

  it("blocks the browser menu outside terminals without copying or pasting", () => {
    const h = setup();
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    document.body.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(h.targets.copySelection).not.toHaveBeenCalled();
    expect(h.targets.pasteClipboard).not.toHaveBeenCalled();
  });

  it("copies the selection in the active terminal", () => {
    const h = setup();
    const event = rightClick("#x1");
    expect(event.defaultPrevented).toBe(true);
    expect(h.targets.getTab).toHaveBeenCalledWith("t1");
    expect(h.targets.copySelection).toHaveBeenCalledTimes(1);
    expect(h.targets.pasteClipboard).not.toHaveBeenCalled();
  });

  it("pastes when the active terminal has no selection", () => {
    const h = setup();
    h.setSelection("t1", false);
    rightClick("#x1");
    expect(h.targets.pasteClipboard).toHaveBeenCalledTimes(1);
    expect(h.targets.copySelection).not.toHaveBeenCalled();
  });

  it("does nothing for exited or inactive terminals", () => {
    const h = setup();
    rightClick("#x2");
    expect(h.targets.copySelection).not.toHaveBeenCalled();
    expect(h.targets.pasteClipboard).not.toHaveBeenCalled();

    h.setState("t1", "exited");
    h.setSelection("t1", false);
    rightClick("#x1");
    expect(h.targets.pasteClipboard).not.toHaveBeenCalled();
  });

  it("stops handling events after destroy", () => {
    const h = setup();
    h.menu.destroy();
    const event = rightClick("#x1");
    expect(event.defaultPrevented).toBe(false);
    expect(h.targets.copySelection).not.toHaveBeenCalled();
  });
});
