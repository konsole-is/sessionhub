import type {
  HostComment,
  HostReviewThread,
  ReviewAdvice,
  SessionAlert,
} from '@sessionhub/protocol';
import { firstLine } from '../review/alerts.ts';
import type { ReviewRecord } from '../store/store.ts';
import { concernsOf, concernThreads } from './concerns.ts';
import {
  ASSESS_MS,
  authorDone,
  awaitsAgent,
  commentKey,
  isFollowed,
  lastReviewAt,
  ownKey,
  stateOfThread,
  type Assessment,
} from './following.ts';
import { newComments, type NewComment } from './new-comments.ts';

/** What the owner must do, in the words of the app. */
export const ADVICE_TEXT: Record<ReviewAdvice['outcome'], string> = {
  approve: 'Ready to approve',
  review_again: 'Review again',
  ask_owner: 'Your decision',
};

/** Whether the agent hears of `comment`, so that the owner does not hear of it first. */
export function awaitsAssessment(comment: NewComment, review: ReviewRecord): boolean {
  if (!isFollowed(review)) return false;
  const { viewer, comments, reviews } = review.hostData;
  if (concernThreads(review).some((thread) => thread.comments.some(({ id }) => id === comment.id)))
    return true;
  return (
    comment.author === review.author &&
    comment.author !== viewer &&
    [...comments, ...reviews].some(({ id }) => id === comment.id)
  );
}

/** Whether the owner answered what the agent asked, also while the agent worked on `assessment`. */
function ownerAnswered(review: ReviewRecord, assessment: Assessment, now: number): boolean {
  const { hostData, following, concernMarks } = review;
  const viewer = hostData.viewer!;
  const { at, authorAsks, asked, ownReplies } = assessment;
  const isNew = (each: HostComment) =>
    each.author.login === viewer && !ownReplies.includes(commentKey(each));
  if (hostData.comments.some(isNew)) return true;
  if (authorAsks || asked.length === 0) return false;
  const threads = new Map(concernThreads(review).map((thread) => [thread.id, thread]));
  const settled = new Set(
    concernsOf(review, { now }).flatMap(({ id, settledBy }) => (settledBy === 'you' ? id : [])),
  );
  return asked.every((id) => {
    const thread = threads.get(id);
    const found = following.concerns[id];
    return (
      !thread ||
      settled.has(id) ||
      (concernMarks[id]?.at ?? 0) > at ||
      (found?.at === at && ownKey(thread, viewer) !== found.own)
    );
  });
}

/** What the owner must do about the whole pull request, or null while the author has to act. */
export function adviceOf(review: ReviewRecord, now: number): ReviewAdvice | null {
  const { following, isOwn, head, base, baseRefName } = review;
  const { assessment } = following;
  if (!assessment || !isFollowed(review) || assessment.at <= lastReviewAt(review)) return null;
  const { outcome, reason, at, authorAsks } = assessment;
  if (outcome === 'wait') return null;
  const asks = outcome === 'ask_owner' && authorAsks;
  const isMoved =
    assessment.head !== head || assessment.base !== base || assessment.baseRefName !== baseRefName;
  if (outcome === 'approve') {
    const { sentReviews } = review.hostData;
    const last = sentReviews.findLast(({ state }) => state !== 'commented');
    const approved = last?.state === 'approved' && last.commitOid === head;
    if (isOwn || approved || isMoved || following.owedSince !== null) return null;
    // The owner can open a settled concern again after the assessment.
    if (concernsOf(review, { now }).some(({ group }) => group !== 'settled')) return null;
  } else if (isMoved && !asks && (following.owedSince === null || awaitsAgent(following, now))) {
    return null;
  } else if (outcome === 'ask_owner' && ownerAnswered(review, assessment, now)) {
    return null;
  } else if (!asks && !authorDone(review, concernThreads(review), now)) {
    return null;
  }
  return { outcome, reason, at };
}

/** Something that the owner must act on. */
export interface Attention {
  /** The same for the same thing after another assessment. */
  key: string;
  thread?: HostReviewThread;
  advice?: ReviewAdvice;
}

/** What the agent found that needs the owner now. */
export function attentionOf(
  review: ReviewRecord,
  { agentRuns, now }: { agentRuns: boolean; now: number },
): Attention[] {
  if (!isFollowed(review)) return [];
  const { following, hostData } = review;
  const threads = new Map(concernThreads(review).map((thread) => [thread.id, thread]));
  const calls: Attention[] = concernsOf(review, { agentRuns, now })
    .filter(({ group, note }) => group === 'needs_you' && note !== undefined)
    .map(({ id }) => {
      const thread = threads.get(id)!;
      const { replies, resolved } = stateOfThread(thread, hostData.viewer!);
      const own = ownKey(thread, hostData.viewer!);
      return { key: JSON.stringify([id, own, replies, resolved]), thread };
    });
  const advice = adviceOf(review, now);
  if (!advice) return calls;
  // The questions on the concerns say it already, but not a question outside them.
  const { authorAsks, comments } = following.assessment!;
  if (advice.outcome === 'ask_owner' && !authorAsks && calls.length > 0) return calls;
  const { outcome } = advice;
  const about = outcome === 'ask_owner' ? comments : review.head;
  const key = JSON.stringify([
    outcome,
    lastReviewAt(review),
    // The owner knows after the first call that a new review is due.
    ...(outcome === 'review_again' ? [] : [about]),
  ]);
  return [...calls, { key, advice }];
}

/** One notification about `calls`. */
export function attentionAlert(review: ReviewRecord, calls: Attention[]): SessionAlert | null {
  if (calls.length === 0) return null;
  const { sessionId, slug, number, following } = review;
  const label = `${slug} #${number}`;
  const threads = calls.flatMap(({ thread }) => thread ?? []);
  const advice = calls.find((call) => call.advice)?.advice;
  if (threads.length === 0) {
    const { outcome, reason } = advice!;
    return {
      sessionId,
      title: `${label}: ${ADVICE_TEXT[outcome]}`,
      body: firstLine(reason),
      tab: outcome === 'review_again' ? 'changes' : 'reviews',
    };
  }
  const [first] = threads;
  const ids = new Set(threads.flatMap((thread) => thread.comments.map(({ id }) => id)));
  const comments = newComments(review)
    .filter(({ id }) => ids.has(id))
    .map(({ id, entry }) => ({ id, entry }));
  return {
    sessionId,
    review: { comments, concerns: threads.map(({ id }) => id) },
    ...(threads.length === 1
      ? {
          title: `${label}: your concern on ${first!.path} needs you`,
          body: firstLine(following.concerns[first!.id]!.note),
        }
      : {
          title: `${label}: ${threads.length} concerns need you`,
          // A new review of the owner clears the assessment, but not what it says on a concern.
          body: firstLine(following.assessment?.reason ?? following.concerns[first!.id]!.note),
        }),
  };
}

/**
 * The new comments that the owner must see now: not one that the agent assessed, and not one that
 * waits for an assessment that can still arrive. One that a notification covered stays.
 */
export function commentsForOwner(
  review: ReviewRecord,
  { agentRuns, now }: { agentRuns: boolean; now: number },
): NewComment[] {
  const { notifiedComments, following } = review;
  const { handled, held } = following;
  return newComments(review).filter(
    (comment) =>
      comment.notifies &&
      !handled.includes(commentKey(comment)) &&
      !(
        agentRuns &&
        !notifiedComments.includes(comment.id) &&
        awaitsAssessment(comment, review) &&
        now - (held[commentKey(comment)] ?? now) < ASSESS_MS
      ),
  );
}
