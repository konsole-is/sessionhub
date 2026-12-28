import type { ReviewRecord } from '../store/store.ts';
import { concernThreads } from './concerns.ts';
import {
  commentKey,
  keyedComment,
  sameState,
  stateOfThread,
  type Heard,
  type ThreadState,
} from './following.ts';

/** Something on the pull request that the agent must assess. */
export type FollowEvent =
  /** The first message after a review, when something happened already. */
  | { kind: 'first' }
  | { kind: 'head'; from: string; to: string }
  | { kind: 'base'; from: string; to: string }
  | { kind: 'answered' | 'edited' | 'resolved' | 'reopened'; threadId: string }
  | { kind: 'comment'; id: string }
  | { kind: 'dismissed'; reviewId: string }
  | { kind: 'request'; by: string | null };

const NO_ANSWER: ThreadState = { replies: [], resolved: false };

/** What the agent hears about `review` as it is stored now. */
export function heardOf(review: ReviewRecord): Heard {
  const { hostData, head, base, baseRefName, author } = review;
  const { viewer, comments, reviews, sentReviews, reviewRequest } = hostData;
  const states = concernThreads(review).map(
    (thread) => [thread.id, stateOfThread(thread, viewer!)] as const,
  );
  return {
    head,
    base,
    baseRefName,
    threads: Object.fromEntries(states.filter(([, state]) => !sameState(state, NO_ANSWER))),
    comments:
      author === viewer
        ? []
        : [...comments, ...reviews].filter((each) => each.author.login === author).map(commentKey),
    dismissed: sentReviews.filter(({ state }) => state === 'dismissed').map(({ id }) => id),
    request: reviewRequest?.at ?? null,
  };
}

/**
 * What changed for the agent since it heard `before`. Null in place of `before` starts to follow
 * the pull request: there is one event when someone answered already, or when the commit of the
 * review is not the pinned head.
 */
export function reviewEvents(before: Heard | null, review: ReviewRecord): FollowEvent[] {
  const now = heardOf(review);
  if (before === null)
    return Object.keys(now.threads).length > 0 || review.reviewedHead !== review.head
      ? [{ kind: 'first' }]
      : [];
  const events: FollowEvent[] = [];
  if (now.head !== before.head) events.push({ kind: 'head', from: before.head, to: now.head });
  // A push moves the merge base too. Alone, it moves only with the base branch.
  if (
    now.baseRefName !== before.baseRefName ||
    (now.head === before.head && now.base !== before.base)
  )
    events.push({ kind: 'base', from: before.baseRefName, to: now.baseRefName });
  for (const { id, resolvedBy } of concernThreads(review)) {
    const [was, is] = [before.threads[id] ?? NO_ANSWER, now.threads[id] ?? NO_ANSWER];
    const known = new Set(was.replies.map(keyedComment));
    if (is.replies.some((key) => !known.has(keyedComment(key))))
      events.push({ kind: 'answered', threadId: id });
    else if (is.replies.some((key) => !was.replies.includes(key)))
      events.push({ kind: 'edited', threadId: id });
    const mark = review.concernMarks[id];
    const byOwner = is.resolved
      ? resolvedBy === review.hostData.viewer
      : mark !== undefined && !mark.resolved;
    if (was.resolved !== is.resolved && !byOwner)
      events.push({ kind: is.resolved ? 'resolved' : 'reopened', threadId: id });
  }
  for (const key of now.comments)
    if (!before.comments.includes(key)) events.push({ kind: 'comment', id: keyedComment(key) });
  for (const reviewId of now.dismissed)
    if (!before.dismissed.includes(reviewId)) events.push({ kind: 'dismissed', reviewId });
  if (now.request !== null && now.request !== before.request)
    events.push({ kind: 'request', by: review.hostData.reviewRequest?.by ?? null });
  return events;
}
