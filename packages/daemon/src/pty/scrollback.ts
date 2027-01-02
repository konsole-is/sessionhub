import { promisify } from 'node:util';
import { deflateRaw, inflateRawSync } from 'node:zlib';

import type { ReplaySize } from '@sessionhub/protocol';
import { SerializeAddon } from '@xterm/addon-serialize';
import xterm from '@xterm/headless';
import type { IPty } from 'node-pty';
import { activeLink, boundLinkMarkers, linkCell } from './screen-links.ts';
import { HistoryPages, SCREEN_SCROLLBACK } from './history-pages.ts';
import { ScreenReplies } from './screen-replies.ts';

// The add-on reads its Unicode table at byte zero, even when Node put the
// decoded bytes in the middle of a shared Buffer.
const poolSize = Buffer.poolSize;
Buffer.poolSize = 0;
const { UnicodeGraphemesAddon } = await import('@xterm/addon-unicode-graphemes').finally(() => {
  Buffer.poolSize = poolSize;
});

const compress = promisify(deflateRaw);
const blockSize = 64 * 1024;
const pageSize = 96 * 1024;

export interface LiveScreen {
  lines: string[];
  cursorX: number;
  cursorY: number;
  highlighted: number[];
  rowBackground: readonly (number | undefined)[];
  /** End offset of the last write that printed nonblank text on each row. */
  printed: readonly number[];
}

interface Block {
  data: string | Buffer;
  /** Original write boundaries, so compression cannot change the eviction policy. */
  ends: number[];
  sealed: boolean;
}

function unpack(data: string | Buffer): string {
  return typeof data === 'string' ? data : inflateRawSync(data).toString('utf16le');
}

function* replayPages(prefix: string, blocks: (string | Buffer)[], cut: number) {
  let page = prefix;
  for (const data of blocks) {
    page += unpack(data).slice(cut);
    cut = 0;
    while (page.length > pageSize) {
      const high = page.charCodeAt(pageSize - 1);
      const end = high >= 0xd800 && high <= 0xdbff ? pageSize - 1 : pageSize;
      yield page.slice(0, end);
      page = page.slice(end);
    }
  }
  if (page) yield page;
}

type Output = Pick<IPty, 'cols' | 'rows' | 'pause' | 'resume'>;
const MAX_PENDING_CHARS = 1_000_000;

/**
 * Keeps the newest output of a terminal up to a size limit, so that a client
 * that attaches later can redraw the screen.
 */
