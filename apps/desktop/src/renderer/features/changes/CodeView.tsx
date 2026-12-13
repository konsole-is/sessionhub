import { Fragment, type ReactNode } from 'react';
import type { ThemedToken } from 'shiki';
import type { LineNote, Thread } from '@sessionhub/protocol';
import { plural } from '../../components/format.ts';
import type { Row } from './rows.ts';
import { ThreadBlock } from './ThreadBlock.tsx';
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

/** Lines of code with line numbers. A click on a line number selects lines to comment on, Shift extends the selection. */
export function CodeView({
  rows,
  tokens,
  threads,
  notes = [],
  uncovered,
  selection,
  onSelect,
  onExpandGap,
  composer,
  focusedThread,
}: CodeViewProps) {
  const threadsAt = new Map<number, Thread[]>();
  for (const thread of threads) {
    if (thread.toLine === null) continue;
    threadsAt.set(thread.toLine, [...(threadsAt.get(thread.toLine) ?? []), thread]);
  }
  const notesAt = new Map(notes.map((note) => [note.line, note.text]));

  const select = (line: number, extend: boolean) => {
    if (extend && selection)
      onSelect({ from: Math.min(selection.from, line), to: Math.max(selection.to, line) });
    else if (selection && selection.from === line && selection.to === line) onSelect(null);
    else onSelect({ from: line, to: line });
  };

  return (
    <table className={styles.code}>
      <tbody>
        {rows.map((row, index) => {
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
          const line = row.newNo;
          const selected =
            line !== null && selection !== null && line >= selection.from && line <= selection.to;
          const lineThreads =
            line !== null && row.type !== 'del' ? (threadsAt.get(line) ?? []) : [];
          const note = line !== null ? notesAt.get(line) : undefined;
          const classes = [
            styles.line,
            styles[row.type],
            selected ? styles.selected : '',
            line !== null && uncovered && inRanges(line, uncovered) && row.type === 'add'
              ? styles.uncovered
              : '',
          ]
            .filter(Boolean)
            .join(' ');
          return (
            <Fragment key={`${index}-${row.oldNo}-${row.newNo}`}>
              <tr className={classes}>
                <td className={styles.number}>{row.oldNo ?? ''}</td>
                <td className={styles.number}>
                  {line !== null && row.type !== 'del' ? (
                    <button
                      type="button"
                      aria-label={`Select line ${line}`}
                      onClick={(event) => select(line, event.shiftKey)}
                    >
                      {line}
                    </button>
                  ) : null}
                </td>
                <td className={styles.marker}>
                  {row.type === 'add' ? '+' : row.type === 'del' ? '-' : ''}
                </td>
                <td className={styles.text}>
                  <Code
                    text={row.text}
                    tokens={row.type !== 'del' && line !== null ? tokens?.[line - 1] : undefined}
                  />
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
              {lineThreads.map((thread) => (
                <tr key={`thread-${thread.id}`} className={styles.threadRow}>
                  <td colSpan={3} />
                  <td>
                    <ThreadBlock thread={thread} focused={thread.id === focusedThread} />
                  </td>
                </tr>
              ))}
              {selection && line === selection.to && row.type !== 'del' && (
                <tr className={styles.threadRow}>
                  <td colSpan={3} />
                  <td>{composer}</td>
                </tr>
              )}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );
}
