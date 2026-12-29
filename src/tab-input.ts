export const MAX_BUFFERED_INPUT_CHARS = 256 * 1024;

/** Bounded input buffer for keystrokes typed before the PTY session is ready. */
export class PendingInputBuffer {
  private chunks: string[] = [];
  private size = 0;

  constructor(private readonly limit = MAX_BUFFERED_INPUT_CHARS) {}

  /** Add a chunk if it fits. Returns false when the chunk would exceed the limit. */
  append(data: string): boolean {
    if (this.size + data.length > this.limit) {
      return false;
    }
    this.chunks.push(data);
    this.size += data.length;
    return true;
  }

  /** Return all buffered text and reset the buffer. */
  take(): string {
    const value = this.chunks.join("");
    this.clear();
    return value;
  }

  clear(): void {
    this.chunks = [];
    this.size = 0;
  }
}