export class Scrollback {
  private blocks: Block[] = [];
  private skip = 0;
  private firstWrite = 0;
  private packing?: Promise<number>;
  private size = 0;
  private readonly cut = new TerminalModes();
  private readonly resizes: ReplaySize[] = [];
  private cols: number;
  private rows: number;
  private screen?: TerminalScreen;
  private readonly pages = new HistoryPages();
  private readonly modes = new TerminalModes();
  private readonly current: TerminalScreen;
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
    this.current = new TerminalScreen(this.cols, this.rows, this.pages, limit);
  }

  append(data: string): void {
    if (!data) return;
    this.end += data.length;
    const input = this.modes.update(data);
    // Even a discarded or unfinished escape counts towards the history limit.
    for (let offset = 0; offset === 0 || offset < input.length; offset += blockSize) {
      const chunk = input.slice(offset, offset + blockSize);
      const length = chunk.length;
      const end = this.end - Math.min(data.length, input.length - offset - length);
      this.changePending(length);
      this.current.write(
        chunk,
        () => {
          this.pages.advance(end, this.limit);
          this.changePending(-length);
        },
        end,
      );
    }
    this.size += data.length;
    const tail = this.blocks.at(-1);
    if (tail && typeof tail.data === 'string' && tail.data.length < blockSize) {
      tail.data += data;
      tail.ends.push(tail.data.length);
    } else {
      this.blocks.push({ data, ends: [data.length], sealed: false });
      if (tail && !this.packing) void this.compressOlder();
    }
    while (this.size > this.limit) {
      const block = this.blocks[0]!;
      const text = unpack(block.data);
      block.data = text;
      let end = block.ends[this.firstWrite++]!;
      if (this.blocks.length === 1 && this.firstWrite === block.ends.length) {
        // A single oversized write can start mid-escape after clipping. Keep the next full line.
        const start = text.length - this.limit;
        const newline = text.indexOf('\n', start);
        end = newline < 0 ? start : newline + 1;
        this.firstWrite--;
      }
      this.drop(text.slice(this.skip, end));
      this.size -= end - this.skip;
      this.skip = end;
      if (end === text.length) {
        this.blocks.shift();
        this.firstWrite = this.skip = 0;
      }
    }
  }

  /** Packs closed blocks off the input path and reports how many bytes the strings saved. */
  compressOlder(): Promise<number> {
    return (this.packing ??= this.pack().finally(() => {
      this.packing = undefined;
    }));
  }

  private async pack(): Promise<number> {
    let saved = 0;
    for (;;) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      const block = this.blocks.find((b) => !b.sealed);
      if (!block || block === this.blocks.at(-1)) return saved;
      block.sealed = true;
      if (typeof block.data !== 'string' || (block === this.blocks[0] && this.skip)) continue;
      const text = block.data;
      // UTF-16 also preserves a surrogate pair split across separate pty writes.
      const packed = await compress(Buffer.from(text, 'utf16le'), { level: 1 }).catch(() => null);
      if (!packed || packed.length >= text.length || !this.blocks.includes(block)) continue;
      if (block === this.blocks[0] && this.skip) continue;
      // zlib can return a short view of a much larger output buffer.
      block.data = Buffer.from(packed);
      saved += text.length - packed.length;
    }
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
    this.screen ??= new TerminalScreen(this.cols, this.rows);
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
    const previous = this.currentSize;
    if (previous.cols === cols && previous.rows === rows) return;
    this.current.resize(cols, rows);
    if (!this.size) return this.resizeScreen(cols, rows);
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
  async replay(snapshot = this.pagedReplay()): Promise<{ buffer: string; sizes?: ReplaySize[] }> {
    const { pages, sizes } = await snapshot;
    return { buffer: Array.from(pages).join(''), ...(sizes && { sizes }) };
  }

  async latest(parsed = 0) {
    const { cols, rows } = this.currentSize;
    const modes = this.modes.prefix('screen');
    const {
      width,
      content,
      cursor,
      older,
      expandAt,
      precedingJoinState,
      shiftCharset,
      pendingReplies,
    } = await this.current.serialize(Math.max(parsed, this.end - this.size));
    const sizes =
      width === cols
        ? undefined
        : [
            { offset: 0, cols: expandAt ? cols : width, rows },
            ...(expandAt ? [{ offset: expandAt, cols: width, rows }] : []),
            { offset: content.length, cols, rows },
          ];
    return {
      buffer: content + cursor + modes,
      sizes,
      older,
      precedingJoinState,
      shiftCharset,
      pendingReplies,
    };
  }

  older(before: string) {
    return this.pages.read(before);
  }

  /** Pages and resize offsets share one snapshot, even if the PTY writes during serialization. */
  async pagedReplay(): Promise<{
    pages: IterableIterator<string>;
    length: number;
    prefixLength: number;
    sizes?: ReplaySize[];
  }> {
    // Only the discarded prefix becomes a screen. Recent output can also
    // contain shell history and links that a screen alone cannot reproduce.
    const blocks = this.blocks.map((block) => block.data);
    const skip = this.skip;
    const modes = this.cut.prefix('replay');
    const size = this.size;
    const snapshot = (prefix: string) => ({
      pages: replayPages(prefix, blocks, skip),
      length: prefix.length + size,
      prefixLength: prefix.length,
    });
    if (!this.screen && !this.resizes.length) return snapshot(modes);
    const start = this.end - this.size;
    const resizes = this.resizes.slice();
    const { cols, rows } = this;
    const screen = await this.screen?.serialize();
    const sizes = [{ offset: 0, cols: screen?.width ?? cols, rows }];
    if (screen && screen.width !== cols) sizes.push({ offset: screen.content.length, cols, rows });
    const prefix = screen ? screen.content + screen.cursor + modes : modes;
    for (const { offset, cols, rows } of resizes)
      sizes.push({ offset: prefix.length + offset - start, cols, rows });
    return { ...snapshot(prefix), sizes };
  }

  /** Only a fully parsed alternate screen is safe for a menu choice. */
  liveScreen(): LiveScreen | 'redrawing' | null {
    return this.pending || this.modes.incomplete ? 'redrawing' : this.current.liveScreen();
  }

  text(): string {
    return this.blocks
      .map((block, i) => unpack(block.data).slice(i === 0 ? this.skip : 0))
      .join('');
  }

  /** The last lines of output without escape sequences, for checks on the screen. */
  tail(lines: number): string {
    const recent: string[] = [];
    let found = 0;
    for (let i = this.blocks.length - 1; i >= 0; i--) {
      const text = unpack(this.blocks[i]!.data).slice(i === 0 ? this.skip : 0);
      recent.push(text);
      let index = text.length;
      while (found < lines && (index = text.lastIndexOf('\n', index - 1)) !== -1) {
        found++;
        if (index === 0) break;
      }
      if (lines > 0 && found >= lines) break;
    }
    const raw = recent.reverse().join('');
    const visible = stripAnsi(raw).split(/\r?\n/);
    // A terminal title can hide newlines or start in an older block.
    if (
      recent.length < this.blocks.length &&
      (visible.length <= lines || possibleTitleEnd.test(raw))
    ) {
      return stripAnsi(this.text()).split(/\r?\n/).slice(-lines).join('\n');
    }
    return visible.slice(-lines).join('\n');
  }
}

