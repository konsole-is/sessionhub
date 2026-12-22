import type { ReplaySize } from '@sessionhub/protocol';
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
  private readonly resizes: ReplaySize[] = [];
  private cols: number;
  private rows: number;
  private screen?: DiscardedScreen;
  private readonly pty: Output | undefined;
  private pending = 0;
  /** The length of all the output so far, also the part that the limit dropped. */
  end = 0;
  private readonly limit: number;

  constructor(limit = 2_000_000, pty?: Output) {
    this.pty = pty;
    this.cols = pty?.cols ?? 120;
    this.rows = pty?.rows ?? 32;
    this.limit = limit;
  }

  append(data: string): void {
    this.end += data.length;
    this.chunks.push(data);
    this.size += data.length;
    if (this.size <= this.limit) return;
    while (this.size > this.limit && this.chunks.length > 1) {
      const dropped = this.chunks.shift()!;
      this.drop(dropped);
      this.size -= dropped.length;
    }
    if (this.size <= this.limit) return;
    const only = this.chunks[0]!;
    let kept = only.slice(only.length - this.limit);
    // The cut can fall inside an escape sequence, which a client would draw as text.
    // Starting after the next line break avoids that when the kept output has one.
    const newline = kept.indexOf('\n');
    if (newline !== -1) kept = kept.slice(newline + 1);
    this.drop(only.slice(0, only.length - kept.length));
    this.chunks = [kept];
    this.size = kept.length;
  }

  private drop(data: string): void {
    const start = this.end - this.size;
    let consumed = 0;
    while (this.resizes.length && this.resizes[0]!.offset <= start + data.length) {
      const { offset, cols, rows } = this.resizes.shift()!;
      this.trackScreen(data.slice(consumed, offset - start));
      this.resizeScreen(cols, rows);
      consumed = offset - start;
    }
    this.trackScreen(data.slice(consumed));
  }

  private trackScreen(data: string): void {
    if (!data) return;
    const input = this.cut.update(data);
    if (!input) return;
    // Switching to the alternate screen inherits the cursor from the normal buffer.
    this.screen ??= new DiscardedScreen(this.cols, this.rows);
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

  get currentSize(): { cols: number; rows: number } {
    return this.resizes.at(-1) ?? { cols: this.cols, rows: this.rows };
  }

  resize(cols: number, rows: number): void {
    if (!this.size) return this.resizeScreen(cols, rows);
    const previous = this.currentSize;
    if (previous.cols === cols && previous.rows === rows) return;
    this.resizes.push({ offset: this.end, cols, rows });
    // The first resize resets margins, and the smallest dimensions clip
    // the cursor. xterm trims hidden columns when the width grows again.
    if (this.resizes.at(-12)?.offset !== this.end) return;
    const drag = this.resizes.splice(-12);
    const keep = new Set([
      drag[0],
      drag.at(-1),
      drag.reduce((a, b) => (a.cols <= b.cols ? a : b)),
      drag.reduce((a, b) => (a.rows <= b.rows ? a : b)),
    ]);
    let growth = 0;
    for (let i = 1; i < drag.length; i++) {
      if (drag[i]!.cols > drag[i - 1]!.cols && (!growth || drag[i]!.cols < drag[growth]!.cols))
        growth = i;
    }
    if (growth) {
      keep.add(drag[growth - 1]);
      keep.add(drag[growth]);
      // Skipping a peak can turn a shrink into a growth that trims more
      // cells than any real resize. Six retained sizes have at most five gaps.
      let from = drag[0]!;
      let peak = from;
      for (const size of drag) {
        if (size.cols > peak.cols) peak = size;
        if (!keep.has(size)) continue;
        if (from.cols < size.cols && size.cols < drag[growth]!.cols) keep.add(peak);
        from = size;
        peak = size;
      }
    }
    this.resizes.push(...drag.filter((size) => keep.has(size)));
  }

  private resizeScreen(cols: number, rows: number): void {
    this.cols = cols;
    this.rows = rows;
    this.screen?.resize(cols, rows);
  }

  /** Restores the screen and input modes for a new client without advancing the output offset. */
  async replay(): Promise<{ buffer: string; sizes?: ReplaySize[] }> {
    // Only the discarded prefix becomes a screen. Recent output can also
    // contain shell history and links that a screen alone cannot reproduce.
    const suffix = this.cut.prefix() + this.text();
    if (!this.screen && !this.resizes.length) return { buffer: suffix };
    const end = this.end;
    const resizes = this.resizes.slice();
    const { cols, rows } = this;
    const screen = await this.screen?.serialize();
    const sizes = [{ offset: 0, cols: screen?.width ?? cols, rows }];
    if (screen && screen.width !== cols) sizes.push({ offset: screen.content.length, cols, rows });
    const buffer = screen ? screen.content + screen.cursor + suffix : suffix;
    for (const { offset, cols, rows } of resizes)
      sizes.push({ offset: buffer.length - (end - offset), cols, rows });
    return { buffer, sizes };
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
  [7, 'wrap'],
  [25, 'cursor'],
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
const modeSequence = /\x1bc|\x1b\[!p|\x1b\[\?([0-9;]+)([hl])/g;
// eslint-disable-next-line no-control-regex
const partialSequence = /\x1b(?:\[[0-?]*[ -/]*|\][^\x07\x1b]*\x1b?)?$/;

class TerminalModes {
  private readonly modes = new Map<string, number>();
  private partial = '';

  update(chunk: string): string {
    const data = this.partial + chunk;
    for (const match of data.matchAll(modeSequence)) {
      if (match[0] === '\x1b[!p') {
        for (const group of ['cursor', 'wrap', 'paste', 'focus']) this.modes.delete(group);
        continue;
      }
      if (!match[1]) {
        this.modes.clear();
        continue;
      }
      for (const mode of match[1].split(';').map(Number)) {
        const group = modeGroup.get(mode);
        if (!group) continue;
        if (match[2] === (group === 'cursor' || group === 'wrap' ? 'l' : 'h'))
          this.modes.set(group, mode);
        else this.modes.delete(group);
      }
    }
    const partial = partialSequence.exec(data)?.[0] ?? '';
    const end = data.length - partial.length;
    // Keep an oversized, unfinished OSC inside an ignored command until its terminator.
    let pending = partial;
    if (partial.length > 8192) {
      pending = partial.startsWith('\x1b]') ? '\x1b]99999;' : '';
      if (partial.endsWith('\x1b')) pending += '\x1b';
    }
    this.partial = pending;
    return data.slice(0, end);
  }

  prefix(): string {
    return (
      Array.from(this.modes, ([group, mode]) =>
        this.modes.has('screen') && (group === 'screen' || group === 'wrap')
          ? ''
          : `\x1b[?${mode}${group === 'cursor' || group === 'wrap' ? 'l' : 'h'}`,
      ).join('') + this.partial
    );
  }
}

class DiscardedScreen {
  private readonly terminal: xterm.Terminal;

  constructor(cols: number, rows: number) {
    this.terminal = new xterm.Terminal({ cols, rows, scrollback: 0, allowProposedApi: true });
    this.terminal.loadAddon(new UnicodeGraphemesAddon());
    // xterm keeps a marker for every OSC 8 link until its row scrolls away.
    // A full-screen program can redraw the same row indefinitely.
    this.terminal.parser.registerOscHandler(8, () => true);
  }

  private serializeRows(width: number): string {
    // xterm keeps hidden cells after a shrink. The serializer takes the final
    // row's width from the terminal and expects both buffers to be that wide.
    const { normal, alternate } = this.terminal.buffer;
    const padded = (buffer: xterm.IBuffer) =>
      Object.create(buffer, {
        getLine: {
          value: (row: number) => {
            const line = buffer.getLine(row);
            // Erasing the first character leaves the wrap flag but removes
            // the character that would trigger the wrap during replay.
            if (line?.isWrapped && !line.getCell(0)?.getChars())
              Object.defineProperty(line, 'isWrapped', { value: false });
            if (!line) return;
            if (line.length < width) Object.defineProperty(line, 'length', { value: width });
            const getCell = line.getCell.bind(line);
            const neighbor = buffer.getNullCell();
            line.getCell = (col, cell) => {
              const actual = getCell(col, cell);
              // Regrowing a clipped wide character can leave a regular blank
              // where xterm normally stores a zero-width continuation.
              if (!actual?.getChars() && col > 0 && getCell(col - 1, neighbor)?.getWidth() === 2)
                return buffer.getNullCell();
              if (actual) return actual;
              const blank = buffer.getNullCell();
              if (cell) Object.assign(cell, blank);
              blank.getWidth = () => 1;
              return blank;
            };
            return line;
          },
        },
      });
    const serializer = new SerializeAddon();
    serializer.activate(
      Object.create(this.terminal, {
        cols: { value: width },
        buffer: {
          value: { normal: padded(normal), alternate: padded(alternate), active: alternate },
        },
      }),
    );
    return serializer.serialize();
  }

  // The pen can change after the rightmost cell was printed. Serialize that
  // cell by itself so the replay restores both its style and the current pen.
  private serializeCell(line: xterm.IBufferLine, column: number): string {
    const normal = Object.create(this.terminal.buffer.active, {
      getLine: {
        value: () => ({
          getCell: (_: number, cell?: xterm.IBufferCell) => {
            const value = line.getCell(column, cell);
            if (value && !value.getChars()) value.getChars = () => ' ';
            return value;
          },
        }),
      },
    });
    const serializer = new SerializeAddon();
    serializer.activate(
      Object.create(this.terminal, {
        cols: { value: 1 },
        buffer: { value: { normal } },
      }),
    );
    return (
      '\x1b[0m' +
      serializer.serialize({
        range: { start: 0, end: 0 },
        excludeAltBuffer: true,
        excludeModes: true,
      })
    );
  }

  write(data: string, done: () => void): void {
    this.terminal.write(data, done);
  }

  // Queue both operations with writes so that later output cannot change an earlier snapshot.
  resize(cols: number, rows: number): void {
    this.terminal.write('', () => this.terminal.resize(cols, rows));
  }

  serialize(): Promise<{ width: number; content: string; cursor: string }> {
    return new Promise((resolve) => {
      this.terminal.write('', () => {
        // xterm 6 exposes the margins and saved cursor only on the underlying buffer.
        const { cursorX, cursorY, _buffer } = this.terminal.buffer.active as xterm.IBuffer & {
          _buffer?: { scrollTop: number; scrollBottom: number; savedX: number; savedY: number };
        };
        const normal = this.terminal.buffer.active.type === 'normal';
        let column = cursorX;
        let last = '';
        // Only printing the final character restores a pending wrap at the right margin.
        if (cursorX === this.terminal.cols) {
          const line = this.terminal.buffer.active.getLine(cursorY);
          column--;
          if (normal) last = ' ';
          else if (line) {
            if (line.getCell(column)?.getWidth() === 0) column--;
            last = this.serializeCell(line, column);
          }
        }
        if (normal) {
          const cursor = cursorX || cursorY ? `\x1b[${cursorY + 1};${column + 1}H${last}` : '';
          resolve({ width: this.terminal.cols, content: '', cursor });
          return;
        }
        const saved =
          _buffer && (_buffer.savedX || _buffer.savedY)
            ? `\x1b[${_buffer.savedY + 1};${_buffer.savedX + 1}H\x1b7`
            : '';
        let width = this.terminal.cols;
        for (let y = 0; y < this.terminal.rows; y++) {
          const line = this.terminal.buffer.active.getLine(y);
          if (!line) continue;
          const last = line.getCell(line.length - 1);
          width = Math.max(width, line.length + (last?.getWidth() === 2 ? 1 : 0));
        }
        // The serializer ends the normal screen with the current pen color. The
        // alternate screen starts with default colors and sets its own pen at the end.
        const content = this.serializeRows(width)
          .replace('\x1b[?1049h', '\x1b[0m\x1b[?1049h' + saved)
          .replace('\x1b[?1004h', '');
        const top = _buffer?.scrollTop ?? 0;
        const bottom = _buffer?.scrollBottom ?? this.terminal.rows - 1;
        const region =
          top || bottom !== this.terminal.rows - 1 ? `\x1b[${top + 1};${bottom + 1}r` : '';
        const row = cursorY - (this.terminal.modes.originMode ? top : 0);
        resolve({ width, content, cursor: region + `\x1b[${row + 1};${column + 1}H` + last });
      });
    });
  }
}
