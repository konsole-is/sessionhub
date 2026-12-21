import { SerializeAddon } from '@xterm/addon-serialize';
import xterm from '@xterm/headless';
import type { IPty } from 'node-pty';

// The add-on reads its Unicode table at byte zero, even when Node put the
// decoded bytes in the middle of a shared Buffer.
const poolSize = Buffer.poolSize;
Buffer.poolSize = 0;
const { UnicodeGraphemesAddon } = await import('@xterm/addon-unicode-graphemes').finally(() => {
  Buffer.poolSize = poolSize;
});

type Output = Pick<IPty, 'cols' | 'rows' | 'pause' | 'resume'>;
const MAX_PENDING_CHARS = 1_000_000;

/**
 * Keeps the newest output of a terminal up to a size limit, so that a client
 * that attaches later can redraw the screen.
 */
export class Scrollback {
  private chunks: string[] = [];
  private size = 0;
  private readonly cut = new TerminalModes();
  private readonly live = new TerminalModes();
  private screen?: AlternateScreen;
  private readonly pty: Output | undefined;
  private pending = 0;
  /** The length of all the output so far, also the part that the limit dropped. */
  end = 0;
  private readonly limit: number;

  constructor(limit = 2_000_000, pty?: Output) {
    this.pty = pty;
    this.limit = limit;
  }

  append(data: string): void {
    // The prompt can outlast the retained output.
    this.trackScreen(data);
    this.end += data.length;
    this.chunks.push(data);
    this.size += data.length;
    if (this.size <= this.limit) return;
    while (this.size > this.limit && this.chunks.length > 1) {
      const dropped = this.chunks.shift()!;
      this.cut.update(dropped);
      this.size -= dropped.length;
    }
    if (this.size <= this.limit) return;
    const only = this.chunks[0]!;
    let kept = only.slice(only.length - this.limit);
    // The cut can fall inside an escape sequence, which a client would draw as text.
    // Starting after the next line break avoids that when the kept output has one.
    const newline = kept.indexOf('\n');
    if (newline !== -1) kept = kept.slice(newline + 1);
    this.cut.update(only.slice(0, only.length - kept.length));
    this.chunks = [kept];
    this.size = kept.length;
  }

  private trackScreen(data: string): void {
    const start = this.live.update(data);
    if (!this.live.alternate) {
      this.screen = undefined;
      return;
    }
    const input = this.screen ? data : start;
    this.screen ??= new AlternateScreen(this.pty?.cols ?? 120, this.pty?.rows ?? 32);
    const length = input.length;
    this.changePending(length);
    // A later resize can wrap old text over the prompt if we replay it at the new width.
    this.screen.write(input, () => this.changePending(-length));
  }

  // A fast producer can fill xterm's asynchronous write queue before it parses a frame.
  private changePending(delta: number): void {
    const paused = this.pending >= MAX_PENDING_CHARS;
    this.pending += delta;
    if (!paused && this.pending >= MAX_PENDING_CHARS) this.pty?.pause();
    if (paused && this.pending < MAX_PENDING_CHARS) this.pty?.resume();
  }

  resize(cols: number, rows: number): void {
    this.screen?.resize(cols, rows);
  }

  /** Restores the screen and input modes for a new client without advancing the output offset. */
  async replay(): Promise<string> {
    if (!this.screen || !this.cut.alternate) return this.cut.prefix() + this.text();
    const suffix = this.live.prefix(true);
    return (await this.screen.serialize()) + suffix;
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
const partialSequence = /\x1b(?:\[[0-?]*[ -/]*)?$/;

class TerminalModes {
  private readonly modes = new Map<string, number>();
  private partial = '';

  get alternate(): boolean {
    return this.modes.has('screen');
  }

  update(chunk: string): string {
    const data = this.partial + chunk;
    let start = 0;
    for (const match of data.matchAll(modeSequence)) {
      if (!match[1]) {
        this.modes.clear();
        continue;
      }
      for (const mode of match[1].split(';').map(Number)) {
        const group = modeGroup.get(mode);
        if (!group) continue;
        if (group === 'screen' && match[2] === 'h') start = match.index;
        if (match[2] === 'h') this.modes.set(group, mode);
        else this.modes.delete(group);
      }
    }
    this.partial = partialSequence.exec(data.slice(-128))?.[0] ?? '';
    return data.slice(start);
  }

  prefix(serialized = false): string {
    return (
      Array.from(this.modes, ([group, mode]) =>
        serialized && group === 'screen' ? '' : `\x1b[?${mode}h`,
      ).join('') + this.partial
    );
  }
}

class AlternateScreen {
  private readonly terminal: xterm.Terminal;
  private readonly serializer = new SerializeAddon();

  constructor(cols: number, rows: number) {
    this.terminal = new xterm.Terminal({ cols, rows, scrollback: 0, allowProposedApi: true });
    this.terminal.loadAddon(new UnicodeGraphemesAddon());
    // Narrowing the alternate screen leaves hidden cells at the end of each
    // line. Serializing them would wrap that text onto the next row.
    const alternate = this.terminal.buffer.alternate;
    const getLine = alternate.getLine.bind(alternate);
    alternate.getLine = (row) => {
      const line = getLine(row);
      if (line && line.length > this.terminal.cols)
        Object.defineProperty(line, 'length', { value: this.terminal.cols });
      return line;
    };
    this.terminal.loadAddon(this.serializer);
  }

  write(data: string, done: () => void): void {
    this.terminal.write(data, done);
  }

  // Queue both operations with writes so that later output cannot change an earlier snapshot.
  resize(cols: number, rows: number): void {
    this.terminal.write('', () => this.terminal.resize(cols, rows));
  }

  serialize(): Promise<string> {
    return new Promise((resolve) => {
      this.terminal.write('', () => {
        // The serializer ends the normal screen with the current pen color. The
        // alternate screen starts with default colors and sets its own pen at the end.
        resolve(this.serializer.serialize().replace('\x1b[?1049h', '\x1b[0m\x1b[?1049h'));
      });
    });
  }
}
