import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import type { ThemedToken } from 'shiki';
import type { DiffLineKind, LineNote, Thread } from '@sessionhub/protocol';
import { plural } from '../../components/format.ts';
import type { Row } from './rows.ts';
import { useTokens } from './highlight.ts';
import { BLOCK, useCodeWindow } from './useCodeWindow.ts';
import { ThreadBlock } from './ThreadBlock.tsx';
import { noThreads, type CommentKind } from './threads.ts';
import styles from './Changes.module.css';

export interface LineRange {
  from: number;
  to: number;
}

interface CodeViewProps {
  rows: Row[];
  visible?: boolean;
  /** Keep a requested line mounted until its owner scrolls to it. */
  targetLine?: number;
  /** The new file for syntax highlighting. */
  source?: { content: string | null; path: string };
  threads: Thread[];
  notes?: LineNote[];
  /** Inclusive ranges that no test ran. Only added lines get a mark on their new number. */
  uncovered?: Array<[number, number]> | null;
  selection: LineRange | null;
  onSelect: (range: LineRange | null) => void;
  onExpandGap?: (from: number, to: number) => void;
  /** The form for a new comment, shown under the selection. */
  composer: ReactNode;
  focusedThread: number | null;
  /**
   * More blocks under a line of the new file, after its threads. Return null for a line without
   * any, so that the line keeps its render.
   */
  lineExtras?: (line: number) => ReactNode;
  /** The kind of comment that each commented line of the new file has, for its bar. */
  marks?: ReadonlyMap<number, CommentKind>;
}

const noNotes: LineNote[] = [];

function TextBlock({ index, text }: { index: number; text: string }) {
  return (
    <tr data-row={index} data-text-block>
      <td colSpan={3} />
      <td className={styles.text}>{text || ' '}</td>
    </tr>
  );
}

function Code({ text, tokens }: { text: string; tokens: ThemedToken[] | undefined }) {
  if (!tokens) return <>{text || ' '}</>;
  return (
    <>
      {tokens.map((token, index) => (
        <span key={index} style={{ color: token.color }}>
          {token.content}
        </span>
      ))}
    </>
  );
}

const inRanges = (line: number, ranges: Array<[number, number]>) =>
  ranges.some(([from, to]) => line >= from && line <= to);

interface CodeLineProps {
  index: number;
  tabStop: boolean;
  visible: boolean;
  compact: boolean;
  type: DiffLineKind;
  oldNo: number | null;
  newNo: number | null;
  text: string;
  tokens: ThemedToken[] | undefined;
  selected: boolean;
  uncovered: boolean;
  mark: CommentKind | undefined;
  note: string | undefined;
  threads: Thread[];
  focusedThread: number | null;
  extras: ReactNode;
  composer: ReactNode;
  onSelectLine: (line: number, extend: boolean) => void;
  onPressLine: (line: number, extend: boolean) => void;
  onEnterLine: (line: number) => void;
}

/** A press of the main button, which starts a drag. The others keep their own meaning. */
const isMainPress = (event: PointerEvent | MouseEvent) => event.button === 0;

/** Keeps the browser from selecting text while the press drags over lines. */
const keepTextUnselected = (event: MouseEvent) => {
  if (isMainPress(event)) event.preventDefault();
};

