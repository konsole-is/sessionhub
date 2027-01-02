import type { HostComment, ReviewAdvice, ReviewConcern, SessionAlert } from '@sessionhub/protocol';
import { firstLine } from '../review/alerts.ts';
import type { ReviewRecord } from '../store/store.ts';
import {
  approvalWait,
  finishReason,
  isAssessed,
  pendingSubmission,
  type Moment,
} from './approval.ts';
import { concernParts, concernsOf, concernThreads, ownInConcerns } from './concerns.ts';
import {
  ASSESS_MS,
  authorDone,
  awaitsAgent,
  awaitsRequest,
  commentKey,
  isAutoreview,
  isFollowed,
  isOwnAutoreview,
  isSentReply,
  lastReviewAt,
  openRequest,
  ownKey,
  requestKey,
  stateOfThread,
  wholeKey,
  type Approval,
  type Assessment,
  type Point,
  type Round,
} from './following.ts';
import { newComments, type NewComment } from './new-comments.ts';
import { openPoints } from './points.ts';
import { dueReminder } from './reminder.ts';

/** What the owner must do, in the words of the app. */
export const ADVICE_TEXT: Record<ReviewAdvice['outcome'], string> = {
  approve: 'Ready to approve',
  review_again: 'Review again',
  ask_owner: 'Your decision',
  finish_review: 'Finish your review',
};

/** What the owner must do, without promising an approval on their own pull request. */
export const adviceText = (outcome: ReviewAdvice['outcome'], isOwn = false): string =>
  outcome === 'approve' && isOwn ? 'Review finished' : ADVICE_TEXT[outcome];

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
  const { at, authorAsks, asked, ownReplies } = assessment;
  const { threads, points } = concernParts(review);
  // A reply about a point answers only that point.
  const matched = new Set(
    points.flatMap(({ since }) => since.map((each) => (each.kind === 'comment' ? each.id : ''))),
  );
  const ownAuto = isOwnAutoreview(review);
  const isAnswer = (each: HostComment) =>
    (ownAuto ? isSentReply(each.id, following) : each.author.login === hostData.viewer) &&
    !ownReplies.includes(commentKey(each)) &&
    !(each.id in following.updates) &&
    !matched.has(each.id);
  if (hostData.comments.some(isAnswer)) return true;
  if (authorAsks || asked.length === 0) return false;
  const open = new Set([...threads, ...points].map(({ id }) => id));
  const own = ownInConcerns(review);
  const settled = new Set(
    concernsOf(review, { now }).flatMap(({ id, settledBy }) => (settledBy === 'you' ? id : [])),
  );
  return asked.every((id) => {
    const found = following.concerns[id];
    return (
      !open.has(id) ||
      settled.has(id) ||
      (concernMarks[id]?.at ?? 0) > at ||
      (found?.at === at && (own[id] ?? null) !== found.own)
    );
  });
}

/** Whether the owner gets a notification about `concern`. */
const isCall = ({ group, note }: ReviewConcern) => group === 'needs_you' && note !== undefined;

/** The last assessment, or null without one since the last review of the owner. */
function currentAssessment(review: ReviewRecord): Assessment | null {
  const { assessment } = review.following;
  return assessment && assessment.at > lastReviewAt(review) ? assessment : null;
}

/** What the owner must do about the whole pull request, or null while the author has to act. */
export function adviceOf(review: ReviewRecord, moment: Moment): ReviewAdvice | null {
  if (!isFollowed(review)) return null;
  const assessment = currentAssessment(review);
  const held = assessment && roundAdvice(review, assessment, moment);
  if (held) return held;
  return (
    (assessment && assessedAdvice(review, assessment, moment)) ?? requestAdvice(review, moment)
  );
}

/** What the owner must do so that the review of the agent can go out, or null. */
function roundAdvice(
  { following }: ReviewRecord,
  { at }: Assessment,
  { round }: Moment,
): ReviewAdvice | null {
  if (!round) return null;
  return round === 'failed'
    ? {
        outcome: 'ask_owner',
        reason: `sessionhub could not post the comments of the agent: ${following.roundRefused!.error}`,
        at,
      }
    : {
        outcome: 'finish_review',
        reason:
          'You have a review on GitHub that is not submitted, and the comments of the agent wait for it. Submit or discard it there.',
        at,
      };
}

