import type { PointMatch, ReviewPoint } from '@sessionhub/protocol';
import { textId } from '../sessions/text-id.ts';
import type { ReviewRecord } from '../store/store.ts';
import {
  authorComments,
  commentKey,
  reviewsOfOwner,
  type Following,
  type Point,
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

/** The comments of the owner that can ask for something, oldest first. An update cannot. */
export function ownerComments(
  review: Pick<ReviewRecord, 'author' | 'hostData' | 'following'>,
): OwnerComment[] {
  const { viewer, comments } = review.hostData;
  const { updates, approvals } = review.following;
  const approved = new Set(approvals.map(({ reviewId }) => reviewId));
  if (viewer === null || viewer === review.author) return [];
  const found = [
    ...reviewsOfOwner(review)
      .filter(({ id }) => !approved.has(id))
      .map(({ id, body, submittedAt }) => ({
        id,
        kind: 'review' as const,
        body,
        at: submittedAt,
      })),
    ...comments
      .filter(({ id, author }) => author.login === viewer && !(id in updates))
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
 * point belongs to that point.
 */
export function unreadComments(review: Pick<ReviewRecord, 'author' | 'hostData' | 'following'>) {
  const { read, points } = review.following;
  const matched = new Set(
    points.flatMap(({ since }) => since.map((each) => (each.kind === 'comment' ? each.id : ''))),
  );
  return ownerComments(review).filter(({ id, key }) => read[id] !== key && !matched.has(id));
}

/**
 * The points whose comment is still there, also a removed one, in the order of the comments. A
 * point that the owner marked has the whole comment as it is now, or as it was at the removal.
 */
export function pointsOf(review: Pick<ReviewRecord, 'author' | 'hostData' | 'following'>): Point[] {
  return ownerComments(review).flatMap(({ id, body }) =>
    review.following.points
      .filter(({ commentId }) => commentId === id)
      .map((point) =>
        point.by === 'you' && !point.removed ? { ...point, text: body, quote: body } : point,
      ),
  );
}

/** The points that are concerns of the owner. */
export const openPoints = (review: Pick<ReviewRecord, 'author' | 'hostData' | 'following'>) =>
  pointsOf(review).filter(({ removed }) => !removed);

/** The state of every point: each comment of the author can belong to it. */
export const stateOfPoint = (review: Pick<ReviewRecord, 'author' | 'hostData'>): ThreadState => ({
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
  { hostData: { comments, reviews } }: Pick<ReviewRecord, 'hostData'>,
): PointMatch[] {
  const ids = new Set([...comments, ...reviews].map(({ id }) => id));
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
