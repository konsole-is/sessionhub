import { RpcError, type ProposedReview, type ReviewEvent } from '@sessionhub/protocol';
import { mergeBase, tryGit } from '../git/git.ts';
import type { Notifier } from '../notifier.ts';
import type { ReviewCommentRecord, SessionRecord, Store } from '../store/store.ts';
import { isAutoreview } from './following.ts';
import { diffLinesRefusal, matchesReviewDiff, pinnedDiff, pinnedHeads } from './pinned-diff.ts';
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
  head?: string | undefined;
  base?: string | undefined;
  base_branch?: string | undefined;
  comments: ProposedComment[];
  review?: ProposedOverall | undefined;
  /** In place of `review`, each thing without a line that an agent that runs the review asks for. */
  points?: string[] | undefined;
}

/** A proposal as `proposeComments` hands it to be stored. */
export type ProposalRow = Omit<
  ReviewCommentRecord,
  'id' | 'createdAt' | 'updatedAt' | 'rejectedFrom' | 'hostReviewId'
>;

/** The text of an overall comment that asks for `points`. */
const listOf = (points: string[]) =>
  points.length === 1
    ? points[0]!
    : points.map((point) => `- ${point.trim().replaceAll('\n', '\n  ')}`).join('\n');

/**
 * Stores accepted proposals directly or through `record`, which returns whether it replaced the
 * overall verdict. A verdict needs the reviewed head, merge base and branch. If it is outdated,
 * the tool reports any line comments it saved or rejects with `outdated` if it saved none.
 * Returns a count and each refusal. Rejects with `invalid` outside a review session, for missing
 * inputs or when the worktree is not at a pinned head.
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
    points?: string[],
  ) => Promise<boolean>,
): Promise<string> {
  const { comments, points = [] } = proposals;
  const review = store.review(session.id);
  if (!review) throw new RpcError('This tool works only in a review session.', 'invalid');
  const goesOut = takesProposals(review);
  if (points.length > 0 && !goesOut)
    throw new RpcError(
      'Give points only for your answer to a message that says that you run the review. Otherwise put them into the body of review.',
      'invalid',
    );
  if (points.length > 0 && proposals.review)
    throw new RpcError('Give points or review, not both.', 'invalid');
  const overall =
    points.length > 0 ? { body: listOf(points), verdict: 'comment' as const } : proposals.review;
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
  let proposed: ProposedReview | null = null;
  if (overall) {
    const { head, base, base_branch: baseRefName } = proposals;
    if (!head || !base || !baseRefName)
      throw new RpcError(
        `With review or points, give the head, base and base_branch you reviewed. Check the current diff first (head ${review.head}, base ${review.base}, base_branch ${review.baseRefName}).`,
        'invalid',
      );
    if (head !== commit)
      throw new RpcError(
        `Your worktree is at ${commit}. Check out and review ${review.head} before proposing a verdict.`,
        'outdated',
      );
    proposed = {
      head,
      base,
      baseRefName,
      body: overall.body,
      event: review.isOwn ? 'comment' : overall.verdict,
      at: Date.now(),
    };
  }
  let kept: boolean;
  if (record) {
    kept =
      rows.length > 0 || proposed
        ? await record(session.id, rows, proposed, points.length > 0 ? points : undefined)
        : false;
  } else {
    for (const row of rows) store.insertReviewComment(session.id, row);
    const pinned = store.review(session.id);
    kept = proposed !== null && pinned !== null && matchesReviewDiff(proposed, pinned);
    if (kept) store.updateReview(session.id, { proposedReview: proposed });
    if (rows.length > 0 || proposed) notifier.changed('reviews', session.id);
  }
  if (proposed && !kept && rows.length === 0) {
    const current = store.review(session.id);
    if (!current) throw new RpcError('The review session is gone.', 'outdated');
    throw new RpcError(
      `The pull request changed. Review head ${current.head} against base_branch ${current.baseRefName} from merge base ${current.base} before proposing a verdict.`,
      'outdated',
    );
  }
  return [
    `Recorded ${rows.length} proposals.`,
    ...(goesOut ? ['They go out after you call assess_review.'] : []),
    ...(!goesOut && isAutoreview(review.following)
      ? ['They wait for the owner, and do not go out with your review.']
      : []),
    ...(overall && kept ? ['Recorded the overall comment and verdict.'] : []),
    ...(overall && !kept
      ? [
          'The overall comment and verdict were not recorded: the diff of the pull request changed. Review the new diff, then propose the overall comment again.',
        ]
      : []),
    ...(overall && kept && proposed?.event !== overall.verdict
      ? [
          'The owner wrote this pull request, so GitHub takes only a Comment: the verdict is Comment.',
        ]
      : []),
    ...refused,
  ].join('\n');
}
