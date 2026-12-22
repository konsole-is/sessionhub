/**
 * Keeps the newest output of a terminal up to a size limit, so that a client
 * that attaches later can redraw the screen.
 */
export class Scrollback {
  private chunks: string[] = [];
  private size = 0;
  private readonly modes = new Map<string, number>();
  private partial = '';
  /** The length of all the output so far, also the part that the limit dropped. */
  end = 0;
  private readonly limit: number;

  constructor(limit = 2_000_000) {
    this.limit = limit;
  }

  append(data: string): void {
    this.end += data.length;
    this.chunks.push(data);
    this.size += data.length;
    if (this.size <= this.limit) return;
    while (this.size > this.limit && this.chunks.length > 1) {
      const dropped = this.chunks.shift()!;
      this.rememberModes(dropped);
      this.size -= dropped.length;
    }
    if (this.size <= this.limit) return;
    const only = this.chunks[0]!;
    let kept = only.slice(only.length - this.limit);
    // The cut can fall inside an escape sequence, which a client would draw as text.
    // Starting after the next line break avoids that when the kept output has one.
    const newline = kept.indexOf('\n');
    if (newline !== -1) kept = kept.slice(newline + 1);
    this.rememberModes(only.slice(0, only.length - kept.length));
    this.chunks = [kept];
    this.size = kept.length;
  }

  // Track the modes at the cut. The retained output can switch them again during replay.
  private rememberModes(dropped: string): void {
    const data = this.partial + dropped;
    for (const match of data.matchAll(modeSequence)) {
      if (!match[1]) {
        this.modes.clear();
        continue;
      }
      for (const mode of match[1].split(';').map(Number)) {
        const group = modeGroup.get(mode);
        if (!group) continue;
        if (match[2] === 'h') this.modes.set(group, mode);
        else this.modes.delete(group);
      }
    }
    this.partial = partialMode.exec(data.slice(-64))?.[0] ?? '';
  }

  /** Restores the screen and input modes for a new client without advancing the output offset. */
  replay(): string {
    const prefix = Array.from(this.modes.values(), (mode) => `\x1b[?${mode}h`).join('');
    return prefix + this.partial + this.text();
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
const ansi = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(\x07|\x1b\\)|[ -/]+[0-~]|[@-Z\\-_])/g;

export function stripAnsi(text: string): string {
  return text.replace(ansi, '');
}

const modeGroup = new Map([
  [47, 'screen'],
  [1047, 'screen'],
  [1049, 'screen'],
  [9, 'mouse'],
  [1000, 'mouse'],
  [1002, 'mouse'],
  [1003, 'mouse'],
  [1006, 'encoding'],
  [1016, 'encoding'],
  [1004, 'focus'],
  [2004, 'paste'],
]);
// eslint-disable-next-line no-control-regex
const modeSequence = /\x1bc|\x1b\[\?([0-9;]+)([hl])/g;
// eslint-disable-next-line no-control-regex
const partialMode = /\x1b(?:\[(?:\?[0-9;]*)?)?$/;
