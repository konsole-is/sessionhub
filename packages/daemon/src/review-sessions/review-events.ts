import type { ReviewRecord } from '../store/store.ts';
import { concernsOf, concernThreads } from './concerns.ts';
import {
  approvalCounts,
  authorComments,
  commentKey,
  keyedComment,
  lastReviewAt,
  NO_ANSWER,
  requestedAt,
  sameState,
  stateOfThread,
  type Heard,
} from './following.ts';
import { openPoints, ownerComments, pointKey, pointsOf, unreadComments } from './points.ts';

/** Something on the pull request that the agent must assess. */
export type FollowEvent =
  /** The first message after a review, when something happened already. */
  | { kind: 'first' }
  | { kind: 'head'; from: string; to: string }
  | { kind: 'base'; from: string; to: string }
  | { kind: 'answered' | 'edited' | 'resolved' | 'reopened'; threadId: string }
  | { kind: 'comment'; id: string }
  /** A comment of the owner that the agent must go through. */
  | { kind: 'own'; id: string; edited: boolean }
  /** The owner marked, restored or corrected a point. */
  | { kind: 'point'; pointId: string }
  /** The owner settled or removed the last open concern, so nothing holds the agent back. */
  | { kind: 'settled' }
  | { kind: 'dismissed'; reviewId: string }
  | { kind: 'request'; by: string | null };

/**
 * Names what the owner settled or removed by hand. Null while a concern is open, and when the
 * owner did nothing.
 */
function settledByOwner(review: ReviewRecord): string | null {
  const concerns = concernsOf(review);
  if (concerns.some(({ group }) => group !== 'settled')) return null;
  const settled = concerns
    .filter(({ settledBy }) => settledBy === 'you')
    .map(({ id }) => `${id}@${review.concernMarks[id]?.at ?? ''}`);
  const removed = pointsOf(review)
    .filter((point) => point.removed)
    .map(pointKey);
  const keys = [...settled, ...removed].sort();
  return keys.length > 0 ? JSON.stringify(keys) : null;
}

/** What the agent hears about `review` as it is stored now. */
export function heardOf(review: ReviewRecord): Heard {
  const { hostData, head, base, baseRefName } = review;
  const { viewer, sentReviews, reviewRequest } = hostData;
  const states = concernThreads(review).map(
    (thread) => [thread.id, stateOfThread(thread, viewer!)] as const,
  );
  return {
    head,
    base,
    baseRefName,
    threads: Object.fromEntries(states.filter(([, state]) => !sameState(state, NO_ANSWER))),
    comments: authorComments(review).map(commentKey),
    own: ownerComments(review).map(({ key }) => key),
    points: openPoints(review)
      .filter(({ changedAt }) => changedAt !== null)
      .map(pointKey),
    dismissed: sentReviews.filter(({ state }) => state === 'dismissed').map(({ id }) => id),
    request: reviewRequest?.at ?? null,
    settled: settledByOwner(review),
  };
}

/**
 * What changed for the agent since it heard `before`. Null in place of `before` starts to follow
 * the pull request: there is one event when someone answered already, when the owner wrote a
 * comment on the whole pull request, when the commit of the review is not the pinned head, or when
 * the author requested a review after it.
 */
export function reviewEvents(before: Heard | null, review: ReviewRecord): FollowEvent[] {
  const now = heardOf(review);
  const { assessment } = review.following;
  const isDone =
    approvalCounts(review) ||
    (assessment?.outcome === 'approve' && assessment.at > lastReviewAt(review));
  const isSettled = now.settled !== null && now.settled !== (before?.settled ?? null) && !isDone;
  if (before === null) {
    const isDue =
      Object.keys(now.threads).length > 0 ||
      review.reviewedHead !== review.head ||
      unreadComments(review).length > 0 ||
      requestedAt(review) !== null ||
      isSettled;
    return isDue ? [{ kind: 'first' }] : [];
  }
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
  const { own = [], points = [] } = before;
  const knownOwn = new Set(own.map(keyedComment));
  for (const { id, key } of unreadComments(review))
    if (!own.includes(key)) events.push({ kind: 'own', id, edited: knownOwn.has(id) });
  for (const key of now.points ?? [])
    if (!points.includes(key)) events.push({ kind: 'point', pointId: keyedComment(key) });
  if (isSettled) events.push({ kind: 'settled' });
  for (const reviewId of now.dismissed)
    if (!before.dismissed.includes(reviewId)) events.push({ kind: 'dismissed', reviewId });
  if (now.request !== null && now.request !== before.request)
    events.push({ kind: 'request', by: review.hostData.reviewRequest?.by ?? null });
  return events;
}
