import type { HostComment } from '@sessionhub/protocol';
import type { ReviewRecord } from '../store/store.ts';
import { concernThreads } from './concerns.ts';
import {
  commentKey,
  isOvertaken,
  isRewritten,
  keyedComment,
  lastReviewAt,
  NO_ANSWER,
  ownKey,
  sameState,
  stateOfThread,
  type Heard,
} from './following.ts';
import { shownAt } from './new-comments.ts';

/** Something on the pull request that the agent must assess. */
export type FollowEvent =
  /** The first message after a review, when something happened already. */
  | { kind: 'first' }
  /** Another review of the owner, while something waits for an assessment. */
  | { kind: 'review' }
  | { kind: 'head'; from: string; to: string }
  | { kind: 'base'; from: string; to: string }
  | { kind: 'answered' | 'edited' | 'resolved' | 'reopened'; threadId: string }
  /** The owner edited the comment that the assessment of the thread is about. */
  | { kind: 'rewritten'; threadId: string }
  | { kind: 'comment'; id: string }
  | { kind: 'dismissed'; reviewId: string }
  | { kind: 'request'; by: string | null };

/** What the agent hears about `review` as it is stored now. */
export function heardOf(review: ReviewRecord): Heard {
  const { hostData, head, base, baseRefName, author } = review;
  const { viewer, comments, reviews, sentReviews, reviewRequest } = hostData;
  const threads = concernThreads(review);
  const states = threads.map((thread) => [thread.id, stateOfThread(thread, viewer!)] as const);
  return {
    head,
    base,
    baseRefName,
    review: review.coveredReview,
    threads: Object.fromEntries(states.filter(([, state]) => !sameState(state, NO_ANSWER))),
    own: Object.fromEntries(threads.map((thread) => [thread.id, ownKey(thread, viewer!)!])),
    comments:
      author === viewer
        ? []
        : [...comments, ...reviews].filter((each) => each.author.login === author).map(commentKey),
    ownReplies: comments.filter((each) => each.author.login === viewer).map(commentKey),
    dismissed: sentReviews.filter(({ state }) => state === 'dismissed').map(({ id }) => id),
    request: reviewRequest?.at ?? null,
  };
}

/**
 * What the agent knows about `review` before the first message: all from before the last review.
 * The host does not say when someone resolved a thread, so each resolved one is news.
 */
export function heardAtReview(review: ReviewRecord): Heard {
  const now = heardOf(review);
  const { hostData, hostThreads, following } = review;
  const { comments, reviews, sentReviews, reviewRequest } = hostData;
  const at = lastReviewAt(review);
  const known = (all: HostComment[]) =>
    all
      .filter((comment) => shownAt(comment) <= at)
      .map((each) => ((each.editedAt ?? 0) > at ? { ...each, editedAt: null } : each));
  const then = heardOf({
    ...review,
    hostThreads: hostThreads.map((thread) => ({
      ...thread,
      resolved: false,
      comments: known(thread.comments),
    })),
    hostData: {
      ...hostData,
      comments: known(comments),
      reviews: reviews.filter(({ submittedAt }) => submittedAt <= at),
    },
  });
  const last = sentReviews.find(({ submittedAt }) => submittedAt === at);
  return {
    ...now,
    head: review.reviewedHead ?? now.head,
    base: review.reviewedBase ?? now.base,
    baseRefName: following.reviewedBaseRef ?? now.baseRefName,
    threads: then.threads,
    comments: then.comments,
    dismissed: now.dismissed.filter((id) => id !== last?.id),
    request: reviewRequest && reviewRequest.at > at ? null : now.request,
  };
}

/**
 * What changed for the agent since it heard `before`. Null in place of `before` starts to follow
 * the pull request: the events are the ones since the owner's last review, after one that says so.
 */
export function reviewEvents(before: Heard | null, review: ReviewRecord): FollowEvent[] {
  const owed = review.following.owedSince !== null;
  if (before === null) {
    const since = reviewEvents(heardAtReview(review), review);
    return owed || since.length > 0 ? [{ kind: 'first' }, ...since] : [];
  }
  const now = heardOf(review);
  const events: FollowEvent[] = [];
  if (owed && isOvertaken(before, review)) events.push({ kind: 'review' });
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
    const byOwner = is.resolved
      ? resolvedBy === review.hostData.viewer
      : review.concernMarks[id]?.reopened;
    if (review.following.concerns[id] && isRewritten(before.own[id] ?? null, now.own[id]!))
      events.push({ kind: 'rewritten', threadId: id });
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
