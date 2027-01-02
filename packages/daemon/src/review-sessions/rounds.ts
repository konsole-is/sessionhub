import type { HostReview, HostReviewThread, ProposedReview } from '@sessionhub/protocol';
import { isSameText } from '../hosts/code-host.ts';
import { quoteStart } from '../review/review-service.ts';
import type { ReviewCommentRecord, ReviewRecord } from '../store/store.ts';
import { confirmed, MAX_TRIES } from './approval.ts';
import { concernThreads } from './concerns.ts';
import {
  approvedBy,
  authorComments,
  commentKey,
  isAbout,
  isAboutPoint,
  isAutoreview,
  isOwnAutoreview,
  isSentReply,
  keyedComment,
  lastReviewAt,
  shownAt,
  WIDE,
  writtenByOwner,
  type Assessment,
  type Following,
  type Point,
  type ReviewIdentity,
  type Round,
  type RoundReply,
} from './following.ts';
import { openPoints } from './points.ts';
import { matchesReviewDiff } from './pinned-diff.ts';

/** What the agent proposed for its next review, and the owner left alone. */
export interface UnsentRound {
  comments: ReviewCommentRecord[];
  overall: ProposedReview | null;
}

/** What goes out as the next review of the agent. */
export interface DueRound extends UnsentRound {
  replies: RoundReply[];
}

/**
 * Whether a comment that the agent proposes now goes out without the owner: it answers a message
 * to an agent that runs the review, and no request of the owner for suggestions.
 */
export const takesProposals = ({ following, suggestions }: ReviewRecord) =>
  isAutoreview(following) &&
  following.askedAt !== null &&
  following.round.assessedAt === null &&
  suggestions?.state !== 'asked';

export const isEmptyRound = ({ comments, overall }: UnsentRound) =>
  comments.length === 0 && overall === null;

/** The part of `unsent` that is about the pinned diff of `review`. */
export const atPins = (unsent: UnsentRound, review: ReviewRecord): UnsentRound => ({
  comments: unsent.comments.filter(
    ({ outdated, writtenAt }) => !outdated && writtenAt === review.head,
  ),
  overall: unsent.overall && matchesReviewDiff(unsent.overall, review) ? unsent.overall : null,
});

/** How many reviews of the agent reply about one concern before the owner must decide. */
const MAX_REPLIES = 3;

/**
 * Whether the agent replied `MAX_REPLIES` times about a concern, or outside the concerns without
 * one, since the owner last wrote there or answered in the chat.
 */
export function isReplyLimit(
  review: ReviewIdentity,
  concern: { id: string; thread?: HostReviewThread; point?: Point } | null,
): boolean {
  const { following, hostData } = review;
  const { chatAnswers, points, rounds, updates } = following;
  const inPoints = (ids: Point[]) =>
    new Set(
      ids.flatMap(({ since }) => since.map((each) => (each.kind === 'comment' ? each.id : ''))),
    );
  const matched = inPoints(concern?.point ? [concern.point] : points);
  const ownAuto = isOwnAutoreview(review);
  const own = concern?.thread
    ? writtenByOwner(concern.thread, review)
    : hostData.comments.filter(
        ({ id, author }) =>
          (ownAuto ? isSentReply(id, following) : author.login === hostData.viewer) &&
          !(id in updates) &&
          matched.has(id) === (concern !== null),
      );
  const from = Math.max(chatAnswers[concern?.id ?? WIDE] ?? 0, ...own.map(shownAt));
  const replied = rounds.filter(
    ({ assessedAt, replies = [] }) =>
      assessedAt >= from &&
      replies.some(({ kind, id }) => (concern ? id === concern.id : kind === 'comment')),
  );
  return replied.length >= MAX_REPLIES;
}

/**
 * The replies that go out after `assessment`. A concern that changed since then gets none, because
 * the agent did not see the change.
 */
function dueReplies(review: ReviewRecord, assessment: Assessment): RoundReply[] {
  const { following, concernMarks } = review;
  const replyTo = (
    kind: 'thread' | 'point',
    id: string,
    isCurrent: (found: (typeof following.concerns)[string]) => boolean,
  ): RoundReply[] => {
    const found = following.concerns[id];
    if (found?.at !== assessment.at || !found.sends || !found.suggestedReply) return [];
    if ((concernMarks[id]?.at ?? 0) > found.at || !isCurrent(found)) return [];
    return [{ kind, id, body: found.suggestedReply }];
  };
  const byAuthor = new Set(authorComments(review).map(commentKey));
  return [
    ...concernThreads(review).flatMap((thread) =>
      replyTo('thread', thread.id, (found) => isAbout(found, thread, review)),
    ),
    ...openPoints(review).flatMap((point) =>
      replyTo('point', point.id, (found) => isAboutPoint(found, point, review)),
    ),
    ...(assessment.replies ?? [])
      .filter(({ comment }) => byAuthor.has(comment))
      .map(({ comment, body }) => ({ kind: 'comment' as const, id: keyedComment(comment), body })),
  ];
}

