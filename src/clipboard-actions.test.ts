// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { ClipboardActions, type ClipboardApi, type ClipboardTab } from "./clipboard-actions";

function makeTab(overrides: Partial<ClipboardTab> = {}) {
  const view = {
    hasSelection: vi.fn(() => true),
    getSelection: vi.fn(() => "selected text"),
    paste: vi.fn(),
    focus: vi.fn(),
  };
  const tab: ClipboardTab = {
    id: "t1",
    state: "running",
    view,
    ...overrides,
  };
  return { tab, view };
}

function setup() {
  let active: ClipboardTab | undefined = makeTab().tab;
  const tabs = { activeTab: vi.fn(() => active) };
  const invoke: ClipboardApi = {
    clipboardWriteText: vi.fn(async () => undefined),
    clipboardReadText: vi.fn(async () => "clip text"),
  };
  const notify = vi.fn();
  const actions = new ClipboardActions(tabs, invoke, notify);
  return {
    tabs,
    invoke,
    notify,
    actions,
    setActive(tab: ClipboardTab | undefined) {
      active = tab;
    },
  };
}

describe("ClipboardActions", () => {
  it("copies the active selection and skips empty selections", async () => {
    const h = setup();
    await h.actions.copySelection();
    expect(h.invoke.clipboardWriteText).toHaveBeenCalledWith("selected text");

    const { tab, view } = makeTab();
    view.getSelection.mockReturnValue("");
    h.setActive(tab);
    await h.actions.copySelection();
    expect(h.invoke.clipboardWriteText).toHaveBeenCalledTimes(1);
  });

  it("reports clipboard write errors", async () => {
    const h = setup();
    vi.mocked(h.invoke.clipboardWriteText).mockRejectedValueOnce(new Error("clipboard locked"));
    await h.actions.copySelection();
    expect(h.notify).toHaveBeenCalledWith("clipboard locked");
  });

  it("pastes into the same running active tab and focuses it", async () => {
    const h = setup();
    const { tab, view } = makeTab();
    h.setActive(tab);
    await h.actions.pasteClipboard();

    expect(h.invoke.clipboardReadText).toHaveBeenCalled();
    expect(view.paste).toHaveBeenCalledWith("clip text");
    expect(view.focus).toHaveBeenCalled();
  });

  it("does not paste into an exited tab or for empty clipboard text", async () => {
    const h = setup();
    const exited = makeTab({ state: "exited" });
    h.setActive(exited.tab);
    await h.actions.pasteClipboard();
    expect(h.invoke.clipboardReadText).not.toHaveBeenCalled();

    const running = makeTab();
    h.setActive(running.tab);
    vi.mocked(h.invoke.clipboardReadText).mockResolvedValueOnce("");
    await h.actions.pasteClipboard();
    expect(running.view.paste).not.toHaveBeenCalled();
  });

  it("drops a paste when the active tab changed during the clipboard read", async () => {
    const h = setup();
    const original = makeTab();
    const other = makeTab({ id: "t2" });
    h.setActive(original.tab);
    vi.mocked(h.invoke.clipboardReadText).mockImplementationOnce(async () => {
      h.setActive(other.tab);
      return "late text";
    });

    await h.actions.pasteClipboard();

    expect(original.view.paste).not.toHaveBeenCalled();
    expect(other.view.paste).not.toHaveBeenCalled();
  });

  it("reports clipboard read errors", async () => {
    const h = setup();
    vi.mocked(h.invoke.clipboardReadText).mockRejectedValueOnce(new Error("clipboard busy"));
    await h.actions.pasteClipboard();
    expect(h.notify).toHaveBeenCalledWith("clipboard busy");
  });
});
