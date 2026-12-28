import { useMemo } from 'react';
import type { ReviewView } from '@sessionhub/protocol';
import { useCommitFile } from '../../api/queries.ts';
import { useTokens } from '../changes/highlight.ts';
import { splitLines, type LineRow } from '../changes/rows.ts';
import changesStyles from '../changes/Changes.module.css';
import styles from './ReviewsView.module.css';

/** How many lines of the file show above and below the lines of a comment. */
const CONTEXT = 3;

export const COMMIT_GONE =
  'The commit of this review is gone from GitHub, so its code cannot show.';

/**
 * The lines `from` to `to` of the file at `path` as they were at the commit `commit` of a sent
 * review, with a few lines around them, or the reason why they cannot show.
 */
export function CommitExcerpt({
  view,
  commit,
  path,
  from,
  to,
}: {
  view: ReviewView;
  commit: string;
  path: string;
  from: number;
  to: number;
}) {
  const { data, error } = useCommitFile(view.sessionId, path, commit);
  const content = data?.content ?? null;
  const rows = useMemo(() => {
    if (content === null) return [];
    const first = Math.max(1, from - CONTEXT);
    return splitLines(content)
      .slice(first - 1, to + CONTEXT)
      .map((text, index): LineRow => {
        const line = first + index;
        return { kind: 'line', type: 'ctx', oldNo: null, newNo: line, text };
      });
  }, [content, from, to]);
  const source = useMemo(() => rows.map((row) => row.text).join('\n'), [rows]);
  const tokens = useTokens(source, path);
  if (error) return <p className={styles.noCode}>The code did not load: {error.message}</p>;
  if (!data) return null;
  if (data.gone) return <p className={styles.noCode}>{COMMIT_GONE}</p>;
  if (rows.length === 0)
    return <p className={styles.noCode}>The commit of this review does not have these lines.</p>;
  return (
    <div className={styles.excerpt}>
      <table className={changesStyles.code}>
        <tbody>
          {rows.map((row, index) => {
            const target = row.newNo !== null && row.newNo >= from && row.newNo <= to;
            return (
              <tr
                key={index}
                className={`${changesStyles.line} ${changesStyles[row.type] ?? ''}`}
                data-comment-kind={target ? 'review' : undefined}
              >
                <td className={changesStyles.number}>{row.oldNo ?? ''}</td>
                <td className={changesStyles.number}>{row.newNo ?? ''}</td>
                <td className={changesStyles.marker}>
                  {row.type === 'add' ? '+' : row.type === 'del' ? '-' : ''}
                </td>
                <td className={changesStyles.text}>
                  {tokens?.[index]?.map((token, at) => (
                    <span key={at} style={{ color: token.color }}>
                      {token.content}
                    </span>
                  )) ??
                    (row.text || ' ')}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
