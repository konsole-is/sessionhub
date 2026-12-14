/**
 * Keeps the newest output of a terminal up to a size limit, so that a client
 * that attaches later can redraw the screen.
 */
export class Scrollback {
  private chunks: string[] = [];
  private size = 0;
  private readonly limit: number;

  constructor(limit = 2_000_000) {
    this.limit = limit;
  }

  append(data: string): void {
    this.chunks.push(data);
    this.size += data.length;
    if (this.size <= this.limit) return;
    while (this.size > this.limit && this.chunks.length > 1) {
      this.size -= this.chunks.shift()!.length;
    }
    let first = this.chunks[0]!;
    if (this.size > this.limit) first = first.slice(first.length - this.limit);
    // The cut can fall inside an escape sequence, which a client would draw as text.
    // Starting after the next line break avoids that when the kept output has one.
    const newline = first.indexOf('\n');
    if (newline !== -1) first = first.slice(newline + 1);
    this.size += first.length - this.chunks[0]!.length;
    this.chunks[0] = first;
  }

  text(): string {
    return this.chunks.join('');
  }

  /** The last lines of output without escape sequences, for checks on the screen. */
  tail(lines: number): string {
    const plain = stripAnsi(this.text());
    return plain.split(/\r?\n/).slice(-lines).join('\n');
  }
}

// eslint-disable-next-line no-control-regex
const ansi = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

export function stripAnsi(text: string): string {
  return text.replace(ansi, '');
}