/** One line with its note, its threads and the new-comment form. A line without threads takes only values, so a data update that leaves it as it was does not re-render it. */
const CodeLine = memo(function CodeLine({
  index,
  tabStop,
  visible,
  compact,
  type,
  oldNo,
  newNo,
  text,
  tokens,
  selected,
  uncovered,
  mark,
  note,
  threads,
  focusedThread,
  extras,
  composer,
  onSelectLine,
  onPressLine,
  onEnterLine,
}: CodeLineProps) {
  const line = type === 'del' ? null : newNo;
  const classes = [styles.line, styles[type], selected ? styles.selected : '']
    .filter(Boolean)
    .join(' ');
  return (
    <>
      {visible && compact && <TextBlock index={index} text={text} />}
      {visible && !compact && (
        <tr
          data-row={index}
          className={classes}
          data-line={line ?? undefined}
          data-comment-kind={mark}
          onPointerEnter={line !== null ? () => onEnterLine(line) : undefined}
        >
          <td className={styles.number}>{oldNo ?? ''}</td>
          <td className={styles.number}>
            {line !== null ? (
              <button
                type="button"
                data-line-button
                className={uncovered ? styles.uncovered : undefined}
                title={uncovered ? 'Test coverage: No test ran this line.' : undefined}
                tabIndex={tabStop ? 0 : -1}
                aria-label={`Select line ${line}`}
                aria-pressed={selected}
                onPointerDown={(event) => {
                  if (isMainPress(event)) onPressLine(line, event.shiftKey);
                }}
                onMouseDown={keepTextUnselected}
                // A click from the mouse is a press and a release, which the drag already
                // handles. A click with no pointer behind it comes from Enter or Space.
                onClick={(event) => {
                  if (event.detail === 0) onSelectLine(line, event.shiftKey);
                }}
              >
                {line}
              </button>
            ) : null}
          </td>
          <td
            className={styles.marker}
            onPointerDown={
              line !== null
                ? (event) => {
                    if (isMainPress(event)) onPressLine(line, event.shiftKey);
                  }
                : undefined
            }
            onMouseDown={line !== null ? keepTextUnselected : undefined}
          >
            {type === 'add' ? '+' : type === 'del' ? '-' : ''}
          </td>
          <td className={styles.text}>
            <Code text={text} tokens={tokens} />
          </td>
        </tr>
      )}
      {visible && note && (
        <tr className={styles.noteRow}>
          <td colSpan={3} />
          <td>
            <div className={styles.note}>{note}</div>
          </td>
        </tr>
      )}
      {threads.map((thread) => (
        <tr key={`thread-${thread.id}`} className={styles.threadRow}>
          <td colSpan={3} />
          <td>
            <ThreadBlock thread={thread} focused={thread.id === focusedThread} />
          </td>
        </tr>
      ))}
      {extras && (
        <tr className={styles.threadRow}>
          <td colSpan={3} />
          <td>{extras}</td>
        </tr>
      )}
      {composer && (
        <tr className={styles.threadRow}>
          <td colSpan={3} />
          <td>
            {/* A part of its own that takes the focus itself, so Shift and an arrow reach it
                without entering its text box, where they stop. */}
            <div
              data-part
              data-part-self
              tabIndex={-1}
              role="group"
              aria-label="Comment on the selected lines"
            >
              {composer}
            </div>
          </td>
        </tr>
      )}
    </>
  );
});

// The line numbers and the gaps, which the arrow keys walk as one list.
const lineItems = '[data-line-button], [data-gap-button]:not(:disabled)';

// Page Down and Page Up step by the lines that fit the scroller, or by this many when the
// sizes are not known.
const PAGE_LINES = 20;

const itemLine = (row: Row) =>
  row.kind === 'gap' ? row.from : row.type === 'del' ? null : row.newNo;
const selectable = (row: Row, canExpand: boolean) =>
  row.kind === 'gap' ? canExpand : itemLine(row) !== null;

/**
 * Lines of code with line numbers. A click on a line number selects lines to comment on, Shift
 * extends the selection, and a drag down the numbers or the plus and minus column selects every
 * line it passes. The comment form shows under the last line once the drag ends.
 * From the keyboard, the line numbers and the gaps are one Tab stop: Down, Up, Home and End
 * move between them, Page Down and Page Up by the lines that fit the scroller. Enter selects a
 * line, Shift and Enter extend the selection to it, and Enter on a gap shows its lines. After
 * Enter the focus stays on the line, also when the comment form focuses itself as it mounts.
 */