// eslint-disable-next-line no-control-regex
const possibleTitleEnd = /^[^\x07\x1b]*(?:\x07|\x1b\\)/;

// eslint-disable-next-line no-control-regex
const ansi = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(\x07|\x1b\\)|[ -/]+[0-~]|[@-Z\\-_])/g;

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
const XTERM_PARAM_LIMIT = 32;
const MAX_PENDING_SEQUENCE = 8192;
const escapeWithControls =
  // eslint-disable-next-line no-control-regex
  /\x1b([ -/]*[\x00-\x17\x19\x1c-\x1f\x7f][\x00-\x17\x19\x1c-/\x7f]*)/g;
const csiWithControls =
  // eslint-disable-next-line no-control-regex
  /(\x1b\[|\x9b)([ -?]*[\x00-\x17\x19\x1c-\x1f\x7f][\x00-\x17\x19\x1c-?\x7f]*)/g;
// eslint-disable-next-line no-control-regex
const modeSequence = /\x1bc|(?:\x1b\[|\x9b)(?:!p|\?([0-9;]+)([hl]))/g;
const partialSequence =
  // eslint-disable-next-line no-control-regex
  /(?:(\x1b\]|\x9d)[^\x07\x18\x1a\x1b\x80-\x9f]*\x1b?|(\x1b[P^_X]|[\x90\x98\x9e\x9f])[^\x18\x1a\x1b\x80-\x9f]*\x1b?|(?:\x1b\[|\x9b)[ -?]*|\x1b[ -/]*)$/;

function compactString(introducer: string, body: string): string {
  const osc = introducer === '\x1b]' || introducer === '\x9d';
  // xterm ignores C0 padding in OSC and in a DCS header, but keeps it in the DCS payload.
  const final = osc ? -1 : body.search(/[@-~]/);
  const end = final === -1 ? body.length : final;
  const header = body
    .slice(0, end)
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x1f]/g, '')
    .replace(/^0+(?=\d)/, '');
  const compact = introducer + header + body.slice(end);
  if (compact.length <= MAX_PENDING_SEQUENCE) return compact;
  // BEL ends only OSC. An invalid DCS parameter keeps xterm ignoring other strings until ST.
  const dcs = introducer.length === 1 ? '\x90' : '\x1bP';
  return osc ? introducer + '99999;' : dcs + '0?';
}

function compactCsi(sequence: string): string {
  const prefix = sequence[2]! >= '<' ? 3 : 2;
  const body = sequence.slice(prefix);
  // An invalid parameter leaves xterm ignoring input up to the final byte.
  if (/[<=>?]|[ -/][0-;]/.test(body)) return '\x1b[0?';
  const start = body.search(/[ -/]/);
  const params = start === -1 ? body : body.slice(0, start);
  // xterm packs the last three intermediate bytes and the final byte into a 32-bit ID.
  const intermediates = start === -1 ? '' : body.slice(start).slice(-3);
  // Keep the first excess separator so later digits cannot extend the last stored value.
  let result = sequence.slice(0, prefix);
  let subparams = 0;
  for (const [i, field] of params.split(';', XTERM_PARAM_LIMIT + 1).entries()) {
    if (i) result += ';';
    if (i === XTERM_PARAM_LIMIT) break;
    for (const [j, value] of field.split(':', XTERM_PARAM_LIMIT + 2).entries()) {
      if (j) {
        result += ':';
        if (++subparams > XTERM_PARAM_LIMIT) break;
      }
      if (value) result += Math.min(Number(value), 0x7fffffff);
    }
  }
  return result + intermediates;
}

