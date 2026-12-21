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
  private readonly modes = new Map<string, number>();
  private partial = '';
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
    this.end += data.length;
    this.chunks.push(data);
    this.size += data.length;
    if (this.size <= this.limit) return;
    while (this.size > this.limit && this.chunks.length > 1) {
      const dropped = this.chunks.shift()!;
      this.remember(dropped);
      this.size -= dropped.length;
    }
    if (this.size <= this.limit) return;
    const only = this.chunks[0]!;
    let kept = only.slice(only.length - this.limit);
    // The cut can fall inside an escape sequence, which a client would draw as text.
    // Starting after the next line break avoids that when the kept output has one.
    const newline = kept.indexOf('\n');
    if (newline !== -1) kept = kept.slice(newline + 1);
    this.remember(only.slice(0, only.length - kept.length));
    this.chunks = [kept];
    this.size = kept.length;
  }

  // Track the modes at the cut. The retained output can switch them again during replay.
  private remember(dropped: string): void {
    const data = this.partial + dropped;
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
    if (!this.modes.has('screen')) {
      this.screen = undefined;
      return;
    }

    // Codex can leave the prompt untouched for hours. Once its first draw falls out
    // of the buffer, keep the visible cells at the cut and replay later edits over them.
    const input = this.screen ? dropped : data.slice(start);
    this.screen ??= new AlternateScreen(this.pty?.cols ?? 120, this.pty?.rows ?? 32);
    const length = input.length;
    this.changePending(length);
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
    const modes = Array.from(this.modes, ([group, mode]) =>
      group === 'screen' ? '' : `\x1b[?${mode}h`,
    ).join('');
    const suffix = modes + this.partial + this.text();
    return this.screen ? (await this.screen.serialize()) + suffix : suffix;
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

class AlternateScreen {
  private readonly terminal: xterm.Terminal;
  private readonly serializer = new SerializeAddon();

  constructor(cols: number, rows: number) {
    this.terminal = new xterm.Terminal({ cols, rows, scrollback: 0, allowProposedApi: true });
    this.terminal.loadAddon(new UnicodeGraphemesAddon());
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
      this.terminal.write('', () => resolve(this.serializer.serialize({ excludeModes: true })));
    });
  }
}