/** The advice about a review request that would otherwise stay without any answer, or null. */
function requestAdvice(review: ReviewRecord, moment: Moment): ReviewAdvice | null {
  const at = openRequest(review);
  if (at === null || awaitsRequest(review, moment.now) || dueReminder(review, moment)) return null;
  if (moment.sendsRound) return null;
  if (concernsOf(review, moment).some(isCall)) return null;
  const assessment = currentAssessment(review);
  const { following } = review;
  const isLate = following.owedSince !== null && !awaitsAgent(following, moment.now);
  if (!isLate && assessment?.outcome !== 'wait') return null;
  const why = isLate ? 'The agent did not assess it in time.' : assessment!.reason;
  return { outcome: 'review_again', reason: `${review.author} requests your review. ${why}`, at };
}

/** The advice that `assessment` gives now, or null. */
function assessedAdvice(
  review: ReviewRecord,
  assessment: Assessment,
  moment: Moment,
): ReviewAdvice | null {
  const { following, head, base, baseRefName } = review;
  const { refused, reminders } = following;
  const { outcome, reason, at, authorAsks } = assessment;
  if (outcome === 'wait') return null;
  const asks = outcome === 'ask_owner' && authorAsks;
  const isMoved =
    assessment.head !== head || assessment.base !== base || assessment.baseRefName !== baseRefName;
  if (outcome === 'approve') {
    if (review.isOwn) {
      if (
        !isAutoreview(following) ||
        review.endedAt !== null ||
        moment.sendsRound ||
        moment.owesRound
      )
        return null;
      const concerns = concernsOf(review, moment);
      if (concerns.some(({ group }) => group !== 'settled') || !isAssessed(review, concerns))
        return null;
      return { outcome, reason, at };
    }
    const wait = approvalWait(review, moment);
    if (wait === 'unfinished' || wait === 'pending')
      return { outcome: 'finish_review', reason: finishReason(review, moment.unsent), at };
    if (pendingSubmission(review) === 'approve') return null;
    if (wait === 'failed')
      return { outcome, reason: `sessionhub could not approve it: ${refused!.error}`, at };
    if (wait !== 'permission' && wait !== 'review') return null;
  } else if (
    isMoved &&
    !asks &&
    (following.owedSince === null || awaitsAgent(following, moment.now))
  ) {
    return null;
  } else if (outcome === 'ask_owner' && ownerAnswered(review, assessment, moment.now)) {
    return null;
  } else if (
    !asks &&
    (dueReminder(review, moment) !== null ||
      reminders.at(-1)?.assessedAt === at ||
      !authorDone(review, concernParts(review), moment.now))
  ) {
    return null;
  }
  return { outcome, reason, at };
}

/** Something that the owner must act on. */
export interface Attention {
  /** The same for the same thing after another assessment. */
  key: string;
  concern?: ReviewConcern;
  advice?: ReviewAdvice;
}

/** Names what the owner asks for in `point` and what belongs to it. An edit makes another key. */
function pointCallKey(point: Point, review: ReviewRecord): string {
  const { comments, reviews, sentReviews } = review.hostData;
  const keys = new Map(
    [...comments, ...reviews, ...sentReviews].map((each) => [each.id, commentKey(each)]),
  );
  const matches = point.since.map((match) =>
    match.kind === 'commit' ? match.oid : (keys.get(match.id) ?? match.id),
  );
  // The agent asks about its own point again only after it read the edited comment.
  const asked = wholeKey(point, review) ?? review.following.read[point.commentId];
  return JSON.stringify([point.id, asked, matches]);
}

/** Stable fingerprint of what an own autoreview assessed before finishing. */
function ownFinishAbout(review: ReviewRecord) {
  const { following } = review;
  const lastRound =
    following.rounds.findLast(({ reviewId }) => reviewId !== null)?.reviewId ?? null;
  const chatAnswers = Object.entries(following.chatAnswers).sort(([a], [b]) => a.localeCompare(b));
  const read = Object.entries(following.read).sort(([a], [b]) => a.localeCompare(b));
  return [review.head, lastRound, [...following.handled].sort(), chatAnswers, read];
}