class TerminalModes {
  private readonly modes = new Map<string, number>();
  private partial = '';
  private heldString = '';

  get incomplete() {
    return this.partial.length > 0;
  }

  update(chunk: string): string {
    const raw = this.partial + chunk;
    const input = this.heldString + chunk;
    // xterm executes C0 controls inside ESC and CSI immediately. Replaying a
    // control could move the cursor twice or ring the bell again.
    const data = raw
      .replace(escapeWithControls, (_, body: string) => '\x1b' + body.replace(/[^ -/]/g, ''))
      .replace(
        csiWithControls,
        (_, start: string, body: string) => start + body.replace(/[^ -?]/g, ''),
      );
    for (const match of data.matchAll(modeSequence)) {
      if (match[0].endsWith('!p')) {
        for (const group of ['cursor', 'wrap', 'paste', 'focus']) this.modes.delete(group);
        continue;
      }
      if (!match[1]) {
        this.modes.clear();
        continue;
      }
      for (const mode of match[1].split(';', XTERM_PARAM_LIMIT).map(Number)) {
        const group = modeGroup.get(mode);
        if (!group) continue;
        if (match[2] === (group === 'cursor' || group === 'wrap' ? 'l' : 'h'))
          this.modes.set(group, mode);
        else this.modes.delete(group);
      }
    }
    const [partial = '', osc, otherString] = partialSequence.exec(data) ?? [];
    const introducer = osc || otherString;
    const escape = partial.endsWith('\x1b') ? '\x1b' : '';
    let pending = partial;
    if (partial.length - escape.length > MAX_PENDING_SEQUENCE) {
      if (introducer) {
        const body = partial.slice(introducer.length, partial.length - escape.length);
        pending = compactString(introducer, body) + escape;
      } else if (partial[0] === '\x9b') pending = compactCsi('\x1b[' + partial.slice(1));
      else if (partial[1] === '[') pending = compactCsi(partial);
      else pending = '\x1b' + partial.slice(-3);
    }
    this.partial = pending;
    if (!introducer || escape) {
      this.heldString = '';
      return input;
    }
    // ESC and intervening controls must reach xterm now. Keep the final byte
    // with the payload in case a long string needs a placeholder.
    const start = introducer.length - 1;
    this.heldString = pending.slice(start);
    return input.slice(0, start - partial.length);
  }

  prefix(source: 'screen' | 'replay'): string {
    // At ESC, xterm already applied the color or produced the reply. A screen
    // includes that effect. Replay still needs the command before the backslash.
    const pending = source === 'screen' && this.partial.endsWith('\x1b') ? '\x1b' : this.partial;
    return (
      Array.from(this.modes, ([group, mode]) =>
        this.modes.has('screen') && (group === 'screen' || group === 'wrap')
          ? ''
          : `\x1b[?${mode}${group === 'cursor' || group === 'wrap' ? 'l' : 'h'}`,
      ).join('') + pending
    );
  }
}

type Charset = Record<string, string>;
const charsetCodes = new Map<Charset, string>();

function charsetCode(set?: Charset): string {
  if (!set) return 'B';
  if (!charsetCodes.size) {
    // xterm shares the same tables across terminals but exposes no reverse lookup.
    const probe = new xterm.Terminal({ cols: 2, rows: 1 });
    const { _core } = probe as unknown as {
      _core: {
        _inputHandler: { selectCharset(designation: string): void };
        _charsetService: { charset?: Charset };
      };
    };
    for (let final = 0x30; final <= 0x7e; final++) {
      const code = String.fromCharCode(final);
      _core._inputHandler.selectCharset('(' + code);
      const table = _core._charsetService.charset;
      if (table) charsetCodes.set(table, code);
    }
    probe.dispose();
  }
  return charsetCodes.get(set) ?? 'B';
}

function designate(set?: Charset, slot = '('): string {
  return set ? '\x1b' + slot + charsetCode(set) : '';
}

