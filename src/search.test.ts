import type { ISearchResultChangeEvent } from "@xterm/addon-search";
import { describe, expect, it, vi } from "vitest";
import { SearchController, type SearchElements, type SearchTarget } from "./search";

function setup() {
  document.body.innerHTML = `
    <div id="bar" hidden>
      <input id="input" />
      <span id="count"></span>
      <button id="prev"></button>
      <button id="next"></button>
      <button id="close"></button>
    </div>
  `;
  const el: SearchElements = {
    bar: document.querySelector<HTMLElement>("#bar")!,
    input: document.querySelector<HTMLInputElement>("#input")!,
    count: document.querySelector<HTMLElement>("#count")!,
    prev: document.querySelector<HTMLButtonElement>("#prev")!,
    next: document.querySelector<HTMLButtonElement>("#next")!,
    close: document.querySelector<HTMLButtonElement>("#close")!,
  };
  const target: SearchTarget = {
    searchNext: vi.fn(() => true),
    searchPrevious: vi.fn(() => true),
    clearSearch: vi.fn(),
    focus: vi.fn(),
  };
  const host = {
    activeTarget: () => target,
    activeTabId: () => "t1",
    beforeOpen: vi.fn(),
  };
  const controller = new SearchController(el, host);
  controller.bind();
  return { el, target, host, controller };
}

function results(resultIndex: number, resultCount: number): ISearchResultChangeEvent {
  return { resultIndex, resultCount } as ISearchResultChangeEvent;
}

describe("SearchController", () => {
  it("opens, focuses, and closes the bar", () => {
    const h = setup();
    h.controller.open();
    expect(h.controller.isOpen()).toBe(true);
    expect(h.el.bar.hidden).toBe(false);
    expect(h.host.beforeOpen).toHaveBeenCalled();
    expect(document.activeElement).toBe(h.el.input);
    h.controller.close(true);
    expect(h.controller.isOpen()).toBe(false);
    expect(h.el.bar.hidden).toBe(true);
    expect(h.target.clearSearch).toHaveBeenCalled();
    expect(h.target.focus).toHaveBeenCalled();
    h.controller.close(false);
    expect(h.target.focus).toHaveBeenCalledTimes(1);
  });

  it("runs queries, steps matches, and clears on empty input", () => {
    const h = setup();
    h.controller.setQuery("BETA");
    expect(h.target.searchNext).toHaveBeenCalledWith("BETA");
    expect(h.controller.state()).toEqual({
      open: true,
      query: "BETA",
      count: "",
      noResults: false,
      activeTabId: "t1",
    });
    h.controller.step(true);
    expect(h.target.searchPrevious).toHaveBeenCalledWith("BETA");
    h.controller.step(false);
    expect(h.target.searchNext).toHaveBeenCalledTimes(2);
    h.el.input.value = "";
    h.controller.run();
    expect(h.target.clearSearch).toHaveBeenCalled();
  });

  it("updates the match counter only for the active tab", () => {
    const h = setup();
    h.controller.setQuery("BETA");
    h.controller.onResults("t1", results(0, 2));
    expect(h.el.count.textContent).toBe("1/2");
    expect(h.controller.noResults()).toBe(false);
    h.controller.onResults("t2", results(1, 5));
    expect(h.el.count.textContent).toBe("1/2");
    h.controller.onResults("t1", results(-1, 0));
    expect(h.el.count.textContent).toBe("0/0");
    expect(h.controller.noResults()).toBe(true);
    h.el.input.value = "";
    h.controller.onResults("t1", results(0, 1));
    expect(h.el.count.textContent).toBe("0/0");
  });

  it("handles input, Enter, Shift+Enter, Escape, and buttons", () => {
    const h = setup();
    h.controller.open();
    h.el.input.value = "alpha";
    h.el.input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(h.target.searchNext).toHaveBeenCalledWith("alpha");

    h.el.input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    expect(h.target.searchNext).toHaveBeenCalledTimes(2);

    h.el.input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(h.target.searchPrevious).toHaveBeenCalledWith("alpha");

    h.el.prev.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(h.target.searchPrevious).toHaveBeenCalledTimes(2);
    h.el.next.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(h.target.searchNext).toHaveBeenCalledTimes(3);

    h.el.input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    expect(h.controller.isOpen()).toBe(false);
    expect(h.el.bar.hidden).toBe(true);

    h.controller.open();
    h.el.close.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(h.controller.isOpen()).toBe(false);
  });

  it("stops listening after destroy", () => {
    const h = setup();
    h.controller.setQuery("alpha");
    h.controller.destroy();
    h.el.input.value = "beta";
    h.el.input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(h.target.searchNext).toHaveBeenCalledTimes(1);
  });
});