/** What the agent found that needs the owner now. */
export function attentionOf(review: ReviewRecord, moment: Moment): Attention[] {
  if (!isFollowed(review)) return [];
  const { following } = review;
  const threads = new Map(concernThreads(review).map((thread) => [thread.id, thread]));
  const points = new Map(openPoints(review).map((point) => [point.id, point]));
  const calls: Attention[] = concernsOf(review, moment)
    .filter(isCall)
    .map((concern) => {
      const { id } = concern;
      const thread = threads.get(id);
      if (!thread) return { key: pointCallKey(points.get(id)!, review), concern };
      const { replies, resolved } = stateOfThread(thread, review);
      const own = ownKey(thread, review);
      const answers = following.concerns[id]?.answers ?? [];
      const outside = answers.length > 0 ? [[...answers].sort()] : [];
      return { key: JSON.stringify([id, own, replies, resolved, ...outside]), concern };
    });
  const advice = adviceOf(review, moment);
  if (!advice) return calls;
  const { outcome } = advice;
  const { assessment } = following;
  // The questions on the concerns say it already, but not a question outside them.
  if (outcome === 'ask_owner' && !moment.round && !assessment!.authorAsks && calls.length > 0)
    return calls;
  const about =
    outcome === 'ask_owner'
      ? assessment!.comments
      : outcome === 'approve' && review.isOwn
        ? ownFinishAbout(review)
        : review.head;
  const key = JSON.stringify([
    outcome,
    lastReviewAt(review),
    // The owner knows after the first call that a new review is due.
    ...(outcome === 'review_again' ? [] : [about]),
    ...(moment.round ? [moment.round] : []),
  ]);
  return [...calls, { key, advice }];
}

/**
 * The open review request of the author, or null while the agent can still go through it. When
 * it is due, the owner hears again of everything that needs them, unless a notification since the
 * request said it.
 */
export function requestCall(
  review: ReviewRecord,
  moment: Moment,
): { key: string; isDue: boolean } | null {
  const at = openRequest(review);
  if (at === null || awaitsRequest(review, moment.now)) return null;
  return { key: requestKey(at), isDue: dueReminder(review, moment) === null };
}

/** The notification about an approval that sessionhub sent. */
export const approvedAlert = (
  { sessionId, slug, number }: ReviewRecord,
  { reason }: Approval,
): SessionAlert => ({
  sessionId,
  title: `${slug} #${number}: Approved for you`,
  body: firstLine(reason),
  tab: 'reviews',
});

/** The notification about a review that names a problem after an approval, or null for another. */
export const problemAlert = (
  { sessionId, slug, number }: ReviewRecord,
  { problem }: Round,
): SessionAlert | null =>
  problem
    ? {
        sessionId,
        title: `${slug} #${number}: ${problem.approvedBy === 'agent' ? 'Approval taken back' : 'A problem after your approval'}`,
        body: firstLine(problem.reason),
        tab: 'reviews',
      }
    : null;

/** One notification about `calls`. */
export function attentionAlert(review: ReviewRecord, calls: Attention[]): SessionAlert | null {
  if (calls.length === 0) return null;
  const { sessionId, slug, number, following } = review;
  const label = `${slug} #${number}`;
  const concerns = calls.flatMap(({ concern }) => concern ?? []);
  const advice = calls.find((call) => call.advice)?.advice;
  if (concerns.length === 0) {
    const { outcome, reason } = advice!;
    return {
      sessionId,
      title: `${label}: ${adviceText(outcome, review.isOwn)}`,
      body: firstLine(reason),
      tab: outcome === 'review_again' || outcome === 'finish_review' ? 'changes' : 'reviews',
      advice: outcome,
    };
  }
  const [first] = concerns;
  const needsYou = new Set(concerns.map(({ id }) => id));
  const threads = concernThreads(review).filter(({ id }) => needsYou.has(id));
  const points = openPoints(review).filter(({ id }) => needsYou.has(id));
  const ids = new Set([
    ...threads.flatMap((thread) => thread.comments.map(({ id }) => id)),
    ...points.flatMap(({ since }) =>
      since.flatMap((match) => (match.kind === 'comment' ? match.id : [])),
    ),
  ]);
  const comments = newComments(review)
    .filter(({ id }) => ids.has(id))
    .map(({ id, entry }) => ({ id, entry }));
  return {
    sessionId,
    review: { comments, concerns: concerns.map(({ id }) => id) },
    ...(concerns.length === 1
      ? {
          title: `${label}: your concern ${threads[0] ? `on ${threads[0].path} ` : ''}needs you`,
          body: firstLine(following.concerns[first!.id]!.note),
        }
      : {
          title: `${label}: ${concerns.length} concerns need you`,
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
  { agentRuns, now }: Pick<Moment, 'agentRuns' | 'now'>,
): NewComment[] {
  const { notifiedComments, following } = review;
  const { handled, held } = following;
  return newComments(review).filter((comment) => {
    const { id, key, notifies } = comment;
    if (!notifies || handled.includes(key)) return false;
    if (!agentRuns || notifiedComments.includes(id) || !awaitsAssessment(comment, review))
      return true;
    return now - (held[key] ?? now) >= ASSESS_MS;
  });
}
