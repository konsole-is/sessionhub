import {
  memo,
  useCallback,
  useEffect,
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
import { useArrowList } from '../../keys/useArrowList.ts';
import type { Row } from './rows.ts';
import { ThreadBlock } from './ThreadBlock.tsx';
import { noThreads } from './threads.ts';
import styles from './Changes.module.css';

export interface LineRange {
  from: number;
  to: number;
}

interface CodeViewProps {
  rows: Row[];
  /** Tokens of the new file, by line number from 1. */
  tokens: ThemedToken[][] | null;
  threads: Thread[];
  notes?: LineNote[];
  /** Lines of the new file that no test ran. */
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
}

const noNotes: LineNote[] = [];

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
  type: DiffLineKind;
  oldNo: number | null;
  newNo: number | null;
  text: string;
  tokens: ThemedToken[] | undefined;
  selected: boolean;
  uncovered: boolean;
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
  type,
  oldNo,
  newNo,
  text,
  tokens,
  selected,
  uncovered,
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
  const classes = [
    styles.line,
    styles[type],
    selected ? styles.selected : '',
    uncovered ? styles.uncovered : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <>
      <tr
        className={classes}
        data-line={line ?? undefined}
        onPointerEnter={line !== null ? () => onEnterLine(line) : undefined}
      >
        <td className={styles.number}>{oldNo ?? ''}</td>
        <td className={styles.number}>
          {line !== null ? (
            <button
              type="button"
              data-line-button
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
      {note && (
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
  tokens,
  threads,
  notes = noNotes,
  uncovered,
  selection,
  onSelect,
  onExpandGap,
  composer,
  focusedThread,
  lineExtras,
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
  useArrowList(table, { items: lineItems });
  const onPageKey = (event: KeyboardEvent<HTMLTableElement>) => {
    if (event.key !== 'PageDown' && event.key !== 'PageUp') return;
    if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target as HTMLElement;
    if (!target.matches(lineItems)) return;
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>(lineItems)];
    const row = target.closest('tr')?.offsetHeight ?? 0;
    const height = target.closest<HTMLElement>('[data-main-scroller]')?.clientHeight ?? 0;
    const step = row > 0 && height > 0 ? Math.max(1, Math.floor(height / row)) : PAGE_LINES;
    const index = items.indexOf(target) + (event.key === 'PageDown' ? step : -step);
    event.preventDefault();
    items[Math.min(Math.max(index, 0), items.length - 1)]?.focus();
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

  return (
    <table
      ref={table}
      className={dragging ? `${styles.code} ${styles.dragging}` : styles.code}
      data-part
      onKeyDown={onPageKey}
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
        {rows.map((row) => {
          if (row.kind === 'gap') {
            const count = row.to - row.from + 1;
            return (
              <tr key={`gap-${row.from}`} className={styles.gap}>
                <td colSpan={4}>
                  <button
                    type="button"
                    data-gap-button
                    disabled={!onExpandGap}
                    onClick={(event) => {
                      if (event.currentTarget === document.activeElement) shown.current = row.from;
                      onExpandGap?.(row.from, row.to);
                    }}
                  >
                    ··· {plural(count, 'unchanged line')}
                    {row.context && <span className={styles.gapContext}> · {row.context}</span>}
                  </button>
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
              note={row.newNo !== null ? notesAt.get(row.newNo) : undefined}
              threads={lineThreads}
              focusedThread={lineThreads.length > 0 ? focusedThread : null}
              extras={line !== null && lineExtras ? lineExtras(line) : null}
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
