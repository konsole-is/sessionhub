import { promisify } from 'node:util';
import { deflateRaw, inflateRawSync } from 'node:zlib';

const compress = promisify(deflateRaw);
const blockSize = 64 * 1024;
const pageSize = 96 * 1024;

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

/**
 * Keeps the newest output of a terminal up to a size limit, so that a client
 * that attaches later can redraw the screen.
 */
export class Scrollback {
  private blocks: Block[] = [];
  private cut = 0;
  private firstWrite = 0;
  private size = 0;
  private packing?: Promise<number>;
  private readonly modes = new Map<string, number>();
  private partial = '';
  /** The length of all the output so far, also the part that the limit dropped. */
  end = 0;
  private readonly limit: number;

  constructor(limit = 2_000_000) {
    this.limit = limit;
  }

  append(data: string): void {
    if (!data) return;
    this.end += data.length;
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
      this.rememberModes(text.slice(this.cut, end));
      this.size -= end - this.cut;
      this.cut = end;
      if (end === text.length) {
        this.blocks.shift();
        this.firstWrite = this.cut = 0;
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
      if (typeof block.data !== 'string' || (block === this.blocks[0] && this.cut)) continue;
      const text = block.data;
      // UTF-16 also preserves a surrogate pair split across separate pty writes.
      const packed = await compress(Buffer.from(text, 'utf16le'), { level: 1 }).catch(() => null);
      if (!packed || packed.length >= text.length || !this.blocks.includes(block)) continue;
      if (block === this.blocks[0] && this.cut) continue;
      // zlib can return a short view of a much larger output buffer.
      block.data = Buffer.from(packed);
      saved += text.length - packed.length;
    }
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

  private prefix(): string {
    return Array.from(this.modes.values(), (mode) => `\x1b[?${mode}h`).join('') + this.partial;
  }

  /** Restores the screen and input modes for a new client without advancing the output offset. */
  replay(): string {
    return this.prefix() + this.text();
  }

  /** Freeze the cut and block references before any more output can arrive. */
  pages(): IterableIterator<string> {
    return replayPages(
      this.prefix(),
      this.blocks.map((block) => block.data),
      this.cut,
    );
  }

  text(): string {
    return this.blocks.map((block, i) => unpack(block.data).slice(i === 0 ? this.cut : 0)).join('');
  }

  /** The last lines of output without escape sequences, for checks on the screen. */
  tail(lines: number): string {
    const recent: string[] = [];
    let found = 0;
    for (let i = this.blocks.length - 1; i >= 0; i--) {
      const text = unpack(this.blocks[i]!.data).slice(i === 0 ? this.cut : 0);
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
const partialMode = /\x1b(?:\[(?:\?[0-9;]*)?)?$/;
