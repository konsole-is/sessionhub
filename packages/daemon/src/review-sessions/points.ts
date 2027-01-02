import type { PointMatch, ReviewPoint } from '@sessionhub/protocol';
import { randomUUID } from 'node:crypto';
import { textId } from '../sessions/text-id.ts';
import type { ReviewRecord } from '../store/store.ts';
import {
  authorComments,
  commentKey,
  discussionAtClosure,
  editsAtClosure,
  isOwnAutoreview,
  isSentReply,
  isSubmittedReview,
  shownAt,
  type Following,
  type Point,
  type ReviewIdentity,
  type ThreadState,
} from './following.ts';

/** A comment of the owner on the whole pull request, or the overall comment of a sent review. */
export interface OwnerComment {
  id: string;
  kind: 'review' | 'comment';
  body: string;
  at: number;
  /** An edit makes another key. */
  key: string;
}

/**
 * The comments of the owner that can ask for something, oldest first. An update cannot. The
 * overall comment of an agent that ran the review counts as one of the owner.
 */
export function ownerComments(review: ReviewIdentity): OwnerComment[] {
  const { viewer, comments, sentReviews } = review.hostData;
  const { updates, approvals, reminders, rounds } = review.following;
  if (viewer === null) return [];
  const self = viewer === review.author;
  const automatic = isOwnAutoreview(review);
  const withOverall = new Set(
    rounds.filter(({ overallAt }) => overallAt !== null).map(({ reviewId }) => reviewId),
  );
  const withoutOverall = rounds.filter(({ overallAt }) => overallAt === null);
  const asksNothing = new Set(
    [...approvals, ...reminders, ...withoutOverall].map(({ reviewId }) => reviewId),
  );
  const found = [
    ...sentReviews
      .filter(({ id }) =>
        self
          ? isSubmittedReview(id, review) || (automatic && withOverall.has(id))
          : !asksNothing.has(id),
      )
      .map(({ id, body, submittedAt }) => ({ id, kind: 'review' as const, body, at: submittedAt })),
    ...comments
      .filter(
        ({ id, author }) =>
          author.login === viewer &&
          !(id in updates) &&
          (!self || (automatic && isSentReply(id, review.following))),
      )
      .map(({ id, body, createdAt }) => ({ id, kind: 'comment' as const, body, at: createdAt })),
  ];
  return found
    .map((each) => ({ ...each, body: each.body.replace(/\r\n?/g, '\n').trim() }))
    .filter(({ body }) => body !== '')
    .map((each) => ({ ...each, key: `${each.id}@${textId(each.body)}` }))
    .sort((a, b) => a.at - b.at);
}

/**
 * The comments of the owner that the agent did not go through as they are now. A reply about a
 * point belongs to that point. What an agent sent in a review is never one of them.
 */
export function unreadComments(review: ReviewIdentity) {
  const { read, points, rounds } = review.following;
  const byAgent = new Set(rounds.map(({ reviewId }) => reviewId));
  const matched = new Set(
    points.flatMap(({ since }) => since.map((each) => (each.kind === 'comment' ? each.id : ''))),
  );
  return ownerComments(review).filter(
    ({ id, key }) => read[id] !== key && !matched.has(id) && !byAgent.has(id),
  );
}

/** When the author or owner last left unassessed feedback on the whole pull request. */
export function lastUnreadFeedback(review: ReviewIdentity, unread = unreadComments(review)) {
  const { sentReviews, comments } = review.hostData;
  let latest = 0;
  for (const entry of authorComments(review)) {
    if (review.following.handled.includes(commentKey(entry))) continue;
    const at = 'submittedAt' in entry ? entry.submittedAt : shownAt(entry);
    latest = Math.max(latest, at, entry.editedAt ?? 0);
  }
  for (const { id, kind, at } of unread) {
    const source = kind === 'review' ? sentReviews : comments;
    const edited = source.find((entry) => entry.id === id)?.editedAt;
    latest = Math.max(latest, edited ?? at);
  }
  return latest;
}

/** Unread feedback stays with this closure even if someone later deletes the question. */
export function feedbackAtClosure(
  current: ReviewRecord,
  next: ReviewRecord,
): Following['atClosure'] {
  const at = next.hostData.closedAt ?? next.endedAt;
  if (at === null) return;
  const saved = editsAtClosure(current, next);
  if (next.isOwn) return saved;
  const discussion = discussionAtClosure({
    ...next,
    following: { ...next.following, atClosure: saved },
  });
  const unreadAt = lastUnreadFeedback(discussion);
  if (unreadAt <= (saved?.unreadAt ?? 0)) return saved;
  return { at, originals: {}, ...saved, unreadAt };
}

