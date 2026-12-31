import type { HostReview, OpenPoint } from '@sessionhub/protocol';
import type { ReviewRecord } from '../store/store.ts';
import { confirmed, isAssessed, MAX_TRIES, type Moment } from './approval.ts';
import { concernsOf, concernThreads } from './concerns.ts';
import {
  aroundLastOwnIn,
  isAnswered,
  isAutoreview,
  isReminded,
  lastReviewAt,
  matchedAnswers,
  ownKey,
  requestedAt,
  type Reminder,
} from './following.ts';
import { matchesNow, openPoints } from './points.ts';

/**
 * The concerns that the author did nothing about, as the agent found: none has an answer or a
 * fix, and none is resolved.
 */
export function untouched(review: ReviewRecord, moment: Moment): OpenPoint[] {
  const { following, hostData } = review;
  const viewer = hostData.viewer!;
  const threads = new Map(concernThreads(review).map((thread) => [thread.id, thread]));
  const points = new Map(openPoints(review).map((point) => [point.id, point]));
  return concernsOf(review, moment).flatMap(({ id, group }): OpenPoint[] => {
    const found = following.concerns[id];
    if (group !== 'waiting' || found?.decision !== 'waiting' || found.fix) return [];
    const thread = threads.get(id);
    if (thread) {
      if (thread.resolved || isAnswered(thread, viewer) || ownKey(thread, review) !== found.own)
        return [];
      if (matchedAnswers(review, thread).length > 0) return [];
      const [first] = thread.comments;
      const { path, startLine, line } = thread;
      return [{ path, from: startLine, to: line, words: first!.body, url: first!.url ?? null }];
    }
    const point = points.get(id)!;
    const { commentId, quote } = point;
    const { own, after } = aroundLastOwnIn(point, review);
    if (own !== found.own || matchesNow({ ...point, since: after }, review).length > 0) return [];
    const from = [...hostData.comments, ...hostData.sentReviews].find(
      (comment) => comment.id === commentId,
    );
    return [{ path: null, from: null, to: null, words: quote, url: from?.url ?? null }];
  });
}

/** A reminder that is due after the review request of `requestAt`. */
export interface DueReminder {
  requestAt: number;
  concerns: OpenPoint[];
}

/**
 * The reminder to send now, or null. The author gets one at most for each request, and only
 * after the agent assessed the pull request as it is.
 */
export function dueReminder(review: ReviewRecord, moment: Moment): DueReminder | null {
  const { following, reviewedHead, state } = review;
  const { assessment, remind, reminderRefused: refused } = following;
  const requestAt = requestedAt(review);
  if (
    !(remind || isAutoreview(following)) ||
    review.isOwn ||
    (reviewedHead === null && following.rounds.every(({ reviewId }) => reviewId === null)) ||
    state !== 'open' ||
    review.pendingReview ||
    requestAt === null ||
    isReminded(review, requestAt) ||
    (refused?.requestAt === requestAt && refused.tries >= MAX_TRIES)
  )
    return null;
  if (!assessment || assessment.at <= lastReviewAt(review)) return null;
  if (!isAssessed(review, concernsOf(review, moment))) return null;
  const concerns = untouched(review, moment);
  return concerns.length > 0 ? { requestAt, concerns } : null;
}

const plain = (text: string) => text.replace(/\r\n?/g, '\n').trim();

/** `reminders` after the host listed `listed`, as `confirmed` says. */
export const remindersAfter = (reminders: Reminder[], listed: HostReview[]) =>
  confirmed(
    reminders,
    listed,
    ({ state, body }, reminder) => state === 'commented' && plain(body) === plain(reminder.body),
  );