/** Whether the host refused the review of the last assessment too often to try it again. */
const isRefused = ({ assessment, roundRefused: refused }: Following) =>
  refused !== null && refused.assessedAt === assessment?.at && refused.tries >= MAX_TRIES;

/** Why the review of the agent does not go out until the owner acts, or null. */
export function roundWait(review: ReviewRecord, unsent: UnsentRound): 'failed' | 'pending' | null {
  if (isAutoreview(review.following) && isRefused(review.following)) return 'failed';
  // sessionhub first looks if the pending review is one that it left there.
  const isHeld =
    review.pendingReview &&
    review.following.leftTexts === null &&
    dueRound({ ...review, pendingReview: false }, unsent);
  return isHeld ? 'pending' : null;
}

/**
 * What can go out as the next review of the agent, with what of `unsent` is current, or null: the
 * assessment that came after it must be about the pinned commits, and no review went out for that
 * assessment.
 */
export function dueRound(review: ReviewRecord, unsent: UnsentRound): DueRound | null {
  const { following, head, base, baseRefName } = review;
  const { assessment, round, rounds } = following;
  if (!isAutoreview(following) || review.endedAt !== null || review.pendingReview) return null;
  if (!assessment || round.assessedAt !== assessment.at || assessment.at <= lastReviewAt(review))
    return null;
  if (
    assessment.head !== head ||
    assessment.base !== base ||
    assessment.baseRefName !== baseRefName
  )
    return null;
  if (rounds.some(({ assessedAt }) => assessedAt === assessment.at)) return null;
  if (isRefused(following)) return null;
  const due = { ...atPins(unsent, review), replies: dueReplies(review, assessment) };
  return isEmptyRound(due) && due.replies.length === 0 ? null : due;
}

/** Whether the review `round` takes back an approval of the agent. */
export const requestsChanges = ({ problem }: Pick<Round, 'problem'>) =>
  problem?.approvedBy === 'agent';

/** The problem that `due` names after an approval that still counts, or null. */
export function problemOf(
  review: ReviewRecord,
  due: DueRound,
): NonNullable<Round['problem']> | null {
  const { concerns, assessment } = review.following;
  const by = approvedBy(review);
  const isNew = !isEmptyRound(due) || due.replies.some(({ id }) => concerns[id]?.broken);
  return by && isNew ? { approvedBy: by, reason: assessment!.reason } : null;
}

/** `rounds` after the host listed `listed`, as `confirmed` says. */
export const roundsAfter = (rounds: Round[], listed: HostReview[]) =>
  confirmed(
    rounds,
    listed,
    ({ state, body }, round) =>
      // Someone can dismiss a request for changes before this read.
      (requestsChanges(round)
        ? state === 'changes_requested' || state === 'dismissed'
        : state === 'commented') && isSameText(body, round.body),
  );

const counted = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;

/** The text of a review of the agent, without the label, from what `due` has on no line. */
export function roundText(due: DueRound, review: ReviewRecord): string {
  const inThreads = due.replies.filter(({ kind }) => kind === 'thread').length;
  const count = [
    ...(due.comments.length > 0
      ? [`left ${counted(due.comments.length, 'comment')} on the changes`]
      : []),
    ...(inThreads > 0 ? [`replied in ${counted(inThreads, 'discussion')}`] : []),
  ];
  const start = due.overall?.body ?? (count.length > 0 ? `I ${count.join(', and ')}.` : null);
  const points = new Map(openPoints(review).map((point) => [point.id, point.quote]));
  const comments = new Map(authorComments(review).map((each) => [each.id, each]));
  const answers = due.replies.flatMap(({ kind, id, body }) => {
    if (kind === 'thread') return [];
    const comment = comments.get(id);
    if (kind === 'comment') return quoteStart(comment!.author.login, comment!.body, body);
    return `> ${quotable(points.get(id)!).replaceAll('\n', '\n> ')}\n\n${body}`;
  });
  return [...(start === null ? [] : [start]), ...answers].join('\n\n');
}

/** The most characters of a point in the quote above its reply. */
const QUOTE_LIMIT = 500;

const quotable = (text: string) =>
  text.length > QUOTE_LIMIT ? `${text.slice(0, QUOTE_LIMIT).trimEnd()}…` : text;
