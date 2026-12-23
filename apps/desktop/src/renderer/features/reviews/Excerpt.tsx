import { useMemo } from 'react';
import type { ReviewView } from '@sessionhub/protocol';
import { useCommitFile } from '../../api/queries.ts';
import { useTokens } from '../changes/highlight.ts';
import { diffRows, splitLines, type LineRow } from '../changes/rows.ts';
import changesStyles from '../changes/Changes.module.css';
import type { CommentKind } from '../changes/threads.ts';
import styles from './ReviewsView.module.css';

/** How many lines of the diff show above and below the lines of a comment. */
const CONTEXT = 3;

/**
 * The lines `from` to `to` of the new side of the file at `path`, with a bar, and a few lines of
 * the diff around them. Renders nothing when the diff does not have them.
 */
export function Excerpt({
  view,
  path,
  from,
  to,
  kind,
}: {
  view: ReviewView;
  path: string;
  from: number;
  to: number;
  kind: CommentKind;
}) {
  const rows = useMemo(() => {
    const file = view.workspace.diff.find((each) => each.path === path);
    const lines = (file?.hunks ?? [])
      .map((hunk) => diffRows([hunk], null).filter((row): row is LineRow => row.kind === 'line'))
      .find((hunk) => hunk.some((row) => row.newNo === to));
    if (!lines) return [];
    const last = lines.findIndex((row) => row.newNo === to);
    const first = lines.findIndex((row) => row.newNo !== null && row.newNo >= from);
    return lines.slice(Math.max(0, first - CONTEXT), last + 1 + CONTEXT);
  }, [view.workspace.diff, path, from, to]);
  return <CodeRows rows={rows} path={path} from={from} to={to} kind={kind} />;
}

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
  if (error) return <p className={styles.noCode}>The code did not load: {error.message}</p>;
  if (!data) return null;
  if (data.gone) return <p className={styles.noCode}>{COMMIT_GONE}</p>;
  if (rows.length === 0)
    return <p className={styles.noCode}>The commit of this review does not have these lines.</p>;
  return <CodeRows rows={rows} path={path} from={from} to={to} kind="review" />;
}

function CodeRows({
  rows,
  path,
  from,
  to,
  kind,
}: {
  rows: LineRow[];
  path: string;
  from: number;
  to: number;
  kind: CommentKind;
}) {
  const source = useMemo(() => rows.map((row) => row.text).join('\n'), [rows]);
  const tokens = useTokens(source, path);
  if (rows.length === 0) return null;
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
                data-comment-kind={target ? kind : undefined}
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
