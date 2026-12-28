import type { ISearchResultChangeEvent } from "@xterm/addon-search";

export interface SearchTarget {
  searchNext(query: string): boolean;
  searchPrevious(query: string): boolean;
  clearSearch(): void;
  focus(): void;
}

export interface SearchElements {
  bar: HTMLElement;
  input: HTMLInputElement;
  count: HTMLElement;
  prev: HTMLButtonElement;
  next: HTMLButtonElement;
  close: HTMLButtonElement;
}

export interface SearchHost {
  activeTarget(): SearchTarget | null;
  activeTabId(): string | null;
  /** Called before the search bar opens (for example, to close the shell menu). */
  beforeOpen(): void;
}

export interface SearchState {
  open: boolean;
  query: string;
  count: string;
  noResults: boolean;
  activeTabId: string | null;
}

/** Owns the find bar and xterm SearchAddon calls for the active tab. */
export class SearchController {
  private openState = false;

  constructor(
    private readonly el: SearchElements,
    private readonly host: SearchHost,
  ) {}

  bind(): void {
    this.el.input.addEventListener("input", this.onInput);
    this.el.input.addEventListener("keydown", this.onInputKeyDown);
    this.el.prev.addEventListener("mousedown", this.keepSearchFocus);
    this.el.next.addEventListener("mousedown", this.keepSearchFocus);
    this.el.prev.addEventListener("click", this.onPrevClick);
    this.el.next.addEventListener("click", this.onNextClick);
    this.el.close.addEventListener("click", this.onCloseClick);
  }

  destroy(): void {
    this.el.input.removeEventListener("input", this.onInput);
    this.el.input.removeEventListener("keydown", this.onInputKeyDown);
    this.el.prev.removeEventListener("mousedown", this.keepSearchFocus);
    this.el.next.removeEventListener("mousedown", this.keepSearchFocus);
    this.el.prev.removeEventListener("click", this.onPrevClick);
    this.el.next.removeEventListener("click", this.onNextClick);
    this.el.close.removeEventListener("click", this.onCloseClick);
  }

  isOpen(): boolean {
    return this.openState;
  }

  query(): string {
    return this.el.input.value;
  }

  count(): string {
    return this.el.count.textContent ?? "";
  }

  noResults(): boolean {
    return this.el.count.classList.contains("is-no-results");
  }

  state(): SearchState {
    return {
      open: this.openState,
      query: this.query(),
      count: this.count(),
      noResults: this.noResults(),
      activeTabId: this.host.activeTabId(),
    };
  }

  toggle(): void {
    if (this.openState) {
      this.close(true);
    } else {
      this.open();
    }
  }

  open(): void {
    if (!this.host.activeTarget()) {
      return;
    }
    this.host.beforeOpen();
    this.openState = true;
    this.el.bar.hidden = false;
    this.el.input.focus({ preventScroll: true });
    this.el.input.select();
    if (this.el.input.value.length > 0) {
      this.run();
    } else {
      this.setCount(null);
    }
  }

  close(refocusTerminal: boolean): void {
    if (!this.openState) {
      return;
    }
    this.openState = false;
    this.el.bar.hidden = true;
    this.host.activeTarget()?.clearSearch();
    this.setCount(null);
    if (refocusTerminal) {
      this.host.activeTarget()?.focus();
    }
  }

  /** Set the query (opening the bar if needed) and jump to the next match. */
  setQuery(value: string): void {
    if (!this.openState) {
      this.open();
    }
    if (!this.openState) {
      return;
    }
    this.el.input.value = value;
    this.run();
  }

  run(): void {
    const query = this.el.input.value;
    const target = this.host.activeTarget();
    if (!target) {
      return;
    }
    if (query.length === 0) {
      target.clearSearch();
      this.setCount(null);
      return;
    }
    target.searchNext(query);
  }

  step(backwards: boolean): void {
    const query = this.el.input.value;
    const target = this.host.activeTarget();
    if (!target || query.length === 0) {
      return;
    }
    if (backwards) {
      target.searchPrevious(query);
    } else {
      target.searchNext(query);
    }
  }

  onResults(tabId: string, event: ISearchResultChangeEvent): void {
    if (
      !this.openState ||
      tabId !== this.host.activeTabId() ||
      this.el.input.value.length === 0
    ) {
      return;
    }
    if (event.resultCount <= 0) {
      this.el.count.textContent = "0/0";
      this.el.count.classList.add("is-no-results");
      this.el.count.title = "No matches";
      return;
    }
    const position = event.resultIndex >= 0 ? String(event.resultIndex + 1) : "?";
    this.el.count.textContent = `${position}/${event.resultCount}`;
    this.el.count.classList.remove("is-no-results");
    this.el.count.title = `${event.resultCount} matches`;
  }

  private setCount(text: string | null): void {
    this.el.count.textContent = text ?? "";
    this.el.count.classList.remove("is-no-results");
    this.el.count.removeAttribute("title");
  }

  private readonly onInput = (): void => {
    this.run();
  };

  private readonly onInputKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      this.step(event.shiftKey);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.close(true);
    }
  };

  private readonly keepSearchFocus = (event: MouseEvent): void => {
    event.preventDefault();
    this.el.input.focus({ preventScroll: true });
  };

  private readonly onPrevClick = (): void => {
    this.step(true);
    this.el.input.focus({ preventScroll: true });
  };

  private readonly onNextClick = (): void => {
    this.step(false);
    this.el.input.focus({ preventScroll: true });
  };

  private readonly onCloseClick = (): void => {
    this.close(true);
  };
}
