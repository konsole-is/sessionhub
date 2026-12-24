import type { ResultOf } from '@sessionhub/protocol';
import { Terminal, type IMarker } from '@xterm/xterm';
import { request } from '../../api/bridge.ts';
import { countCellsAsAgents } from './cell-widths.ts';

type Page = ResultOf<'terminals.older'>;
type PageResult = number | 'end' | 'stopped';
export type HistoryNotice = 'expired' | 'failed' | null;

// xterm 6 has no public API to insert parsed lines before the screen. Its
// circular list moves markers on insertion, but selection tracks only trims.
interface Line {
  isWrapped: boolean;
  getTrimmedLength(): number;
  _extendedAttrs: Record<number, { urlId: number } | undefined>;
}
interface NormalBuffer {
  lines: {
    length: number;
    maxLength: number;
    get(y: number): Line;
    splice(start: number, count: number, ...lines: Line[]): void;
  };
  ybase: number;
  savedY: number;
  addMarker(y: number): IMarker;
}
interface Link {
  id?: string;
  uri: string;
}
interface Core {
  _inputHandler: {
    _parser: { precedingJoinState: number };
    selectCharset(designation: string): void;
  };
  _charsetService: { glevel: number; charset?: Record<string, string> };
  _bufferService: { scrollLines(amount: number): void };
  _selectionService: { _model: { isSelectAllActive: boolean; handleTrim(amount: number): void } };
  _oscLinkService: {
    getLinkData(id: number): Link | undefined;
    registerLink(link: Link): number;
    addLineToLink(id: number, y: number): void;
  };
}

const normalBuffer = (term: Terminal) =>
  (term.buffer.normal as unknown as { _buffer: NormalBuffer })._buffer;
const coreOf = (term: Terminal) => (term as unknown as { _core: Core })._core;

export function restoreParserState(term: Terminal, snapshot: ResultOf<'terminals.attach'>) {
  if (snapshot.precedingJoinState !== undefined)
    coreOf(term)._inputHandler._parser.precedingJoinState = snapshot.precedingJoinState;
  if (snapshot.shiftCharset) {
    const { _inputHandler, _charsetService } = coreOf(term);
    const active = _charsetService.charset;
    _inputHandler.selectCharset('()*+'[_charsetService.glevel]! + snapshot.shiftCharset);
    _charsetService.charset = active;
  }
}

// Unwrapping can remove the only marker that keeps an OSC 8 target alive.
function linkTargets(term: Terminal) {
  const targets = new Map<number, Link>();
  const { lines } = normalBuffer(term);
  for (let y = 0; y < lines.length; y++) {
    for (const attr of Object.values(lines.get(y)._extendedAttrs)) {
      if (!attr?.urlId || targets.has(attr.urlId)) continue;
      const data = coreOf(term)._oscLinkService.getLinkData(attr.urlId);
      if (data) targets.set(attr.urlId, data);
    }
  }
  return targets;
}

// OSC 8 IDs are local to a terminal. Several cells can share the same attributes.
function transferLinks(targets: Map<number, Link>, to: Terminal, lines: Line[]) {
  const links = coreOf(to)._oscLinkService;
  const ids = new Map<number, number>();
  const attrs = new Set<{ urlId: number }>();
  for (const [y, line] of lines.entries()) {
    for (const attr of Object.values(line._extendedAttrs)) {
      if (!attr?.urlId) continue;
      const { urlId } = attr;
      if (!ids.has(urlId)) {
        const data = targets.get(urlId);
        ids.set(urlId, data ? links.registerLink(data) : 0);
      }
      links.addLineToLink(ids.get(urlId)!, y);
      attrs.add(attr);
    }
  }
  for (const attr of attrs) attr.urlId = ids.get(attr.urlId)!;
}

async function prepend(term: Terminal, page: Page, current: () => boolean) {
  const { cols, rows, buffer } = page;
  // Keep the scratch cursor below the page. xterm normally leaves the cursor
  // line untouched on resize, and the final rows of the page can be blank.
  const scratch = new Terminal({
    cols,
    rows: rows + 1,
    allowProposedApi: true,
    scrollback: Math.min(normalBuffer(term).lines.maxLength - term.rows, cols * rows),
  });
  countCellsAsAgents(scratch);
  try {
    await new Promise<void>((resolve) => scratch.write(buffer + `\x1b[${rows + 1};1H`, resolve));
    if (!current()) return false;
    const targets = linkTargets(scratch);
    scratch.resize(term.cols, scratch.rows);
    const source = scratch.buffer.normal;
    const end = source.baseY + source.cursorY;
    const destination = normalBuffer(term);
    const { lines } = destination;
    const count = Math.min(end, lines.maxLength - lines.length);
    if (count <= 0) return false;
    const parsed = normalBuffer(scratch).lines;
    const insert = Array.from({ length: count }, (_, i) => parsed.get(end - count + i));
    if (page.continues) lines.get(0).isWrapped = true;
    const core = coreOf(term);
    const selection = core._selectionService._model;
    if (selection.isSelectAllActive) term.selectLines(0, lines.length - 1);
    lines.splice(0, 0, ...insert);
    destination.ybase += count;
    destination.savedY += count;
    selection.handleTrim(-count);
    if (targets.size) transferLinks(targets, term, insert);
    // Notify the scrollbar too. Assigning ydisp alone leaves it at the old position.
    core._bufferService.scrollLines(count);
    term.refresh(0, term.rows - 1);
    return true;
  } finally {
    scratch.dispose();
  }
}