export function CodeView({
  rows,
  visible = true,
  targetLine,
  source,
  threads,
  notes = noNotes,
  uncovered,
  selection,
  onSelect,
  onExpandGap,
  composer,
  focusedThread,
  lineExtras,
  marks,
}: CodeViewProps) {
  const threadsAt = useMemo(() => {
    const byLine = new Map<number, Thread[]>();
    for (const thread of threads) {
      if (thread.toLine === null) continue;
      byLine.set(thread.toLine, [...(byLine.get(thread.toLine) ?? []), thread]);
    }
    return byLine;
  }, [threads]);
  const notesAt = useMemo(() => new Map(notes.map((note) => [note.line, note.text])), [notes]);
  const table = useRef<HTMLTableElement>(null);
  const range = useCodeWindow(table, rows.length, visible);
  const [last, setLast] = useState<{ line: number; index: number } | null>(null);
  const hasExpand = !!onExpandGap;
  const firstItem = useMemo(
    () => rows.findIndex((row) => selectable(row, hasExpand)),
    [rows, hasExpand],
  );
  const stop = useMemo(() => {
    if (!last) return firstItem;
    const matches = (row: Row) => selectable(row, hasExpand) && itemLine(row) === last.line;
    const previous = rows[last.index];
    if (previous && matches(previous)) return last.index;
    const moved = rows.findIndex(matches);
    return moved < 0 ? firstItem : moved;
  }, [rows, hasExpand, firstItem, last]);
  const setStop = (index: number) => {
    const line = itemLine(rows[index]!);
    if (line !== null && (last?.line !== line || last.index !== index)) setLast({ line, index });
  };
  const pending = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (pending.current === null) return;
    const row = table.current?.querySelector(`tr[data-row="${pending.current}"]`);
    pending.current = null;
    row?.querySelector<HTMLElement>(lineItems)?.focus();
  });
  const onLineKey = (event: KeyboardEvent<HTMLTableElement>) => {
    if (event.defaultPrevented || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey)
      return;
    const target = event.target as HTMLElement;
    if (!target.matches(lineItems)) return;
    const row = target.closest('tr')!;
    const index = Number(row.dataset.row);
    const height = target.closest<HTMLElement>('[data-main-scroller]')?.clientHeight ?? 0;
    const page =
      row.offsetHeight && height ? Math.max(1, Math.floor(height / row.offsetHeight)) : PAGE_LINES;
    const steps: Record<string, number> = {
      ArrowDown: 1,
      ArrowUp: -1,
      PageDown: page,
      PageUp: -page,
      End: rows.length,
      Home: -rows.length,
    };
    if (!Object.hasOwn(steps, event.key)) return;
    event.preventDefault();
    let remaining = steps[event.key]!;
    let next = index;
    const direction = Math.sign(remaining);
    // The mounted buttons are only a window into the keyboard's list.
    for (let i = index + direction; remaining && rows[i]; i += direction) {
      const row = rows[i]!;
      if (!selectable(row, hasExpand)) continue;
      next = i;
      remaining -= direction;
    }
    if (next === index) return;
    pending.current = next;
    setStop(next);
  };

  // Read through a ref, so that a new selection does not re-render every line.
  const current = useRef({ selection, onSelect });
  useEffect(() => {
    current.current = { selection, onSelect };
  });
  const select = useCallback((line: number, extend: boolean) => {
    const { selection, onSelect } = current.current;
    if (extend && selection)
      onSelect({ from: Math.min(selection.from, line), to: Math.max(selection.to, line) });
    else if (selection && selection.from === line && selection.to === line) onSelect(null);
    else onSelect({ from: line, to: line });
  }, []);
  // The line number that Enter selected from, which keeps the focus over the comment form.
  const keyed = useRef<HTMLElement | null>(null);
  const selectByKey = useCallback(
    (line: number, extend: boolean) => {
      keyed.current = document.activeElement as HTMLElement | null;
      select(line, extend);
    },
    [select],
  );
  useEffect(() => {
    const line = keyed.current;
    keyed.current = null;
    if (line?.isConnected) line.focus();
  }, [selection]);

  // The first line of a gap that Enter showed, which takes the focus from the gap's button
  // once its lines render. A file that still loads can render the gap again first.
  const shown = useRef<number | null>(null);
  const expand = (event: MouseEvent, from: number, to: number) => {
    if (event.currentTarget === document.activeElement) shown.current = from;
    onExpandGap?.(from, to);
  };
  useEffect(() => {
    const from = shown.current;
    if (from === null) return;
    const first = table.current?.querySelector<HTMLElement>(
      `tr[data-line="${from}"] [data-line-button]`,
    );
    // The removed button left the focus on the body. Anywhere else, the user moved it.
    if (first && document.activeElement === document.body) first.focus();
    if (first || !rows.some((row) => row.kind === 'gap' && row.from === from)) shown.current = null;
  }, [rows]);

  // The line where a drag started, and whether it reached another line. A drag that stays on
  // its line is a click.
  const drag = useRef<{ anchor: number; extend: boolean; moved: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);
  const press = useCallback((line: number, extend: boolean) => {
    drag.current = { anchor: line, extend, moved: false };
    setDragging(true);
  }, []);
  const enter = useCallback((line: number) => {
    const active = drag.current;
    if (!active || (!active.moved && line === active.anchor)) return;
    active.moved = true;
    current.current.onSelect({
      from: Math.min(active.anchor, line),
      to: Math.max(active.anchor, line),
    });
  }, []);
  useEffect(() => {
    if (!dragging) return;
    const end = () => {
      const active = drag.current;
      drag.current = null;
      setDragging(false);
      return active;
    };
    const release = () => {
      const active = end();
      if (active && !active.moved) select(active.anchor, active.extend);
    };
    // A cancelled press is no click, so it keeps the lines that the drag selected so far.
    const cancel = () => void end();
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', cancel);
    return () => {
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', cancel);
    };
  }, [dragging, select]);

  const blocks = useMemo(() => {
    const parts: Array<{ from: number; to: number; text?: string; extras?: ReactNode }> = [];
    let text: string[] = [];
    function flush(end: number) {
      if (!text.length) return;
      parts.push({ from: end - text.length, to: end - 1, text: text.join('\n') });
      text = [];
    }
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!;
      const line = row.kind === 'line' && row.type !== 'del' ? row.newNo : null;
      const extras = line !== null ? lineExtras?.(line) : null;
      const hasDraft = line !== null && (threadsAt.has(line) || !!extras || line === selection?.to);
      if (!visible && !hasDraft) continue;
      if (
        row.kind === 'gap' ||
        i === firstItem ||
        hasDraft ||
        (line !== null && notesAt.has(line))
      ) {
        flush(i);
        parts.push({ from: i, to: i, extras });
      } else {
        text.push(row.text || ' ');
        if ((i + 1) % BLOCK === 0) flush(i + 1);
      }
    }
    flush(rows.length);
    return parts;
  }, [rows, threadsAt, notesAt, lineExtras, firstItem, visible, selection?.to]);
  const target = useMemo(
    () =>
      targetLine === undefined
        ? -1
        : rows.findIndex(
            (row) => row.kind === 'line' && row.type !== 'del' && row.newNo === targetLine,
          ),
    [targetLine, rows],
  );
  const kept = [stop, range.anchor, range.focus, target, firstItem];
  const items: Array<{ index: number; extras?: ReactNode; text?: string; compact: boolean }> = [];
  const requested: number[] = [];
  for (const block of blocks) {
    const { from, to, extras, text } = block;
    const compact =
      (to < range.first || from > range.last) &&
      !kept.some((index) => index >= from && index <= to);
    if (compact && text !== undefined) {
      items.push({ index: from, text, compact });
      continue;
    }
    for (let i = from; i <= to; i++) {
      const row = rows[i]!;
      if (!compact && row.kind === 'line' && row.type !== 'del' && row.newNo !== null)
        requested.push(row.newNo);
      items.push({ index: i, extras, compact });
    }
  }
  const tokens = useTokens(
    visible ? (source?.content ?? null) : null,
    source?.path ?? '',
    requested,
  );

  return (
    <table
      ref={table}
      className={dragging ? `${styles.code} ${styles.dragging}` : styles.code}
      data-part
      onKeyDownCapture={onLineKey}
      onFocusCapture={(event) => {
        if (event.target.matches(lineItems))
          setStop(Number(event.target.closest('tr')!.dataset.row));
      }}
    >
      {/* A fixed table takes its column widths from the first row, which can be a gap row
          that spans every column. The columns set them instead. */}
      <colgroup>
        <col className={styles.number} />
        <col className={styles.number} />
        <col className={styles.marker} />
        <col />
      </colgroup>
      <tbody>
        {items.map(({ index, extras, text, compact }) => {
          // A single text cell preserves wrapping, native search and selection across distant lines.
          if (text !== undefined)
            return <TextBlock key={`text-${index}`} index={index} text={text} />;
          const row = rows[index]!;
          if (row.kind === 'gap') {
            const label = (
              <>
                ··· {plural(row.to - row.from + 1, 'unchanged line')}
                {row.context && <span className={styles.gapContext}> · {row.context}</span>}
              </>
            );
            return (
              <tr key={`gap-${row.from}`} data-row={index} className={styles.gap}>
                <td colSpan={4}>
                  {compact ? (
                    <span className={styles.gapLabel}>{label}</span>
                  ) : (
                    <button
                      type="button"
                      data-gap-button
                      tabIndex={stop === index ? 0 : -1}
                      disabled={!onExpandGap}
                      onClick={(event) => expand(event, row.from, row.to)}
                    >
                      {label}
                    </button>
                  )}
                </td>
              </tr>
            );
          }
          const line = row.type === 'del' ? null : row.newNo;
          const lineThreads = (line !== null && threadsAt.get(line)) || noThreads;
          return (
            // A deleted line has no new number, every other line has a new number of its own. The key
            // stays the same between the diff and the whole file, so a draft under a line survives.
            <CodeLine
              key={row.type === 'del' ? `del-${row.oldNo}` : `line-${row.newNo}`}
              visible={visible}
              compact={compact}
              index={index}
              tabStop={stop === index}
              type={row.type}
              oldNo={row.oldNo}
              newNo={row.newNo}
              text={row.text}
              tokens={line !== null ? tokens?.[line - 1] : undefined}
              selected={
                line !== null &&
                selection !== null &&
                line >= selection.from &&
                line <= selection.to
              }
              uncovered={
                line !== null && !!uncovered && row.type === 'add' && inRanges(line, uncovered)
              }
              mark={line !== null ? marks?.get(line) : undefined}
              note={row.newNo !== null ? notesAt.get(row.newNo) : undefined}
              threads={lineThreads}
              focusedThread={lineThreads.length > 0 ? focusedThread : null}
              extras={extras}
              composer={!dragging && selection && line === selection.to ? composer : null}
              onSelectLine={selectByKey}
              onPressLine={press}
              onEnterLine={enter}
            />
          );
        })}
      </tbody>
    </table>
  );
}