/**
 * The points whose comment is still there, also a removed one, in the order of the comments. A
 * point that the owner marked has the whole comment as it is now, or as it was at the removal.
 */
export function pointsOf(review: ReviewIdentity): Point[] {
  return ownerComments(review).flatMap(({ id, body }) =>
    review.following.points
      .filter(({ commentId }) => commentId === id)
      .map((point) =>
        point.by === 'you' && !point.removed ? { ...point, text: body, quote: body } : point,
      ),
  );
}

/**
 * `following` with the points of each overall comment that an agent sent in a review, so that they
 * are concerns like a comment on a line, and with each reply of the agent about a point. Call it
 * when the host gave a round its id.
 */
export function withRoundPoints(following: Following): Following {
  const known = new Set(following.points.map(({ commentId }) => commentId));
  const sent = following.rounds.filter(({ reviewId }) => reviewId !== null);
  // An older version stored only the body, with the label in its first line.
  const textIn = (body: string) => body.slice(body.indexOf('\n')).trim();
  const added = sent.flatMap(({ reviewId, overallAt, overall, points, body }): Point[] =>
    overallAt === null || known.has(reviewId!)
      ? []
      : (points ?? [overall ?? textIn(body)]).map((text) => ({
          id: newPointId(),
          commentId: reviewId!,
          text,
          quote: text,
          by: 'agent',
          since: [],
          unmatched: [],
          changedAt: null,
        })),
  );
  const points = following.points.map((point) => {
    const has = new Set(point.since.map((match) => (match.kind === 'comment' ? match.id : '')));
    const replies = sent.flatMap(({ reviewId, replies = [] }): PointMatch[] =>
      !has.has(reviewId!) && replies.some(({ id }) => id === point.id)
        ? [{ kind: 'comment', id: reviewId! }]
        : [],
    );
    return replies.length > 0 ? { ...point, since: [...point.since, ...replies] } : point;
  });
  return { ...following, points: [...points, ...added] };
}

export const newPointId = () => `point-${randomUUID().slice(0, 8)}`;

/** The points that are concerns of the owner. */
export const openPoints = (review: ReviewIdentity) =>
  pointsOf(review).filter(({ removed }) => !removed);

/** The state of every point: each comment of the author can belong to it. */
export const stateOfPoint = (review: ReviewIdentity): ThreadState => ({
  replies: authorComments(review).map(commentKey),
  resolved: false,
});

/** `following` with `point` in place of the one with its id, or at the end. */
export function withPoint(following: Following, point: Point): Following {
  const { points } = following;
  const isKnown = points.some(({ id }) => id === point.id);
  return {
    ...following,
    points: isKnown
      ? points.map((each) => (each.id === point.id ? point : each))
      : [...points, point],
  };
}

/** Names a change that the owner made to a point. */
export const pointKey = ({ id, changedAt }: Point) => `${id}@${changedAt}`;

/** What belongs to a point, without a comment that is gone. */
export function matchesNow(
  { since }: Point,
  { hostData: { comments, reviews, sentReviews } }: Pick<ReviewRecord, 'hostData'>,
): PointMatch[] {
  const ids = new Set([...comments, ...reviews, ...sentReviews].map(({ id }) => id));
  return since.filter((match) => match.kind === 'commit' || ids.has(match.id));
}

/** The point as the apps show it. */
export function publicPoint(point: Point, review: Pick<ReviewRecord, 'hostData'>): ReviewPoint {
  const { id, commentId, text, quote, by, removed } = point;
  return {
    id,
    commentId,
    text,
    quote,
    by,
    ...(removed ? { removed } : {}),
    since: matchesNow(point, review),
  };
}

const plain = (text: string) => text.replace(/\s+/g, ' ').trim();

/** Whether `quote` is in `body`. Only the space between the words can differ. */
export const hasQuote = (body: string, quote: string): boolean =>
  plain(quote) !== '' && plain(body).includes(plain(quote));

/** Whether `quote` is a part of `whole` and nowhere else in `body`. */
export const isOnlyIn = (body: string, whole: string, quote: string): boolean =>
  hasQuote(whole, quote) &&
  !plain(body)
    .split(plain(whole))
    .some((rest) => hasQuote(rest, quote));