// xterm 6 exposes the margins and saved cursor only on the underlying buffer.
type ScreenBuffer = xterm.IBuffer & {
  _buffer?: {
    scrollTop: number;
    scrollBottom: number;
    savedX: number;
    savedY: number;
    savedCurAttrData: { fg: number; bg: number };
    savedCharset?: Charset;
    tabs: Record<number, boolean>;
  };
};

function saveCursor({ _buffer, baseY }: ScreenBuffer) {
  if (!_buffer) return '';
  return `\x1b[${Math.max(0, _buffer.savedY - baseY) + 1};${_buffer.savedX + 1}H\x1b7`;
}

function tabStops({ _buffer }: ScreenBuffer, cols: number) {
  if (!_buffer) return '';
  const stops = Object.keys(_buffer.tabs)
    .map(Number)
    .filter((x) => x < cols);
  if (stops.length === Math.ceil(cols / 8) && stops.every((x, i) => x === i * 8)) return '';
  return '\x1b[3g' + stops.map((x) => `\x1b[${x + 1}G\x1bH`).join('');
}

function scrollRegion({ _buffer }: ScreenBuffer, rows: number) {
  const top = _buffer?.scrollTop ?? 0;
  const bottom = _buffer?.scrollBottom ?? rows - 1;
  return top || bottom !== rows - 1 ? `\x1b[${top + 1};${bottom + 1}r` : '';
}

class TerminalScreen {
  private readonly terminal: xterm.Terminal;
  private readonly printed: number[] = [];
  private readonly printedRows = new Set<number>();
  private readonly pages?: HistoryPages;
  private readonly replies?: ScreenReplies;

  constructor(cols: number, rows: number, pages?: HistoryPages, limit = 0) {
    this.pages = pages;
    this.terminal = new xterm.Terminal({
      cols,
      rows,
      scrollback: pages ? SCREEN_SCROLLBACK : 0,
      cursorBlink: true,
      allowProposedApi: true,
    });
    this.terminal.loadAddon(new UnicodeGraphemesAddon());
    pages?.follow(this.terminal, limit, (count) => this.serializeRows(this.terminal.cols, count));
    if (pages) {
      boundLinkMarkers(this.terminal);
      this.replies = new ScreenReplies(this.terminal);
      this.trackPrintedRows();
    } else this.terminal.parser.registerOscHandler(8, () => true);
  }

  private trackPrintedRows() {
    // xterm refreshes the cursor row even for a bell or a title change.
    const { _inputHandler } = (
      this.terminal as unknown as {
        _core: { _inputHandler: { print(data: Uint32Array, start: number, end: number): void } };
      }
    )._core;
    const print = _inputHandler.print.bind(_inputHandler);
    _inputHandler.print = (data, start, end) => {
      const buffer = this.terminal.buffer.active;
      if (buffer.type !== 'alternate') return print(data, start, end);
      const first = buffer.cursorY;
      print(data, start, end);
      while (start < end && data[start] === 0x20) start++;
      if (start === end) return;
      for (let row = first; row <= buffer.cursorY; row++) this.printedRows.add(row);
    };
  }

  liveScreen(): LiveScreen | 'redrawing' | null {
    const buffer = this.terminal.buffer.active;
    if (this.terminal.modes.synchronizedOutputMode) return 'redrawing';
    if (buffer.type !== 'alternate') return null;
    const { cursorX, cursorY } = buffer;
    const lines: string[] = [];
    const highlighted: number[] = [];
    const rowBackground: number[] = [];
    for (let row = 0; row < this.terminal.rows; row++) {
      const line = buffer.getLine(buffer.baseY + row);
      const text = line?.translateToString(true, 0, this.terminal.cols) ?? '';
      lines.push(text);
      const first = text.search(/\S/);
      const marker = first >= 0 ? line?.getCell(first) : undefined;
      const left = line?.getCell(0);
      if (left?.isBgRGB()) {
        const right = line?.getCell(this.terminal.cols - 1);
        if (right?.isBgRGB() && left.getBgColor() === right.getBgColor())
          rowBackground[row] = left.getBgColor();
      }
      if (
        marker?.isInverse() ||
        (marker?.isBold() &&
          marker.isFgRGB() &&
          marker.isBgRGB() &&
          left?.isBgRGB() &&
          marker.getBgColor() !== left.getBgColor())
      )
        highlighted.push(row);
    }
    return {
      lines,
      cursorX,
      cursorY,
      highlighted,
      rowBackground,
      printed: this.printed.slice(0, lines.length),
    };
  }