function wrappedColumns(term: Terminal, row: number): number {
  const { cols, buffer } = term;
  const last = buffer.normal.getLine(row)?.getCell(cols - 1);
  if (last?.getWidth() !== 1 || last.getChars()) return cols;
  // xterm skips the empty final cell when a two-cell character wraps to the next row.
  const next = buffer.normal.getLine(row + 1)?.getCell(0);
  return next?.getWidth() === 2 ? cols - 1 : cols;
}

/** Shares one read between scrolling and message jumps. Dispose on exit or detach. */
export function openScrollback(
  term: Terminal,
  terminalId: string,
  older: string,
  first: IMarker,
  notify: (value: HistoryNotice) => void,
) {
  const normal = normalBuffer(term);
  const joins = new Set<IMarker>();
  let before: string | undefined = older;
  let reading: Promise<PageResult> | undefined;
  let previous = term.buffer.normal.viewportY;
  let moving = false;
  let shown: HistoryNotice = null;
  const notice = (value: HistoryNotice) => {
    if (shown !== value) notify(value);
    shown = value;
  };
  const sameHistory = () => !first.isDisposed && normalBuffer(term) === normal;
  const current = () =>
    !!before &&
    sameHistory() &&
    term.buffer.active.type === 'normal' &&
    normal.lines.length < normal.lines.maxLength;

  async function read(cursor: string): Promise<PageResult> {
    try {
      const page = await request('terminals.older', { terminalId, before: cursor });
      if (!current()) return 'end';
      if (page.expired) {
        before = undefined;
        notice('expired');
        return 'end';
      }
      if (!page.rows || !(await prepend(term, page, current)) || !before) return 'end';
      const added = first.line;
      if (
        page.continues &&
        first.line > 0 &&
        normal.lines.get(first.line - 1).getTrimmedLength() < term.cols
      ) {
        const join = first;
        joins.add(join);
        join.onDispose(() => joins.delete(join));
      } else first.dispose();
      first = normal.addMarker(0);
      // When only a page's tail fits, a later reflow must not skip the rest.
      before = normal.lines.length === normal.lines.maxLength ? undefined : page.older;
      notice(null);
      return added;
    } catch {
      if (current()) notice('failed');
      return 'stopped';
    } finally {
      reading = undefined;
    }
  }
  async function load(): Promise<PageResult> {
    if (!before || !current()) return 'end';
    const result = await (reading ??= read(before));
    // At the end of history a jump can use an earlier match only if those rows still exist.
    return sameHistory() ? result : 'stopped';
  }
  const scroll = term.onScroll((position) => {
    const upward = position < previous;
    previous = position;
    if (shown && position === term.buffer.active.baseY) notice(null);
    if (upward && !moving && position <= term.rows && position < term.buffer.active.baseY)
      void load();
  });
  const resize = term.onResize(() => {
    previous = term.buffer.normal.viewportY;
  });
  return {
    load,
    show(line: number) {
      moving = true;
      term.scrollToLine(line);
      moving = false;
    },
    fit(fit: () => void) {
      // Copy joins these rows, but reflow would turn unused cells at the end
      // of the older page into spaces in the middle of the line.
      const resize = () => {
        for (const join of joins) normal.lines.get(join.line).isWrapped = false;
        try {
          fit();
        } finally {
          for (const join of joins) normal.lines.get(join.line).isWrapped = true;
        }
      };
      const view = term.buffer.active;
      if (view.type === 'alternate' || view.viewportY === view.baseY) return resize();
      // Only a marker on the first row of a logical line survives unwrapping.
      let start = view.viewportY;
      let offset = 0;
      while (start && view.getLine(start)?.isWrapped) {
        start--;
        offset += wrappedColumns(term, start);
      }
      const marker = normalBuffer(term).addMarker(start);
      moving = true;
      try {
        resize();
        if (marker.isDisposed) return;
        let line = marker.line;
        while (offset > 0 && view.getLine(line + 1)?.isWrapped) {
          const columns = wrappedColumns(term, line);
          if (offset < columns) break;
          offset -= columns;
          line++;
        }
        coreOf(term)._bufferService.scrollLines(line - view.viewportY);
      } finally {
        marker.dispose();
        moving = false;
      }
    },
    dispose() {
      before = undefined;
      for (const join of joins) join.dispose();
      scroll.dispose();
      resize.dispose();
      first.dispose();
    },
  };
}
