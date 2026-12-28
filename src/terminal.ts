import "@xterm/xterm/css/xterm.css";
import { Terminal, type IDisposable, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import {
  SearchAddon,
  type ISearchOptions,
  type ISearchResultChangeEvent,
} from "@xterm/addon-search";
import { WebglAddon } from "@xterm/addon-webgl";
import { WebLinksAddon } from "@xterm/addon-web-links";

export const TERMINAL_FONT_FAMILY =
  '"JetBrains Mono", "Cascadia Mono", "Cascadia Code", Consolas, "Courier New", monospace';

const TERMINAL_THEME: ITheme = {
  background: "#0b0f16",
  foreground: "#d9e3ee",
  cursor: "#3ddcf7",
  cursorAccent: "#061018",
  selectionBackground: "#25576b",
  selectionInactiveBackground: "#1d3b49",
  scrollbarSliderBackground: "rgba(126, 148, 172, 0.16)",
  scrollbarSliderHoverBackground: "rgba(126, 148, 172, 0.3)",
  scrollbarSliderActiveBackground: "rgba(126, 148, 172, 0.42)",
  black: "#1a2330",
  red: "#ff6b7a",
  green: "#5fe3a1",
  yellow: "#f3c969",
  blue: "#67a9ff",
  magenta: "#c792ea",
  cyan: "#3ddcf7",
  white: "#c7d2de",
  brightBlack: "#5d6d80",
  brightRed: "#ff8d99",
  brightGreen: "#82f0b9",
  brightYellow: "#ffdf90",
  brightBlue: "#8bc2ff",
  brightMagenta: "#ddb4f7",
  brightCyan: "#82ebff",
  brightWhite: "#f4f8fc",
};

/**
 * Shared options. `incremental: true` expands the current match while typing and does
 * not affect findPrevious. Decorations make the addon emit result counts.
 */
export const TERMINAL_SEARCH_OPTIONS: ISearchOptions = {
  regex: false,
  wholeWord: false,
  caseSensitive: false,
  incremental: true,
  decorations: {
    matchBackground: "#173c4c",
    matchBorder: "#266378",
    matchOverviewRuler: "#2d7f97",
    activeMatchBackground: "#2c8ca3",
    activeMatchBorder: "#8cecff",
    activeMatchColorOverviewRuler: "#8cecff",
  },
};

export interface TerminalCallbacks {
  onData: (data: string) => void;
  onResize: (cols: number, rows: number) => void;
  onSearchResults: (event: ISearchResultChangeEvent) => void;
  onOpenLink: (uri: string) => void;
}

/**
 * One xterm.js terminal bound to one DOM host. Lifecycle: construct, fit, then dispose.
 */
export class TerminalView {
  readonly term: Terminal;

  private readonly fitAddon = new FitAddon();
  private readonly searchAddon = new SearchAddon({ highlightLimit: 1000 });
  private readonly linksAddon: WebLinksAddon;
  private readonly callbacks: TerminalCallbacks;
  private readonly disposables: IDisposable[] = [];
  private webglAddon: WebglAddon | null = null;
  private disposed = false;

  constructor(host: HTMLElement, callbacks: TerminalCallbacks) {
    this.callbacks = callbacks;

    this.term = new Terminal({
      // SearchAddon decorations (highlight + match counts) use the proposed decoration API.
      allowProposedApi: true,
      allowTransparency: false,
      altClickMovesCursor: true,
      cursorBlink: true,
      cursorStyle: "bar",
      cursorWidth: 2,
      cursorInactiveStyle: "outline",
      drawBoldTextInBrightColors: true,
      fontFamily: TERMINAL_FONT_FAMILY,
      fontSize: 14,
      fontWeight: 450,
      fontWeightBold: 700,
      letterSpacing: 0,
      lineHeight: 1.2,
      minimumContrastRatio: 1,
      rightClickSelectsWord: false,
      scrollback: 10000,
      scrollSensitivity: 1.15,
      fastScrollSensitivity: 5,
      smoothScrollDuration: 0,
      theme: TERMINAL_THEME,
      linkHandler: {
        allowNonHttpProtocols: false,
        activate: (_event, uri) => {
          this.callbacks.onOpenLink(uri);
        },
      },
    });

    this.linksAddon = new WebLinksAddon((_event, uri) => {
      this.callbacks.onOpenLink(uri);
    });

    this.term.loadAddon(this.fitAddon);
    this.term.loadAddon(this.searchAddon);
    this.term.loadAddon(this.linksAddon);
    this.term.open(host);
    this.attachWebgl();

    this.disposables.push(
      this.term.onData((data) => {
        this.callbacks.onData(data);
      }),
    );
    this.disposables.push(
      this.term.onResize(({ cols, rows }) => {
        this.callbacks.onResize(cols, rows);
      }),
    );
    this.disposables.push(
      this.searchAddon.onDidChangeResults((event) => {
        this.callbacks.onSearchResults(event);
      }),
    );
  }

  private attachWebgl(): void {
    try {
      const addon = new WebglAddon();
      addon.onContextLoss(() => {
        if (this.webglAddon === addon) {
          this.webglAddon = null;
        }
        // Disposing switches xterm.js back to the DOM renderer without losing the session.
        try {
          addon.dispose();
        } catch {
          // The addon may already be disposed by the terminal.
        }
        // Ask the fallback renderer to repaint; a context loss can leave it blank.
        if (!this.disposed) {
          this.term.refresh(0, this.term.rows - 1);
        }
      });
      this.term.loadAddon(addon);
      this.webglAddon = addon;
    } catch (error) {
      // DOM renderer stays active as the fallback.
      console.warn("WebGL renderer is unavailable; using the DOM renderer.", error);
      this.webglAddon = null;
    }
  }

  get cols(): number {
    return this.term.cols;
  }

  get rows(): number {
    return this.term.rows;
  }

  /** Fit xterm to its host. Hidden or zero-sized hosts are left untouched. */
  fit(): boolean {
    if (this.disposed || !this.term.element) {
      return false;
    }
    const host = this.term.element.parentElement;
    if (!host || host.clientWidth < 4 || host.clientHeight < 4) {
      return false;
    }
    try {
      const dims = this.fitAddon.proposeDimensions();
      if (!dims || !Number.isFinite(dims.cols) || !Number.isFinite(dims.rows)) {
        return false;
      }
      if (dims.cols < 1 || dims.rows < 1) {
        return false;
      }
      this.fitAddon.fit();
      return true;
    } catch (error) {
      console.warn("Terminal fit failed.", error);
      return false;
    }
  }

  focus(): void {
    if (!this.disposed) {
      this.term.focus();
    }
  }

  hasSelection(): boolean {
    return !this.disposed && this.term.hasSelection();
  }

  getSelection(): string {
    return this.disposed ? "" : this.term.getSelection();
  }

  paste(text: string): void {
    if (!this.disposed && text.length > 0) {
      this.term.paste(text);
    }
  }

  writeBytes(bytes: Uint8Array): void {
    if (!this.disposed) {
      this.term.write(bytes);
    }
  }

  writeNotice(text: string): void {
    if (!this.disposed) {
      this.term.write(text);
    }
  }

  searchNext(query: string): boolean {
    return !this.disposed && query.length > 0 && this.searchAddon.findNext(query, TERMINAL_SEARCH_OPTIONS);
  }

  searchPrevious(query: string): boolean {
    return (
      !this.disposed && query.length > 0 && this.searchAddon.findPrevious(query, TERMINAL_SEARCH_OPTIONS)
    );
  }

  clearSearch(): void {
    if (this.disposed) {
      return;
    }
    this.searchAddon.clearDecorations();
    this.term.clearSelection();
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    for (const disposable of this.disposables.splice(0)) {
      try {
        disposable.dispose();
      } catch {
        // Ignore cleanup errors while the terminal is being removed.
      }
    }
    this.webglAddon = null;
    // Terminal.dispose() also disposes every addon loaded with loadAddon().
    try {
      this.term.dispose();
    } catch {
      // Ignore cleanup errors while the terminal is being removed.
    }
  }
}