  private serializeRows(width: number, count?: number, alternate = false): string {
    // xterm keeps hidden cells on the alternate screen after a shrink.
    const buffers = this.terminal.buffer;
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
              if (actual)
                return this.pages ? linkCell(this.terminal, actual, getCell, col) : actual;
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
        // The scratch terminal fits the whole page. Its blank rows never
        // inherit the background color from scrolling.
        ...(count && { rows: { value: count + 1 } }),
        buffer: {
          value: {
            normal: padded(alternate ? buffers.alternate : buffers.normal),
            active: buffers.active,
          },
        },
      }),
    );
    return serializer.serialize(
      count
        ? {
            range: { start: 0, end: count - 1 },
            excludeAltBuffer: true,
            excludeModes: true,
          }
        : {
            excludeAltBuffer: true,
            excludeModes: !alternate && buffers.active.type === 'alternate',
          },
    );
  }

  // The serializer ends each range with the current pen. An empty cell gives
  // us just the style, including colors that appear nowhere on screen.
  private serializeCell(
    line?: xterm.IBufferLine,
    column = 0,
    pen?: { fg: number; bg: number },
  ): string {
    const normal = Object.create(this.terminal.buffer.active, {
      getLine: {
        value: () => ({
          getCell: (_: number, cell?: xterm.IBufferCell) => {
            if (!line) return this.terminal.buffer.active.getNullCell();
            const value = line.getCell(column, cell);
            if (value && !value.getChars()) value.getChars = () => ' ';
            return this.pages && value ? linkCell(this.terminal, value, () => undefined, 0) : value;
          },
        }),
      },
    });
    const serializer = new SerializeAddon();
    serializer.activate(
      Object.create(this.terminal, {
        cols: { value: 1 },
        buffer: { value: { normal } },
        ...(pen && { _core: { value: { _inputHandler: { _curAttrData: pen } } } }),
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

  private savedStyle({ _buffer }: ScreenBuffer) {
    if (!this.pages || !_buffer) return '\x1b[0m';
    return (
      this.serializeCell(undefined, 0, _buffer.savedCurAttrData) + designate(_buffer.savedCharset)
    );
  }

  write(data: string, done: () => void, end?: number): void {
    this.terminal.write(data, () => {
      if (end !== undefined) {
        for (const row of this.printedRows) this.printed[row] = end;
        this.printedRows.clear();
        this.replies?.finishWrite(end);
      }
      done();
    });
  }

  // Queue both operations with writes so that later output cannot change an earlier snapshot.
  resize(cols: number, rows: number): void {
    const term = this.terminal;
    term.write('', () => {
      // Reflow can evict rows before the resize event archives them. Allow
      // one unused column per row when a wide character wraps.
      const reserve = term.buffer.normal.length * Math.ceil(term.cols / Math.max(1, cols - 1));
      const grow = this.pages && reserve > SCREEN_SCROLLBACK;
      if (grow) term.options.scrollback = reserve;
      term.resize(cols, rows);
      if (grow) term.options.scrollback = SCREEN_SCROLLBACK;
    });
  }

  serialize(parsed = 0): Promise<{
    width: number;
    content: string;
    cursor: string;
    older?: string;
    expandAt?: number;
    precedingJoinState?: number;
    shiftCharset?: string;
    pendingReplies?: (string | null)[];
  }> {
    return new Promise((resolve) => {
      this.terminal.write('', () => {
        const { cursorX, cursorY, baseY, _buffer } = this.terminal.buffer.active as ScreenBuffer;
        const normal = this.terminal.buffer.active.type === 'normal';
        let column = cursorX;
        let last = '';
        // Only printing the final character restores a pending wrap at the right margin.
        if (cursorX === this.terminal.cols) {
          const line = this.terminal.buffer.active.getLine(baseY + cursorY);
          column--;
          if (normal && !this.pages) last = ' ';
          else if (line) {
            if (line.getCell(column)?.getWidth() === 0) column--;
            last = this.serializeCell(line, column);
          }
        }
        if (normal && !this.pages) {
          const cursor = cursorX || cursorY ? `\x1b[${cursorY + 1};${column + 1}H${last}` : '';
          resolve({ width: this.terminal.cols, content: '', cursor });
          return;
        }
        let saved = '';
        if (
          _buffer &&
          (_buffer.savedX ||
            _buffer.savedY ||
            _buffer.savedCurAttrData.fg ||
            _buffer.savedCurAttrData.bg ||
            _buffer.savedCharset)
        ) {
          saved = saveCursor(this.terminal.buffer.active);
          if (this.pages)
            saved =
              this.savedStyle(this.terminal.buffer.active) +
              saved +
              '\x1b(B' +
              (normal ? this.serializeCell() : '\x1b[0m');
        }
        let width = this.terminal.cols;
        for (let y = 0; y < this.terminal.rows; y++) {
          const line = this.terminal.buffer.active.getLine(baseY + y);
          if (!line) continue;
          const last = line.getCell(line.length - 1);
          width = Math.max(width, line.length + (last?.getWidth() === 2 ? 1 : 0));
        }
        // The serializer ends the normal screen with the current pen color. The
        // alternate screen starts with default colors and sets its own pen at the end.
        // The shell has already reflowed at the new width. Padding its rows to
        // the hidden width of the alternate screen would wrap them twice.
        const separate = this.pages && !normal && width > this.terminal.cols;
        const replies = this.replies?.snapshot(parsed);
        let content =
          (replies?.colors ?? '') + this.serializeRows(separate ? this.terminal.cols : width);
        let expandAt;
        if (!normal) {
          const shell = this.terminal.buffer.normal;
          if (this.pages) {
            // Mode 1049 would overwrite a cursor saved before a mode 47 switch.
            content += this.savedStyle(shell) + saveCursor(shell) + '\x1b(B\x1b[0m';
            content +=
              tabStops(shell, this.terminal.cols) + scrollRegion(shell, this.terminal.rows);
            content += `\x1b[${shell.cursorY + 1};${shell.cursorX + 1}H\x1b[?47h`;
          } else content += this.savedStyle(shell) + '\x1b[?1049h';
          if (separate) expandAt = content.length;
          content += saved + '\x1b[H' + this.serializeRows(width, undefined, true);
        }
        content = content.replace('\x1b[?1004h', '');
        const top = _buffer?.scrollTop ?? 0;
        const region = scrollRegion(this.terminal.buffer.active, this.terminal.rows);
        const row = cursorY - (this.terminal.modes.originMode ? top : 0);
        const { _core } = this.terminal as unknown as {
          _core: {
            coreService: {
              decPrivateModes: {
                cursorStyle?: 'block' | 'underline' | 'bar';
                cursorBlink?: boolean;
              };
            };
            _charsetService: {
              charset?: Charset;
              glevel: number;
              _charsets: (Charset | undefined)[];
            };
            _inputHandler: { _parser: { precedingJoinState: number } };
          };
        };
        const sets = _core._charsetService;
        // ESC 8 restores the active table without changing the table selected by a later shift.
        const selected = sets._charsets[sets.glevel];
        const restored = sets.charset !== selected && sets.charset === _buffer?.savedCharset;
        const charset =
          Array.from('()*+', (prefix, i) => {
            const set = !restored && i === sets.glevel ? sets.charset : sets._charsets[i];
            return designate(set, prefix);
          }).join('') + ['', '\x0e', '\x1bn', '\x1bo'][sets.glevel];
        const { cursorStyle, cursorBlink } = _core.coreService.decPrivateModes;
        let appearance = this.terminal.options.cursorBlink ? '' : '\x1b[?12l';
        if (cursorStyle) {
          const steady = { block: 2, underline: 4, bar: 6 }[cursorStyle];
          appearance += `\x1b[${steady - (cursorBlink ? 1 : 0)} q`;
        }
        resolve({
          width,
          content,
          expandAt,
          cursor:
            (normal ? saved : '') +
            (this.pages ? tabStops(this.terminal.buffer.active, this.terminal.cols) : '') +
            region +
            (this.pages && restored ? charset + '\x1b8' + this.serializeCell() : '') +
            `\x1b[${row + 1};${column + 1}H` +
            last +
            (this.terminal.options.convertEol ? '\x1b[20h' : '') +
            (this.pages ? appearance + (restored ? '' : charset) + activeLink(this.terminal) : ''),
          older: this.pages?.newest,
          precedingJoinState: _core._inputHandler._parser.precedingJoinState,
          // A buffer switch can leave the active table saved only on the other screen.
          shiftCharset: !restored && sets.charset !== selected ? charsetCode(selected) : undefined,
          pendingReplies: replies?.pendingReplies,
        });
      });
    });
  }
}
