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

const PAGE_ROWS = 128;
const RECENT_ROWS = 64;

/** One immutable chain per process. Reading a page never consumes another pane's cursor. */
export class HistoryPages {
  private readonly pages = new Map<string, StoredPage>();
  private terminal?: xterm.Terminal;
  private readonly recentOffsets: number[] = [];
  private position = 0;
  private length = 0;
  newest?: string;

  private clear(): false {
    this.pages.clear();
    this.recentOffsets.length = 0;
    this.length = 0;
    this.newest = undefined;
    return false;
  }

  advance(length: number, limit: number) {
    this.position += length;
    if (length && this.terminal) {
      const normal = this.terminal.buffer.normal;
      let expired = 0;
      while (expired < normal.baseY && this.recentOffsets[expired]! < this.position - limit)
        expired++;
      if (expired) this.trim(normal, expired);
    }
    for (const [id, { length, start }] of this.pages) {
      if (start >= this.position - limit && this.length <= limit && this.pages.size <= 2048) break;
      this.length -= length;
      this.pages.delete(id);
    }
    if (!this.pages.size) this.newest = undefined;
  }

  private trim(normal: xterm.IBuffer, rows: number) {
    this.recentOffsets.splice(0, rows);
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
    const archive = () => {
      const normal = term.buffer.normal;
      // A full-screen program can outlive the history limit without scrolling the shell.
      while (this.recentOffsets.length < normal.baseY) this.recentOffsets.push(this.position);
      this.recentOffsets.length = normal.baseY;
      // Wrapped rows can collapse to just a handful of lines when a narrow pane widens.
      const recent = Math.max(
        RECENT_ROWS,
        PAGE_ROWS - term.rows,
        Math.ceil((120 * RECENT_ROWS) / term.cols),
      );
      while (normal.baseY >= PAGE_ROWS + recent) {
        let rows = PAGE_ROWS;
        while (rows > PAGE_ROWS / 2 && normal.getLine(rows)?.isWrapped) rows--;
        if (normal.getLine(rows)?.isWrapped) rows = PAGE_ROWS;
        const buffer = serialize(rows);
        const id = randomUUID();
        // A pooled Buffer can keep a 64 KiB slab alive for a few hundred bytes.
        const data = new Uint8Array(deflateRawSync(buffer, { level: 1 }));
        this.pages.set(id, {
          start: this.recentOffsets[0]!,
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
        this.trim(normal, rows);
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
