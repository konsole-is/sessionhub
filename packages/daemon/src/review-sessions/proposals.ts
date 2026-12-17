import { RpcError } from '@sessionhub/protocol';
import { mergeBase, tryGit } from '../git/git.ts';
import type { Notifier } from '../notifier.ts';
import type { ReviewCommentRecord, SessionRecord, Store } from '../store/store.ts';
import { diffLinesRefusal, pinnedDiff, pinnedHeads } from './pinned-diff.ts';

/** A comment that the review session proposes, as propose_review_comments takes it. */
export interface ProposedComment {
  path: string;
  from_line?: number;
  line: number;
  body: string;
}

/** A proposal as `proposeComments` hands it to be stored. */
export type ProposalRow = Omit<ReviewCommentRecord, 'id' | 'createdAt' | 'updatedAt'>;

/**
 * Stores with `record`, as proposals of the agent, the comments of `comments` that it does not
 * refuse. Without `record`, it stores them at once. Answers with the count and with one line
 * for each comment that it refused. Rejects with `invalid` for a session without a review, and
 * for a worktree whose HEAD is no pinned head of the review.
 */
export async function proposeComments(
  store: Store,
  notifier: Notifier,
  session: SessionRecord,
  comments: ProposedComment[],
  record?: (sessionId: string, rows: ProposalRow[]) => Promise<void>,
): Promise<string> {
  const review = store.review(session.id);
  if (!review) throw new RpcError('This tool works only in a review session.', 'invalid');
  // The agent can move HEAD; its lines then belong to a commit whose diff the review lacks.
  const commit = await tryGit(session.cwd, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  if (!commit || !(await pinnedHeads(review)).includes(commit))
    throw new RpcError(
      `Your worktree is at ${commit ?? 'no commit'}, not at the head of the pull request. Run git checkout --detach ${review.head}, then call propose_review_comments again.`,
      'invalid',
    );
  // The merge base of an earlier head can be older than the pinned one.
  const base = (await mergeBase(review.mainCheckout, review.base, commit)) ?? review.base;
  const files = await pinnedDiff(review.mainCheckout, base, commit);
  const refused: string[] = [];
  const rows: ProposalRow[] = [];
  comments.forEach((comment, index) => {
    const fromLine = comment.from_line ?? null;
    const refusal =
      comment.body.trim() === ''
        ? 'the body is empty'
        : diffLinesRefusal(files, comment.path, fromLine, comment.line);
    if (refusal) {
      refused.push(`Comment ${index + 1} refused: ${refusal}.`);
      return;
    }
    rows.push({
      sessionId: session.id,
      path: comment.path,
      fromLine,
      toLine: comment.line,
      replyTo: null,
      body: comment.body,
      origin: 'agent',
      state: 'proposed',
      outdated: false,
      writtenAt: commit,
    });
  });
  if (rows.length > 0) {
    if (record) await record(session.id, rows);
    else {
      for (const row of rows) store.insertReviewComment(session.id, row);
      notifier.changed('reviews', session.id);
    }
  }
  return [`Recorded ${rows.length} proposals.`, ...refused].join('\n');
}
