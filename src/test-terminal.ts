export interface MockTerminalCallbacks {
  onData: (data: string) => void;
  onResize: (cols: number, rows: number) => void;
  onSearchResults: (event: unknown) => void;
  onOpenLink: (uri: string) => void;
}

export interface MockTerminalCalls {
  fit: number;
  focus: number;
  dispose: number;
  writes: Uint8Array[];
  notices: string[];
  pasted: string[];
}

/** Shared stand-in for TerminalView in jsdom tests of the tab manager and app shell. */
export class MockTerminalView {
  static failNext = false;
  cols = 80;
  rows = 24;
  selection = "";
  callbacks: MockTerminalCallbacks;
  calls: MockTerminalCalls = {
    fit: 0,
    focus: 0,
    dispose: 0,
    writes: [],
    notices: [],
    pasted: [],
  };
  term = {
    buffer: {
      active: {
        length: 2,
        cursorX: 3,
        cursorY: 1,
        viewportY: 0,
        baseY: 0,
        getLine: (
          index: number,
        ): { translateToString: (trimRight?: boolean) => string } | undefined =>
          index === 0
            ? { translateToString: () => "hello" }
            : index === 1
              ? { translateToString: () => "world" }
              : undefined,
      },
    },
  };

  constructor(_host: HTMLElement, callbacks: MockTerminalCallbacks) {
    if (MockTerminalView.failNext) {
      MockTerminalView.failNext = false;
      throw new Error("xterm failed");
    }
    this.callbacks = callbacks;
    mockTerminalState.views.push(this);
  }

  fit(): void {
    this.calls.fit += 1;
  }

  focus(): void {
    this.calls.focus += 1;
  }

  dispose(): void {
    this.calls.dispose += 1;
  }

  writeBytes(bytes: Uint8Array): void {
    this.calls.writes.push(bytes);
  }

  writeNotice(text: string): void {
    this.calls.notices.push(text);
  }

  hasSelection(): boolean {
    return this.selection.length > 0;
  }

  getSelection(): string {
    return this.selection;
  }

  paste(text: string): void {
    this.calls.pasted.push(text);
  }
}

export const mockTerminalState: { views: MockTerminalView[] } = { views: [] };
