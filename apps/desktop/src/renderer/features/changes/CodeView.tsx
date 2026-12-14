import { memo, useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react';
import type { ThemedToken } from 'shiki';
import type { DiffLineKind, LineNote, Thread } from '@sessionhub/protocol';
import { plural } from '../../components/format.ts';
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
  composer: ReactNode;
  onSelectLine: (line: number, extend: boolean) => void;
}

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
  composer,
  onSelectLine,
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
      <tr className={classes}>
        <td className={styles.number}>{oldNo ?? ''}</td>
        <td className={styles.number}>
          {line !== null ? (
            <button
              type="button"
              aria-label={`Select line ${line}`}
              aria-pressed={selected}
              onClick={(event) => onSelectLine(line, event.shiftKey)}
            >
              {line}
            </button>
          ) : null}
        </td>
        <td className={styles.marker}>{type === 'add' ? '+' : type === 'del' ? '-' : ''}</td>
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
      {composer && (
        <tr className={styles.threadRow}>
          <td colSpan={3} />
          <td>{composer}</td>
        </tr>
      )}
    </>
  );
});

/** Lines of code with line numbers. A click on a line number selects lines to comment on, Shift extends the selection. */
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

  return (
    <table className={styles.code}>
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
                    disabled={!onExpandGap}
                    onClick={() => onExpandGap?.(row.from, row.to)}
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
              composer={selection && line === selection.to ? composer : null}
              onSelectLine={select}
            />
          );
        })}
      </tbody>
    </table>
  );
}
