import { randomUUID } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import type { ResultOf } from '@sessionhub/protocol';
import type xterm from '@xterm/headless';

type Page = ResultOf<'terminals.older'>;
interface StoredPage {
  page: Omit<Page, 'buffer'>;
  data: Buffer;
  start: number;
  length: number;
}

const PAGE_ROWS = 128;
const RECENT_ROWS = 64;

/** One immutable chain per process. Reading a page never consumes another pane's cursor. */
export class HistoryPages {
  private readonly pages = new Map<string, StoredPage>();
  private position = 0;
  private length = 0;
  newest?: string;

  private clear(): false {
    this.pages.clear();
    this.length = 0;
    this.newest = undefined;
    return false;
  }

  advance(length: number, limit: number) {
    this.position += length;
    for (const [id, { length, start }] of this.pages) {
      if (start >= this.position - limit && this.length <= limit && this.pages.size <= 2048) break;
      this.length -= length;
      this.pages.delete(id);
    }
    if (!this.pages.size) this.newest = undefined;
  }

  follow(term: xterm.Terminal, limit: number, serialize: (rows: number) => string) {
    term.parser.registerEscHandler({ final: 'c' }, () => this.clear());
    term.parser.registerCsiHandler({ final: 'J' }, ([mode]) => {
      if (mode === 3 && term.buffer.active.type === 'normal') this.clear();
      return false;
    });
    const archive = () => {
      const normal = term.buffer.normal;
      // Wrapped rows can collapse to just a handful of lines when a narrow pane widens.
      const recent = Math.max(RECENT_ROWS, Math.ceil((120 * RECENT_ROWS) / term.cols));
      while (normal.baseY >= PAGE_ROWS + recent) {
        let rows = PAGE_ROWS;
        while (rows > PAGE_ROWS / 2 && normal.getLine(rows)?.isWrapped) rows--;
        if (normal.getLine(rows)?.isWrapped) rows = PAGE_ROWS;
        const buffer = serialize(rows);
        const id = randomUUID();
        // The serializer concatenates one character per cell. Keeping that string
        // can retain an entire tree of partial strings for each page.
        const data = Buffer.from(deflateRawSync(buffer, { level: 1 }));
        this.pages.set(id, {
          start: this.position,
          length: buffer.length,
          data,
          page: {
            rows,
            cols: term.cols,
            older: this.newest,
            continues: normal.getLine(rows)?.isWrapped,
          },
        });
        this.newest = id;
        this.length += buffer.length;
        this.advance(0, limit);
        // xterm has no public operation to remove just the archived rows.
        // Changing its scrollback option also resets the active scroll region.
        const raw = (
          normal as xterm.IBuffer & {
            _buffer: {
              lines: { trimStart(count: number): void; set(index: number, line: undefined): void };
              ybase: number;
              ydisp: number;
              savedY: number;
            };
          }
        )._buffer;
        // trimStart advances the ring index but holds the previous cells until reuse.
        for (let i = 0; i < rows; i++) raw.lines.set(i, undefined);
        raw.lines.trimStart(rows);
        raw.ybase -= rows;
        raw.ydisp = Math.max(0, raw.ydisp - rows);
        raw.savedY = Math.max(0, raw.savedY - rows);
      }
    };
    term.onScroll(archive);
    term.onResize(archive);
  }

  read(before: string): Page {
    const entry = this.pages.get(before);
    if (!entry) return { buffer: '', rows: 0, cols: 0, expired: true };
    return { ...entry.page, buffer: inflateRawSync(entry.data).toString() };
  }
}
