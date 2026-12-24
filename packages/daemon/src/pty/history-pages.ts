import { randomUUID } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import type { ResultOf } from '@sessionhub/protocol';
import type xterm from '@xterm/headless';

type Page = ResultOf<'terminals.older'>;
interface StoredPage {
  page: Omit<Page, 'buffer'>;
  data: Uint8Array;
  start: number;
  length: number;
}

function rawBuffer(normal: xterm.IBuffer) {
  return (
    normal as xterm.IBuffer & {
      _buffer: {
        lines: {
          get(index: number): { isWrapped: boolean };
          trimStart(count: number): void;
          set(index: number, line: undefined): void;
        };
        ybase: number;
        ydisp: number;
        savedY: number;
      };
    }
  )._buffer;
}

export const SCREEN_SCROLLBACK = 4096;
const PAGE_ROWS = 128;
const RECENT_ROWS = 64;
const RECENT_LINES = 256;
const RECENT_CELLS = 256 * RECENT_LINES;

/** One immutable chain per process. Reading a page never consumes another pane's cursor. */
export class HistoryPages {
  private readonly pages = new Map<string, StoredPage>();
  private terminal?: xterm.Terminal;
  private recentOffsets = new WeakMap<object, number>();
  private recentRows = 0;
  private nextArchive = 0;
  private position = 0;
  private length = 0;
  newest?: string;

  private clear(): false {
    this.pages.clear();
    this.recentOffsets = new WeakMap();
    this.recentRows = 0;
    this.nextArchive = 0;
    this.length = 0;
    this.newest = undefined;
    return false;
  }

  advance(end: number, limit: number) {
    this.position = end;
    if (this.terminal) {
      const normal = this.terminal.buffer.normal;
      const { lines } = rawBuffer(normal);
      let expired = 0;
      while (
        expired < normal.baseY &&
        (this.recentOffsets.get(lines.get(expired)) ?? this.position) < this.position - limit
      )
        expired++;
      if (expired) this.trim(normal, expired);
    }
    this.expirePages(limit);
  }

  private expirePages(limit: number) {
    for (const [id, { length, start }] of this.pages) {
      if (start >= this.position - limit && this.length <= limit && this.pages.size <= 2048) break;
      this.length -= length;
      this.pages.delete(id);
    }
    if (!this.pages.size) this.newest = undefined;
  }

  private trim(normal: xterm.IBuffer, rows: number) {
    this.recentRows -= rows;
    this.nextArchive = 0;
    // xterm has no public operation to remove just the archived rows.
    // Changing its scrollback option also resets the active scroll region.
    const raw = rawBuffer(normal);
    // trimStart advances the ring index but holds the previous cells until reuse.
    for (let i = 0; i < rows; i++) raw.lines.set(i, undefined);
    raw.lines.trimStart(rows);
    raw.ybase -= rows;
    raw.ydisp = Math.max(0, raw.ydisp - rows);
    raw.savedY = Math.max(0, raw.savedY - rows);
  }

  follow(term: xterm.Terminal, limit: number, serialize: (rows: number) => string) {
    this.terminal = term;
    term.parser.registerEscHandler({ final: 'c' }, () => this.clear());
    for (const prefix of ['', '?']) {
      term.parser.registerCsiHandler({ prefix, final: 'J' }, ([mode]) => {
        if (mode === 3 && term.buffer.active.type === 'normal') this.clear();
        // At the last cell, erase-to-start covers the screen. xterm 6 tries to
        // unwrap a nonexistent next row and stops draining the write queue.
        const { cursorX, cursorY } = term.buffer.active;
        if (mode === 1 && cursorY === term.rows - 1 && cursorX >= term.cols - 1) {
          const core = (
            term as unknown as {
              _core: {
                _inputHandler: {
                  eraseInDisplay(args: { params: number[] }, selective: boolean): boolean;
                };
              };
            }
          )._core;
          return core._inputHandler.eraseInDisplay({ params: [2] }, prefix === '?');
        }
        return false;
      });
    }
    const archive = (reflow = false) => {
      const normal = term.buffer.normal;
      const { lines } = rawBuffer(normal);
      // Reflow preserves the first row of each logical line. New continuations
      // inherit its age even while a full-screen application hides the shell.
      for (let i = this.recentRows; i < normal.baseY; i++) {
        const row = lines.get(i);
        const previous = reflow && i && row.isWrapped ? lines.get(i - 1) : row;
        this.recentOffsets.set(
          row,
          this.recentOffsets.get(row) ?? this.recentOffsets.get(previous) ?? this.position,
        );
      }
      this.recentRows = normal.baseY;
      if (normal.baseY < this.nextArchive) return;
      const recent = Math.max(RECENT_ROWS, RECENT_LINES - term.rows);
      while (normal.baseY >= PAGE_ROWS + recent) {
        let rows = PAGE_ROWS;
        while (rows > PAGE_ROWS / 2 && normal.getLine(rows)?.isWrapped) rows--;
        if (normal.getLine(rows)?.isWrapped) rows = PAGE_ROWS;
        // A wider pane can unwrap many rows into one. Keep recent logical
        // lines when possible, with a cell limit for very long lines.
        const cap = Math.min(SCREEN_SCROLLBACK - 1, rows + Math.ceil(RECENT_CELLS / term.cols));
        if (normal.baseY < cap) {
          let missing = RECENT_LINES;
          for (let y = rows; y < normal.length && missing; y++) {
            if (!lines.get(y).isWrapped) missing--;
          }
          if (missing) {
            this.nextArchive = Math.min(cap, normal.baseY + missing);
            return;
          }
        }
        const buffer = serialize(rows);
        const id = randomUUID();
        // A pooled Buffer can keep a 64 KiB slab alive for a few hundred bytes.
        const data = new Uint8Array(deflateRawSync(buffer, { level: 1 }));
        this.pages.set(id, {
          start: this.recentOffsets.get(lines.get(0)) ?? this.position,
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
        this.expirePages(limit);
        this.trim(normal, rows);
      }
    };
    term.onScroll(() => archive());
    term.onResize(() => {
      this.recentRows = 0;
      this.nextArchive = 0;
      archive(true);
    });
  }

  read(before: string): Page {
    const entry = this.pages.get(before);
    if (!entry) return { buffer: '', rows: 0, cols: 0, expired: true };
    return { ...entry.page, buffer: inflateRawSync(entry.data).toString() };
  }
}
