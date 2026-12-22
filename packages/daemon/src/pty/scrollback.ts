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
  private readonly saved = new TerminalModes();
  // How much of the retained output the last resize has already drawn.
  private savedLength = 0;
  private cols: number;
  private rows: number;
  private screen?: AlternateScreen;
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
    this.cut.update(data);
    if (this.savedLength < data.length) this.trackScreen(data.slice(this.savedLength));
    this.savedLength = Math.max(0, this.savedLength - data.length);
  }

  private trackScreen(data: string): void {
    const start = this.saved.update(data);
    if (!this.saved.alternate) {
      this.screen = undefined;
      return;
    }
    const input = this.screen ? data : start;
    this.screen ??= new AlternateScreen(this.cols, this.rows);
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
    if (this.cols === cols && this.rows === rows) return;
    // A later resize can wrap old text over the prompt if we replay it at the new width.
    if (this.savedLength < this.size) {
      this.trackScreen(this.text().slice(this.savedLength));
      this.savedLength = this.size;
    }
    this.cols = cols;
    this.rows = rows;
    this.screen?.resize(cols, rows);
  }

  get hasSavedScreen(): boolean {
    return !!this.screen && this.cut.alternate;
  }

  /** Restores the screen and input modes for a new client without advancing the output offset. */
  async replay(): Promise<string> {
    if (!this.screen || !this.hasSavedScreen) return this.cut.prefix() + this.text();
    // The prompt can outlast the retained output. Keep recent commands intact
    // so that a client can finish parsing them as more output arrives.
    const suffix = this.saved.prefix(true) + this.text().slice(this.savedLength);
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
const modeSequence = /\x1bc|\x1b\[\?([0-9;]+)([hl])/g;
// eslint-disable-next-line no-control-regex
const partialSequence = /\x1b(?:\[[0-?]*[ -/]*|\]8;[^\x07\x1b]*\x1b?)?$/;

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
        if (match[2] === (group === 'cursor' ? 'l' : 'h')) this.modes.set(group, mode);
        else this.modes.delete(group);
      }
    }
    this.partial = partialSequence.exec(data.slice(-128))?.[0] ?? '';
    return data.slice(start);
  }

  prefix(serialized = false): string {
    return (
      Array.from(this.modes, ([group, mode]) =>
        serialized && group === 'screen' ? '' : `\x1b[?${mode}${group === 'cursor' ? 'l' : 'h'}`,
      ).join('') + this.partial
    );
  }
}

// xterm 6 exposes OSC 8 destinations only through its internal link service.
type LinkSource = {
  _core?: { _oscLinkService?: { getLinkData(id: number): { uri: string } | undefined } };
};

function linkId(cell?: xterm.IBufferCell): number | undefined {
  const data = cell as { hasExtendedAttrs?(): number; extended?: { urlId: number } } | undefined;
  return data?.hasExtendedAttrs?.() ? data.extended?.urlId : undefined;
}

function preserveLinks(line: xterm.IBufferLine, terminal: LinkSource): void {
  const getCell = line.getCell.bind(line);
  line.getCell = (col, reuse) => {
    const cell = getCell(col, reuse);
    const id = linkId(cell);
    if (!cell || !id || !cell.getWidth() || !cell.getChars()) return cell;
    const uri = terminal._core?._oscLinkService?.getLinkData(id)?.uri;
    if (!uri) return cell;
    const next = col + cell.getWidth();
    const open = linkId(getCell(col - 1)) !== id ? '\x1b]8;;' + uri + '\x07' : '';
    const close = next >= line.length || linkId(getCell(next)) !== id ? '\x1b]8;;\x07' : '';
    if (!open && !close) return cell;
    // The serializer reuses its cells. Decorate a separate copy for this character.
    const linked = getCell(col)!;
    const text = open + cell.getChars() + close;
    linked.getChars = () => text;
    return linked;
  };
}

class AlternateScreen {
  private readonly terminal: xterm.Terminal;
  private readonly serializer = new SerializeAddon();
  private region = '';

  constructor(cols: number, rows: number) {
    this.terminal = new xterm.Terminal({ cols, rows, scrollback: 0, allowProposedApi: true });
    this.terminal.loadAddon(new UnicodeGraphemesAddon());
    this.terminal.parser.registerCsiHandler({ final: 'r' }, (params) => {
      this.region = `\x1b[${params.join(';')}r`;
      return false;
    });
    // Narrowing the alternate screen leaves hidden cells at the end of each
    // line. Serializing them would wrap that text onto the next row.
    const alternate = this.terminal.buffer.alternate;
    const getLine = alternate.getLine.bind(alternate);
    alternate.getLine = (row) => {
      const line = getLine(row);
      if (line && line.length > this.terminal.cols)
        Object.defineProperty(line, 'length', { value: this.terminal.cols });
      if (line) preserveLinks(line, this.terminal as LinkSource);
      return line;
    };
    this.terminal.loadAddon(this.serializer);
  }

  write(data: string, done: () => void): void {
    this.terminal.write(data, done);
  }

  // Queue both operations with writes so that later output cannot change an earlier snapshot.
  resize(cols: number, rows: number): void {
    this.terminal.write('', () => {
      this.region = '';
      this.terminal.resize(cols, rows);
    });
  }

  serialize(): Promise<string> {
    return new Promise((resolve) => {
      this.terminal.write('', () => {
        // The serializer ends the normal screen with the current pen color. The
        // alternate screen starts with default colors and sets its own pen at the end.
        const screen = this.serializer.serialize().replace('\x1b[?1049h', '\x1b[0m\x1b[?1049h');
        const { cursorX, cursorY } = this.terminal.buffer.active;
        // Moving the cursor explicitly cancels a pending wrap at the right margin.
        const cursor = cursorX === this.terminal.cols ? '' : `\x1b[${cursorY + 1};${cursorX + 1}H`;
        resolve(screen + this.region + cursor);
      });
    });
  }
}
