import { RpcError, type ProposedReview, type ReviewEvent } from '@sessionhub/protocol';
import { mergeBase, tryGit } from '../git/git.ts';
import type { Notifier } from '../notifier.ts';
import type { ReviewCommentRecord, SessionRecord, Store } from '../store/store.ts';
import { isAutoreview } from './following.ts';
import { diffLinesRefusal, pinnedDiff, pinnedHeads } from './pinned-diff.ts';
import { takesProposals } from './rounds.ts';

/** A comment that the review session proposes, as propose_review_comments takes it. */
export interface ProposedComment {
  path: string;
  from_line?: number;
  line: number;
  body: string;
}

/** The overall comment and verdict that the review session proposes. */
export interface ProposedOverall {
  body: string;
  verdict: ReviewEvent;
}

/** What propose_review_comments takes. */
export interface Proposals {
  comments: ProposedComment[];
  review?: ProposedOverall | undefined;
}

/** A proposal as `proposeComments` hands it to be stored. */
export type ProposalRow = Omit<
  ReviewCommentRecord,
  'id' | 'createdAt' | 'updatedAt' | 'rejectedFrom' | 'hostReviewId'
>;

/**
 * Stores with `record`, as proposals of the agent, the comments of `proposals` that it does not
 * refuse, and the overall comment and verdict in place of the earlier ones. `record` answers
 * whether it kept the overall comment. Without `record`, it stores them at once, the overall
 * comment only at the pinned diff. Answers with the count and with one line for each comment that
 * it refused. Rejects with `invalid` for a session without a review, for a call with neither
 * comments nor an overall comment, and for a worktree whose HEAD is no pinned head of the review.
 */
export async function proposeComments(
  store: Store,
  notifier: Notifier,
  session: SessionRecord,
  proposals: Proposals,
  record?: (
    sessionId: string,
    rows: ProposalRow[],
    overall: ProposedReview | null,
  ) => Promise<boolean>,
): Promise<string> {
  const { comments, review: overall } = proposals;
  const review = store.review(session.id);
  if (!review) throw new RpcError('This tool works only in a review session.', 'invalid');
  if (comments.length === 0 && !overall)
    throw new RpcError('Give at least one comment, or the overall review.', 'invalid');
  // The agent can move HEAD; its lines then belong to a commit whose diff the review lacks.
  const commit = await tryGit(session.cwd, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  if (!commit || !(await pinnedHeads(review)).includes(commit))
    throw new RpcError(
      `Your worktree is at ${commit ?? 'no commit'}, not at the head of the pull request. Run git checkout --detach ${review.head}, then call propose_review_comments again.`,
      'invalid',
    );
  // The merge base of an earlier head can be older than the pinned one.
  const base = (await mergeBase(review.mainCheckout, review.base, commit)) ?? review.base;
  const goesOut = takesProposals(review);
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
  const verdict =
    overall && review.isOwn && overall.verdict !== 'comment'
      ? ('comment' as const)
      : overall?.verdict;
  const proposed: ProposedReview | null =
    overall && verdict
      ? { body: overall.body, event: verdict, at: Date.now(), head: commit, base: review.base }
      : null;
  let kept: boolean;
  if (record) {
    kept = rows.length > 0 || proposed ? await record(session.id, rows, proposed) : false;
  } else {
    for (const row of rows) store.insertReviewComment(session.id, row);
    const pinned = store.review(session.id);
    kept = proposed !== null && proposed.head === pinned?.head && proposed.base === pinned.base;
    if (kept) store.updateReview(session.id, { proposedReview: proposed });
    if (rows.length > 0 || proposed) notifier.changed('reviews', session.id);
  }
  return [
    `Recorded ${rows.length} proposals.`,
    ...(goesOut ? ['They go out after you call assess_review.'] : []),
    ...(!goesOut && isAutoreview(review.following)
      ? [
          'They wait for the owner, because no message about the pull request waits for your assessment.',
        ]
      : []),
    ...(overall && kept ? ['Recorded the overall comment and verdict.'] : []),
    ...(overall && !kept
      ? [
          'The overall comment and verdict were not recorded: the diff of the pull request changed. Review the new diff, then propose the overall comment again.',
        ]
      : []),
    ...(overall && kept && verdict !== overall.verdict
      ? [
          'The owner wrote this pull request, so GitHub takes only a Comment: the verdict is Comment.',
        ]
      : []),
    ...refused,
  ].join('\n');
}
