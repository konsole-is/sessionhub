import {
  isAutoreviewText,
  type ConcernFix,
  type HostComment,
  type HostReview,
  type HostReviewThread,
  type PointMatch,
  type ReviewEvent,
  type ReviewOutcome,
  type ReviewPermission,
  type ReviewPoint,
} from '@sessionhub/protocol';
import { isSameText } from '../hosts/code-host.ts';
import { textId } from '../sessions/text-id.ts';
import type { ReviewRecord } from '../store/store.ts';
import type { ConcernMark } from './concerns.ts';

const MINUTE = 60_000;

/** How long a comment waits for the agent before the owner hears of it without an assessment. */
export const ASSESS_MS = 10 * MINUTE;

/** How long the author must push nothing before a pull request with an answer to everything is done. */
const QUIET_MS = 30 * MINUTE;

/** The part of a thread that an assessment depends on. */
export interface ThreadState {
  /** Each comment of someone else, with the time of its last edit. */
  replies: string[];
  resolved: boolean;
}

/** What the agent last heard about the pull request. */
export interface Heard {
  head: string;
  base: string;
  baseRefName: string;
  /** `ReviewRecord.coveredReview` then. */
  review: string | null;
  /** The threads of the owner that someone answered or resolved, by id. */
  threads: Record<string, ThreadState>;
  /** The ids of the concerns that someone answered or resolved after the owner last wrote in them. */
  answered?: string[];
  /** The key of what the owner wrote in each concern, by the id of the concern. */
  own: Record<string, string>;
  /** The comments and reviews of the author on the whole pull request, as in `ThreadState`. */
  comments: string[];
  externalComments?: string[];
  /** The `commentKey` of each comment of the owner on the whole pull request. */
  ownReplies: string[];
  /** The comments of the owner on the whole pull request, as `OwnerComment.key`. */
  ownComments?: string[];
  /** The points that the owner changed, as `pointKey`. */
  points?: string[];
  /** The marks of the owner, as `markKey`. */
  marks?: string[];
  /** The reviews of the owner that are dismissed, by id. */
  dismissed: string[];
  changeRequests?: { ids: string[]; versions?: Record<string, string>; requested?: true };
  /** When someone last requested a review of the owner, or null for no open request. */
  request: number | null;
  /** What the owner settled or removed by hand, as `settledByOwner`. */
  settled?: string | null;
}

/** A point of a comment of the owner, as sessionhub keeps it. */
export interface Point extends ReviewPoint {
  /** The ids of the comments that the owner took out of `since`. */
  unmatched: string[];
  /** When the owner last marked, removed, restored or corrected it, or null for never. */
  changedAt: number | null;
}

/** What the agent decided about one concern, and the state of the thread that it is about. */
export interface ConcernAssessment extends ThreadState {
  decision: 'settled' | 'waiting' | 'ask_owner';
  note: string;
  fix?: ConcernFix;
  /** The first line of the commit that `fix` names. */
  fixSubject?: string;
  suggestedReply?: string;
  /** An agent that runs the review sends `suggestedReply` in its next review. */
  sends?: true;
  /** The agent opened it again after it settled it, and the author wrote nothing in between. */
  broken?: true;
  /** The author waits for an answer of the owner. */
  authorAsks: boolean;
  /**
   * The `commentKey` of each comment of the author on the whole pull request that answered this
   * thread after the last comment of the owner in it.
   */
  answers?: string[];
  /** Someone answered or resolved it then. That comment can be gone now. */
  answered?: boolean;
  /** sessionhub resolved the thread for the agent, and nobody reopened it since. */
  closed?: true;
  /** The key of what the owner wrote in it, as the agent knew it. */
  own: string | null;
  /** `Following.code` then. */
  code: string;
  at: number;
  /** When the agent first found the last thing that the author did about it. */
  progressAt?: number;
}

/** A concern after an assessment. `since` is the one of a point, and null for a thread. */
export interface AssessedConcern {
  found: ConcernAssessment;
  since: PointMatch[] | null;
}

/** What the author wrote about a concern, and the commits that belong to it. */
function doneIn({ found, since }: AssessedConcern): string[] {
  if (!since) return [...found.replies, ...(found.answers ?? [])];
  const keys = new Map(found.replies.map((key) => [keyedComment(key), key]));
  // A rebase gives a commit another id, and keeps its subject.
  return since.flatMap((match) =>
    match.kind === 'commit' ? `commit ${match.subject}` : (keys.get(match.id) ?? []),
  );
}

/** The `progressAt` of `now`, which comes after `before`. */
export function progressAtOf(before: AssessedConcern | null, now: AssessedConcern): number {
  const { found } = now;
  if (!before) return found.at;
  const { decision, own, fix, fixSubject, resolved } = before.found;
  const { progressAt = before.found.at } = before.found;
  const staysSettled = decision === 'settled' && found.decision === 'settled';
  if (staysSettled && own === found.own) return progressAt;
  const known = new Set(doneIn(before));
  const isNew =
    (found.decision === 'settled' && decision !== 'settled') ||
    (found.fix && !fix) ||
    (fixSubject && found.fixSubject && found.fixSubject !== fixSubject) ||
    (found.resolved && !resolved) ||
    doneIn(now).some((key) => !known.has(key));
  return isNew ? found.at : progressAt;
}

/** What the agent said about the whole pull request, and the commits that it is about. */
export interface Assessment {
  head: string;
  base: string;
  baseRefName: string;
  outcome: ReviewOutcome;
  reason: string;
  authorDone: boolean;
  authorAsks: boolean;
  /** The ids of the outstanding concerns, only when they account for all remaining work. */
  blockingConcerns?: string[];
  /** The ids of the concerns that the agent asked the owner about. */
  asked: string[];
  /** `Heard.comments` that the agent knew. */
  comments: string[];
  /** `Heard.ownReplies` then. */
  ownReplies: string[];
  /** The answers to comments outside the concerns, which go out in the next review of the agent. */
  replies?: Array<{ comment: string; body: string }>;
  at: number;
}

/** A review that sessionhub sent for the owner, or is about to send. */
export interface AutomaticReview {
  /** Null until the host answered. */
  reviewId: string | null;
  head: string;
  /** How many comments on lines it has. Missing for none. */
  commentCount?: number;
  /** The ids of the reviews of the owner before it. */
  known: string[];
}

/** An approval after the assessment of `assessedAt`. */
export interface Approval extends AutomaticReview {
  reason: string;
  assessedAt: number;
  sentAt?: number;
  base?: string;
  baseRefName?: string;
  /** The manual review still awaiting confirmation when the agent sent this approval. */
  supersedes?: string;
  /** Missing for an approval without a text. */
  body?: string;
}

/** A reminder of open concerns, after the assessment of `assessedAt`. */
export interface Reminder extends AutomaticReview {
  body: string;
  /** When the author made the review request that it answers. */
  requestAt: number;
  assessedAt: number;
}

/** A reply of an agent that runs the review. */
export interface RoundReply {
  /** A `comment` is one of the author on the whole pull request, outside the concerns. */
  kind: 'thread' | 'point' | 'comment';
  /** The id of the thread, the point or the comment. */
  id: string;
  /** The text as it went out. Only the one in a thread has the label. */
  body: string;
}

/** A review with the comments of an agent that runs the review, after the assessment of `assessedAt`. */
export interface Round extends AutomaticReview {
  body: string;
  /** How many comments on lines and replies in threads it has. */
  commentCount: number;
  assessedAt: number;
  /** The ids of the review comments of the session that it sends. */
  comments: number[];
  /** The `at` of the proposed overall comment that it sends, or null without one. */
  overallAt: number | null;
  /** The text of that overall comment. */
  overall?: string;
  /** The points of that overall comment. Missing when the whole text is one. */
  points?: string[];
  replies?: RoundReply[];
  /**
   * Set when it names a problem after an approval that still counted: who approved, and what the
   * agent found. After an approval of the agent, the review requests changes.
   */
  problem?: { approvedBy: 'agent' | 'owner'; reason: string };
}

/** A comment that tells the author what is open, before the owner posts it. */
export interface UpdateDraft {
  /** `asked` until the agent wrote it. */
  state: 'asked' | 'ready';
  /** When the owner asked for it. */
  at: number;
  /** The `at` of the draft that `body` comes from, when that is an earlier one. */
  textAt?: number;
  /** Markdown. Empty when nothing is left for the author, or when no draft was there before. */
  body: string;
  /** The line about what waits for the owner, or null without such a concern. */
  decisions: string | null;
  /** `updateBasis` when the owner asked for the text in `body`. */
  basis: string;
  /** `updateBasis` when the owner asked for the text that the agent works on. */
  askedBasis?: string;
}

/** An update that sessionhub sent, until it knows its comment. */
export interface SentUpdate {
  /** The `textAtOf` its draft. */
  draft: number;
  /** When sessionhub first sent it. */
  since: number;
  /** When sessionhub last sent it. A retry sends it only when the host does not have it. */
  at: number;
  body: string;
  /** The ids of the comments that were there before it. */
  known: string[];
}

/** What sessionhub keeps to follow a pull request after the owner's review. */
export interface Following {
  /** Feedback at closure can still block approval after the host edits or removes it. */
  atClosure?: {
    at: number;
    unreadAt?: number;
    unreadAuthorThreads?: Record<string, number>;
    unknownReview?: true;
    concerns?: { approvalId: string; blocking: string[] };
    originals: Record<string, { body: string; editedAt?: number | null }>;
  };
  /** The last unconfirmed review from the app, excluding submissions of replies alone. */
  submitted?: { id: string; event: ReviewEvent; head?: string };
  deferredApproval?: { id: string; baseRefName: string; tip: string | null };
  approvalThreads?: { reviewId: string; known: string[] };
  approvedDiff?: {
    reviewId: string;
    head: string;
    base: string;
    baseRefName: string;
    unconfirmed?: true;
  };
  /** Null until the owner chose, which is the same as `ask`. */
  permission: ReviewPermission | null;
  /** Oldest first. */
  approvals: Approval[];
  /** How often the host refused the approval after the assessment of `assessedAt`. */
  refused: { assessedAt: number; tries: number; error: string } | null;
  /** Whether the author gets reminders. Null until the owner chose, which is the same as false. */
  remind: boolean | null;
  /** Oldest first. */
  reminders: Reminder[];
  /** How often the host refused the reminder after the request of `requestAt`. */
  reminderRefused: { requestAt: number; tries: number } | null;
  /** The reviews of an agent that ran the review, oldest first. */
  rounds: Round[];
  /**
   * What the agent proposed for its next review: the ids of the comments, whether the proposed
   * overall comment belongs to it, the points of that one as in `Round`, and the assessment that
   * ended it, or null before that one.
   */
  round: { comments: number[]; overall: boolean; points?: string[]; assessedAt: number | null };
  /** How often the host refused the review after the assessment of `assessedAt`. */
  roundRefused: { assessedAt: number; tries: number; error: string } | null;
  /**
   * The texts of the last review that the agent tried to send, until the host has it. The host can
   * keep them in a review that nobody submitted.
   */
  leftTexts: string[] | null;
  /**
   * When the owner last answered the agent in the chat about a concern, by its id. `WIDE` is about
   * the comments outside the concerns.
   */
  chatAnswers: Record<string, number>;
  /** The ids of the suggestions that the owner had a say in, by an edit or in a discussion. */
  editedSuggestions: number[];
  update: UpdateDraft | null;
  /** The updates on their way to the host, and the ones for which its answer got lost. */
  sentUpdates: SentUpdate[];
  /** When sessionhub sent each update, by the id of its comment. */
  updates: Record<string, number>;
  /** Null until the agent heard of the pull request after the first review. */
  heard: Heard | null;
  /** Since when something waits for an assessment, or null when nothing does. */
  owedSince: number | null;
  /** When the agent got the message that it did not answer yet. */
  askedAt: number | null;
  /** The number of the last message, or 0 before the first one. */
  message: number;
  assessment: Assessment | null;
  /** By the id of the concern. */
  concerns: Record<string, ConcernAssessment>;
  points: Point[];
  /** `OwnerComment.key` of each comment of the owner as the agent went through it, by its id. */
  read: Record<string, string>;
  /** It gets another value each time the changes of the pull request itself change. */
  code: string;
  /** `code` at the owner's last review. */
  reviewedCode: string;
  /** The base branch at the owner's last review, or null while sessionhub does not know it. */
  reviewedBaseRef: string | null;
  retargetedAt?: number;
  /** When sessionhub last pinned a new head. */
  headAt: number;
  /** When sessionhub first held back each comment for an assessment, by its `commentKey`. */
  held: Record<string, number>;
  /** The ids of the comments that the owner posted from sessionhub. */
  sentReplies?: string[];
  /** The ids of the reviews that the owner submitted from sessionhub. */
  ownReviews?: string[];
  /** A review of the diff whose text and threads the host no longer lists. */
  emptyReviewId?: string;
  /** The ids of the threads that the owner resolved from sessionhub. */
  resolvedThreads?: string[];
  /** The `commentKey` of each comment that an assessment covers. */
  handled: string[];
  /** What the owner got a notification about: an `Attention`, a `requestCall` or an approval. */
  notified: string[];
}

/** In place of the id of a concern: all comments of the author outside the concerns. */
export const WIDE = '';

export const NO_ROUND: Following['round'] = { comments: [], overall: false, assessedAt: null };

export const NOT_FOLLOWED: Following = {
  permission: null,
  approvals: [],
  refused: null,
  remind: null,
  reminders: [],
  reminderRefused: null,
  rounds: [],
  round: NO_ROUND,
  roundRefused: null,
  leftTexts: null,
  chatAnswers: {},
  editedSuggestions: [],
  update: null,
  sentUpdates: [],
  updates: {},
  heard: null,
  owedSince: null,
  askedAt: null,
  message: 0,
  assessment: null,
  concerns: {},
  points: [],
  read: {},
  code: '',
  reviewedCode: '',
  reviewedBaseRef: null,
  headAt: 0,
  held: {},
  handled: [],
  notified: [],
};

/** Whether the agent proposed comments that did not go out. */
const hasOpenRound = ({ round }: Following) => round.comments.length > 0 || round.overall;

/**
 * `following` after a new review of the owner that covers `covered`. The agent did not know that
 * review, so what it did not answer yet is due again.
 */
export const afterReview = (
  following: Following,
  covered: Pick<Following, 'reviewedCode' | 'reviewedBaseRef'>,
): Following => ({
  ...following,
  ...covered,
  assessment: null,
  askedAt: null,
  // The comments of the agent that did not go out need another message too.
  owedSince: following.owedSince === null && !hasOpenRound(following) ? null : Date.now(),
});

/** Whether the owner submitted another review since `heard`. */
export const isOvertaken = (heard: Heard | null, { coveredReview }: ReviewRecord) =>
  heard !== null && coveredReview !== null && heard.review !== coveredReview;

/** When others could first see `comment`. */
export const shownAt = (comment: Pick<HostComment, 'createdAt' | 'publishedAt'>) =>
  comment.publishedAt ?? comment.createdAt;

export const published = (thread: HostReviewThread) =>
  thread.comments.filter(({ pending }) => !pending);

export function discussion({
  hostData,
  hostThreads,
}: Pick<ReviewRecord, 'hostData' | 'hostThreads'>) {
  const { comments, reviews, sentReviews } = hostData;
  return [
    ...comments,
    ...reviews,
    ...sentReviews,
    ...hostThreads.flatMap((thread) => thread.comments),
  ];
}

function editsAtClosure(
  review: ReviewRecord,
  at: number,
  previous?: ReviewRecord,
): Following['atClosure'] {
  const saved = (previous ?? review).following.atClosure;
  const prior = saved?.at === at ? saved : undefined;
  const edits = discussion(review).filter((entry) => (entry.editedAt ?? 0) > at);
  if (!edits.length) return prior;
  const edited = new Set(edits.map(({ id }) => id));
  let additions: NonNullable<Following['atClosure']> | undefined;
  for (const { id, body, editedAt } of previous ? discussion(previous) : []) {
    if (!edited.has(id) || prior?.originals[id] || (editedAt ?? 0) > at) continue;
    additions ??= { ...prior, at, originals: { ...prior?.originals } };
    additions.originals[id] = { body, editedAt };
  }
  const snapshot = additions ?? prior;
  if (
    !snapshot?.unknownReview &&
    edits.some(
      (entry) =>
        'submittedAt' in entry &&
        entry.submittedAt <= at &&
        !entry.author.bot &&
        (entry.author.login === review.author || entry.author.login === review.hostData.viewer) &&
        !snapshot?.originals[entry.id],
    )
  )
    return { at, originals: {}, ...snapshot, unknownReview: true };
  return snapshot;
}

/** All reviews while open, then only those submitted by closure, including later dismissals. */
export function reviewsByClosure(review: ReviewRecord, reviews = review.hostData.sentReviews) {
  const at = review.hostData.closedAt ?? review.endedAt;
  return at === null ? reviews : reviews.filter(({ submittedAt }) => submittedAt <= at);
}

/** Limit feedback to the closed discussion without hiding later activity in the review view. */
export function discussionAtClosure(review: ReviewRecord, previous?: ReviewRecord): ReviewRecord {
  const { hostData, following } = review;
  const at = hostData.closedAt ?? review.endedAt;
  if (at === null) return review;
  const atClosure = editsAtClosure(review, at, previous);
  const before = <T extends HostComment | HostReview>(entries: T[]): T[] => {
    return entries.flatMap((entry) => {
      const submitted = 'submittedAt' in entry ? entry.submittedAt : shownAt(entry);
      if (submitted > at) return [];
      if ((entry.editedAt ?? 0) <= at) return [entry];
      const original = atClosure?.originals[entry.id];
      if (original) return [{ ...entry, body: original.body, editedAt: original.editedAt }];
      if ('submittedAt' in entry) return [{ ...entry, body: '', editedAt: undefined }];
      return [{ ...entry, body: '' }];
    });
  };
  return {
    ...review,
    following: { ...following, atClosure },
    hostData: {
      ...hostData,
      comments: before(hostData.comments),
      reviews: before(hostData.reviews).filter(({ body }) => body.trim() !== ''),
      sentReviews: before(hostData.sentReviews),
    },
    hostThreads: review.hostThreads
      .map((thread) => {
        const { resolved, resolvedBy } = hostData.threadResolutionsAtClosure?.[thread.id] ?? thread;
        return { ...thread, resolved, resolvedBy, comments: before(thread.comments) };
      })
      .filter((thread) => thread.comments.length > 0),
  };
}

/** The fields of a review needed to distinguish autoreview, owner, and author on the host. */
export type ReviewIdentity = Pick<
  ReviewRecord,
  'isOwn' | 'author' | 'coveredReview' | 'hostData' | 'following'
>;

/** Whether the owner wrote the pull request of `review`. */
export const isOwnReview = ({
  isOwn,
  author,
  hostData: { viewer },
}: Pick<ReviewRecord, 'isOwn' | 'author' | 'hostData'>): boolean =>
  isOwn || (viewer !== null && author === viewer);

/** Whether autoreview runs or has sent a round on the owner's own pull request. */
export const isOwnAutoreview = (
  review: Pick<ReviewRecord, 'isOwn' | 'author' | 'hostData' | 'following'>,
): boolean =>
  isOwnReview(review) && (isAutoreview(review.following) || review.following.rounds.length > 0);

/** Whether `commentId` was posted by the owner from sessionhub. */
export const isSentReply = (
  commentId: string,
  following: Pick<Following, 'sentReplies'>,
): boolean => following.sentReplies?.includes(commentId) ?? false;

/** Whether `reviewId` was submitted by the owner from sessionhub. */
export const isSubmittedReview = (
  reviewId: string | null | undefined,
  review: Pick<ReviewRecord, 'following'>,
): boolean => reviewId != null && (review.following.ownReviews?.includes(reviewId) ?? false);

/** Whether `comment` in `thread` was posted by autoreview rather than by the author. */
export function isAutoreviewComment(
  comment: HostComment,
  thread: HostReviewThread,
  review: Pick<ReviewRecord, 'hostData' | 'following'>,
): boolean {
  const { viewer } = review.hostData;
  if (viewer === null || comment.author.login !== viewer) return false;
  const reviewId =
    comment.reviewId ?? (published(thread)[0]?.id === comment.id ? thread.reviewId : null);
  if (reviewId !== null && review.following.rounds.some((round) => round.reviewId === reviewId))
    return true;
  return isAutoreviewText(comment.body);
}

/** Whether `comment` in `thread` was written by the owner from sessionhub on an own autoreview. */
function isOwnSessionComment(
  comment: HostComment,
  thread: HostReviewThread,
  review: ReviewIdentity,
): boolean {
  const { viewer } = review.hostData;
  if (viewer === null || comment.author.login !== viewer) return false;
  if (isSentReply(comment.id, review.following)) return true;
  const reviewId =
    comment.reviewId ?? (published(thread)[0]?.id === comment.id ? thread.reviewId : null);
  return isSubmittedReview(reviewId, review);
}

/** Whether `comment` in `thread` belongs to the reviewer side. */
export const isReviewerComment = (
  comment: HostComment,
  thread: HostReviewThread,
  review: ReviewIdentity,
): boolean =>
  isOwnAutoreview(review)
    ? isAutoreviewComment(comment, thread, review) || isOwnSessionComment(comment, thread, review)
    : comment.author.login === review.hostData.viewer;

/** Whether the reviewer side resolved `thread`. */
export function resolvedByReviewer(thread: HostReviewThread, review: ReviewIdentity): boolean {
  if (!thread.resolved) return false;
  const { viewer } = review.hostData;
  if (viewer === null || thread.resolvedBy !== viewer) return false;
  if (!isOwnAutoreview(review)) return true;
  return (
    review.following.concerns[thread.id]?.closed === true ||
    (review.following.resolvedThreads?.includes(thread.id) ?? false)
  );
}

/** The comments of other people in `thread`. A bot does not act for the author. */
export const byOthers = (thread: HostReviewThread, review: ReviewIdentity) =>
  published(thread).filter(
    (comment) => !comment.author.bot && !isReviewerComment(comment, thread, review),
  );

/** The newest comment of the reviewer in `thread`, with what came before and after it. */
export function aroundLastOwn(thread: HostReviewThread, review: ReviewIdentity) {
  const comments = published(thread).sort((a, b) => shownAt(a) - shownAt(b));
  const at = comments.findLastIndex((comment) => isReviewerComment(comment, thread, review));
  return { own: comments[at], before: comments.slice(0, at), after: comments.slice(at + 1) };
}

/** The comments of other people in `thread` after the newest one of the reviewer. */
export const newAnswers = (thread: HostReviewThread, review: ReviewIdentity) =>
  aroundLastOwn(thread, review).after.filter(
    (comment) => !comment.author.bot && !isReviewerComment(comment, thread, review),
  );

/** Whether someone answered in `thread` after the newest comment of the reviewer. */
export const isAnswered = (thread: HostReviewThread, review: ReviewIdentity) =>
  newAnswers(thread, review).length > 0;

/** The id with the edit time, or a text hash for reviews and comments without an edit field. */
export function commentKey(entry: HostComment | HostReview): string {
  const version =
    'submittedAt' in entry || entry.editedAt === undefined
      ? textId(entry.body)
      : (entry.editedAt ?? '');
  return `${entry.id}@${version}`;
}

/** The id of the comment that `commentKey` made `key` from. */
export const keyedComment = (key: string) => key.slice(0, key.lastIndexOf('@'));

/** The comments and reviews of the author on the whole pull request. */
export function authorComments(review: ReviewIdentity) {
  const { author, hostData, following } = review;
  const { viewer, comments, reviews, sentReviews } = hostData;
  if (author === viewer) {
    if (!isOwnAutoreview(review)) return [];
    const automatic = new Set(
      [...following.rounds, ...following.reminders, ...following.approvals].map(
        ({ reviewId }) => reviewId,
      ),
    );
    return [
      ...comments.filter(
        ({ id, author: by, body }) =>
          by.login === author &&
          !(id in following.updates) &&
          !isSentReply(id, following) &&
          !isAutoreviewText(body),
      ),
      ...sentReviews.filter(
        ({ id, body }) =>
          body.trim() !== '' &&
          !isSubmittedReview(id, review) &&
          !automatic.has(id) &&
          !isAutoreviewText(body),
      ),
    ];
  }
  return [...comments, ...reviews].filter((each) => each.author.login === author);
}

/** Whether the reply that the agent gave for the concern `id` in the assessment of `at` went out. */
export const isReplySent = ({ rounds }: Following, id: string, at: number) =>
  rounds.some(
    ({ reviewId, assessedAt, replies = [] }) =>
      reviewId !== null && assessedAt === at && replies.some((reply) => reply.id === id),
  );

/** The texts that an agent that ran the review replied in the thread `threadId`. */
const repliesIn = (threadId: string, { rounds }: Following) =>
  rounds.flatMap(({ replies = [] }) =>
    replies.flatMap(({ kind, id, body }) => (kind === 'thread' && id === threadId ? body : [])),
  );

/** The comments in `thread` that the owner wrote, and no agent that ran the review replied. */
export function writtenByOwner(thread: HostReviewThread, review: ReviewIdentity): HostComment[] {
  if (isOwnAutoreview(review))
    return published(thread).filter((comment) => isOwnSessionComment(comment, thread, review));
  const {
    hostData: { viewer },
    following,
  } = review;
  const replies = repliesIn(thread.id, following);
  return published(thread).filter(
    ({ author, body }) =>
      author.login === viewer && !replies.some((reply) => isSameText(reply, body)),
  );
}

/** The key of the comments of the owner in `thread`, as `writtenByOwner`, or null without one. */
export const ownKey = (thread: HostReviewThread, review: ReviewIdentity): string | null =>
  writtenByOwner(thread, review).map(commentKey).join(' ') || null;

/** Whether `now` has a comment of `before` after an edit. Each is a `commentKey` or an `ownKey`. */
export function isRewritten(before: string | null, now: string | null): boolean {
  const known = new Map(before?.split(' ').map((key) => [keyedComment(key), key]));
  return (now?.split(' ') ?? []).some((key) => (known.get(keyedComment(key)) ?? key) !== key);
}

/** The ids of the comments in `now` that are not in `before`. Each is an `ownKey`. */
export function addedIn(before: string | null, now: string | null): string[] {
  const known = new Set(before?.split(' ').map(keyedComment));
  return (now?.split(' ') ?? []).map(keyedComment).filter((id) => !known.has(id));
}

/** Whether a comment of `before` is not in `now` any more. Each is a list of `commentKey`. */
export function hasLost(before: string[], now: string[]): boolean {
  const ids = new Set(now.map(keyedComment));
  return before.some((key) => !ids.has(keyedComment(key)));
}

export const stateOfThread = (thread: HostReviewThread, review: ReviewIdentity): ThreadState => ({
  replies: byOthers(thread, review).map(commentKey),
  resolved: thread.resolved,
});

export const NO_ANSWER: ThreadState = { replies: [], resolved: false };

export const sameState = (a: ThreadState, b: ThreadState) =>
  a.resolved === b.resolved &&
  a.replies.length === b.replies.length &&
  a.replies.every((key, index) => key === b.replies[index]);

/** The key of the comment that the owner marked as a whole, or null for a point of the agent. */
export function wholeKey(
  { by, commentId }: Point,
  { hostData: { comments, sentReviews } }: Pick<ReviewRecord, 'hostData'>,
): string | null {
  if (by !== 'you') return null;
  const marked = [...comments, ...sentReviews].find(({ id }) => id === commentId);
  return marked ? `${marked.id}@${textId(marked.body)}` : null;
}

/** When each comment on the whole pull request was made, by its id. */
export const commentTimes = ({
  hostData: { comments, reviews, sentReviews },
}: Pick<ReviewRecord, 'hostData'>) =>
  new Map([
    ...comments.map(({ id, createdAt }) => [id, createdAt] as const),
    ...[...reviews, ...sentReviews].map(({ id, submittedAt }) => [id, submittedAt] as const),
  ]);

/** The comments `ids` on the whole pull request that came after the reviewer last wrote in `thread`. */
export function laterAnswers(
  review: ReviewIdentity,
  thread: HostReviewThread,
  ids: string[],
): string[] {
  const { own } = aroundLastOwn(thread, review);
  const times = commentTimes(review);
  const since = own ? shownAt(own) : 0;
  return ids.filter((id) => (times.get(id) ?? 0) > since);
}

/** The ids of the comments on the whole pull request that the agent matched to `thread`. */
export const matchedAnswers = (review: ReviewIdentity, thread: HostReviewThread): string[] =>
  laterAnswers(
    review,
    thread,
    (review.following.concerns[thread.id]?.answers ?? []).map(keyedComment),
  );

/** Whether `thread` and what the agent matched to it are as `found` knew them. */
export function isSameThread(
  found: ConcernAssessment,
  thread: HostReviewThread,
  review: ReviewIdentity,
): boolean {
  const now = new Set(authorComments(review).map(commentKey));
  return (
    sameState(found, stateOfThread(thread, review)) &&
    (found.answers ?? []).every((key) => now.has(key))
  );
}

/**
 * The key of what the owner wrote about a point, and what belongs to it since. A review in which an
 * agent replied to the point also starts what came since, but it is not in the key.
 */
export function aroundLastOwnIn(point: Point, review: ReviewIdentity) {
  const { since } = point;
  const { viewer, comments, sentReviews } = review.hostData;
  const ownAuto = isOwnAutoreview(review);
  const sent = new Set(
    ownAuto
      ? review.following.rounds.flatMap(({ reviewId }) => (reviewId === null ? [] : reviewId))
      : sentReviews.map(({ id }) => id),
  );
  const byOwner = new Map(
    comments
      .filter(({ id, author }) =>
        ownAuto ? isSentReply(id, review.following) : author.login === viewer,
      )
      .map((comment) => [comment.id, commentKey(comment)]),
  );
  const at = since.findLastIndex(
    (match) => match.kind === 'comment' && (byOwner.has(match.id) || sent.has(match.id)),
  );
  const keys = [
    wholeKey(point, review),
    ...since.flatMap((match) => (match.kind === 'comment' ? (byOwner.get(match.id) ?? []) : [])),
  ];
  const times = commentTimes(review);
  const askedAt = times.get(point.commentId) ?? 0;
  // The agent can match a comment from before the request, which is no answer to it.
  const after = since
    .slice(at + 1)
    .filter((match) => match.kind === 'commit' || (times.get(match.id) ?? askedAt) >= askedAt);
  return { own: keys.filter((key) => key !== null).join(' ') || null, after };
}

/** Whether the author edited or deleted a comment of `known`, as `commentKey`, about a point. */
function isAnswerChanged(known: string[], { since }: Point, review: ReviewIdentity): boolean {
  const matched = new Set(since.map((match) => (match.kind === 'comment' ? match.id : '')));
  const now = new Set(authorComments(review).map(commentKey));
  return known.some((key) => matched.has(keyedComment(key)) && !now.has(key));
}

/** Whether `found` still says something about `point`. Only the agent can match a new comment. */
export const isAboutPoint = (found: ConcernAssessment, point: Point, review: ReviewIdentity) =>
  found.own === aroundLastOwnIn(point, review).own &&
  !isAnswerChanged(found.replies, point, review);

/** Whether `found` is about `thread` as it is now. */
export const isAbout = (
  found: ConcernAssessment,
  thread: HostReviewThread,
  review: ReviewIdentity,
) => isSameThread(found, thread, review) && found.own === ownKey(thread, review);

/** Whether `mark` knew `comment` as it is now. */
export const isKnown = (mark: ConcernMark, comment: Parameters<typeof commentKey>[0]) =>
  // Older versions stored the ids only.
  mark.known.includes(commentKey(comment)) || mark.known.includes(comment.id);

/** Whether nobody but the owner changed `thread` since the decision `mark`. */
export function holds(
  mark: ConcernMark,
  thread: HostReviewThread,
  review: ReviewIdentity,
): boolean {
  if (!byOthers(thread, review).every((comment) => isKnown(mark, comment))) return false;
  if (mark.group === 'settled') return !mark.resolved || thread.resolved;
  return mark.resolved === thread.resolved;
}

/**
 * Whether the decision `mark` on `point` is still current. Only the agent can say if a new comment
 * is about the point, so a settled one ends only with a change of such a comment, or of `own`.
 */
export function holdsForPoint(mark: ConcernMark, point: Point, review: ReviewIdentity): boolean {
  if (mark.group === 'waiting')
    return authorComments(review).every((answer) => isKnown(mark, answer));
  return (
    !isRewritten(mark.own ?? null, aroundLastOwnIn(point, review).own) &&
    !isAnswerChanged(mark.known, point, review)
  );
}

/** Whether the agent runs the review, and sessionhub sends its comments. */
export const isAutoreview = ({ permission }: Following) => permission === 'autoreview';

/**
 * Whether the agent assesses each change of the pull request: from the first review on, or from
 * the start when the owner allows an approval without it or lets the agent run the review.
 */
export function isFollowed(review: ReviewRecord): boolean {
  const { reviewedHead, endedAt, following } = review;
  if (endedAt !== null) return false;
  return (
    reviewedHead !== null ||
    (review.isOwn && following.assessment !== null) ||
    following.permission === 'without_review' ||
    isAutoreview(following) ||
    following.rounds.length > 0 ||
    following.approvals.length > 0 ||
    ownApproval(review) !== null
  );
}

/** The reviews on the host from the account of the owner, without the reminders and the rounds. */
export const reviewsOfOwner = (review: ReviewIdentity) => {
  const { sentReviews } = review.hostData;
  const { reminders, rounds } = review.following;
  const automatic = new Set([...reminders, ...rounds].map(({ reviewId }) => reviewId));
  if (isOwnAutoreview(review))
    return sentReviews.filter(({ id }) => isSubmittedReview(id, review) && !automatic.has(id));
  return sentReviews.filter(({ id }) => !automatic.has(id));
};

/** When the owner last submitted a review, or 0. A reminder is none, and neither is a round. */
export const lastReviewAt = (review: ReviewIdentity) =>
  Math.max(0, ...reviewsOfOwner(review).map(({ submittedAt }) => submittedAt));

/** When the author last got a review of the owner or of an agent that ran the review, or 0. */
export const lastRoundAt = (review: ReviewIdentity) => {
  const ids = new Set(review.following.rounds.map(({ reviewId }) => reviewId));
  return Math.max(
    lastReviewAt(review),
    ...review.hostData.sentReviews
      .filter(({ id }) => ids.has(id))
      .map(({ submittedAt }) => submittedAt),
  );
};

/**
 * When the author last requested a review after the last one that they got, or null. A reminder
 * ends the request on the host, but not here.
 */
export function requestedAt(review: ReviewIdentity): number | null {
  const { reviewRequest } = review.hostData;
  const at = Math.max(
    reviewRequest?.by === review.author ? reviewRequest.at : 0,
    review.following.reminders.at(-1)?.requestAt ?? 0,
  );
  return at > lastRoundAt(review) ? at : null;
}

/** Whether a reminder answered the review request of `requestAt`. */
export const isReminded = ({ following }: Pick<ReviewRecord, 'following'>, requestAt: number) =>
  following.reminders.some((reminder) => reminder.requestAt === requestAt);

/** Whether an approval of the owner counts on the host. */
export function approvalCounts({
  head,
  hostData,
}: Pick<ReviewRecord, 'head' | 'hostData'>): boolean {
  const { sentReviews, reviewRequest, headNeedsApproval } = hostData;
  const last = sentReviews.findLast(({ state }) => state !== 'commented');
  if (last?.state !== 'approved' || (reviewRequest?.at ?? 0) > last.submittedAt) return false;
  // Some repositories want an approval of the last push, and keep showing the older one.
  return !headNeedsApproval || last.commitOid === head;
}

/** Who gave the approval that counts on the host, or null without one. */
export function approvedBy(
  review: Pick<ReviewRecord, 'head' | 'hostData' | 'following'>,
): 'agent' | 'owner' | null {
  // A new review request does not end the approval on the host.
  if (!approvalCounts({ ...review, hostData: { ...review.hostData, reviewRequest: null } }))
    return null;
  const last = review.hostData.sentReviews.findLast(({ state }) => state !== 'commented');
  return review.following.approvals.some(({ reviewId }) => reviewId === last!.id)
    ? 'agent'
    : 'owner';
}

/** The owner's approving review, excluding automatic approvals, or null. */
export function ownApproval({
  hostData: { sentReviews },
  following: { approvals, rounds },
}: Pick<ReviewRecord, 'hostData' | 'following'>): HostReview | null {
  const automatic = new Set([...approvals, ...rounds].map(({ reviewId }) => reviewId));
  const last = sentReviews.findLast(({ id, state }) => state !== 'commented' && !automatic.has(id));
  return last?.state === 'approved' ? last : null;
}

/**
 * When the owner last approved the pull request, or null when a dismissal or a later request for
 * changes ended that. An approval that sessionhub sent is none: the owner did not look then.
 */
export const approvedAt = (review: Pick<ReviewRecord, 'hostData' | 'following'>): number | null =>
  ownApproval(review)?.submittedAt ?? null;

/** Whether the owner's approval came after this unedited change request in the same second. */
export function supersededRequest(
  sent: HostReview[],
  id: string | null,
  approval: HostReview | null,
): boolean {
  if (!approval || !id) return false;
  const index = sent.findIndex((entry) => entry.id === id);
  const request = sent[index];
  return (
    request?.state === 'changes_requested' &&
    request.author.login === approval.author.login &&
    request.submittedAt === approval.submittedAt &&
    !request.editedAt &&
    index < sent.findIndex((entry) => entry.id === approval.id)
  );
}

/** Whether people wrote or edited all of `comments` before the time `at`. */
const allBefore = (comments: HostComment[], at: number) =>
  comments.every((each) => Math.max(shownAt(each), each.editedAt ?? 0) < at);

/** `allBefore` for the comments and reviews `ids` on the whole pull request. */
export function allWideBefore(
  ids: string[],
  { hostData: { comments, reviews, sentReviews } }: Pick<ReviewRecord, 'hostData'>,
  at: number,
): boolean {
  return (
    allBefore(
      comments.filter(({ id }) => ids.includes(id)),
      at,
    ) &&
    [...reviews, ...sentReviews].every(
      ({ id, submittedAt, editedAt }) =>
        !ids.includes(id) || Math.max(submittedAt, editedAt ?? 0) < at,
    )
  );
}

/**
 * Whether the owner approved the pull request with `thread` as it is now. What they wrote in the
 * approving review itself is a new request, so it does not count.
 */
export function isApprovedThread(thread: HostReviewThread, review: ReviewIdentity): boolean {
  const approval = ownApproval(review);
  return (
    approval !== null &&
    // The host can date the comments of a review before its submission.
    thread.reviewId !== approval.id &&
    published(thread).every((comment, index) => {
      if (comment.author.bot) return true;
      const at = approval.submittedAt;
      if ((comment.editedAt ?? 0) >= at) return false;
      const posted = shownAt(comment);
      if (posted !== at) return posted < at;
      const id = comment.reviewId ?? (index === 0 ? thread.reviewId : null);
      return (
        comment.author.login === approval.author.login &&
        supersededRequest(review.hostData.sentReviews, id, approval)
      );
    }) &&
    allWideBefore(matchedAnswers(review, thread), review, approval.submittedAt)
  );
}

/** `isApprovedThread` for a point, which the owner can also change in sessionhub. */
export function isApprovedPoint(
  { commentId, since, changedAt }: Point,
  review: Pick<ReviewRecord, 'hostData' | 'following'>,
): boolean {
  const approval = ownApproval(review);
  if (!approval || (changedAt ?? 0) >= approval.submittedAt) return false;
  const matched = since.flatMap((match) => (match.kind === 'comment' ? match.id : []));
  if (!supersededRequest(review.hostData.sentReviews, commentId, approval)) matched.push(commentId);
  return allWideBefore(matched, review, approval.submittedAt);
}

/** Whether an assessment that is due since `following.owedSince` can still arrive in time. */
export const awaitsAgent = ({ owedSince, askedAt }: Following, now: number) =>
  owedSince !== null && now - (askedAt ?? owedSince) < ASSESS_MS;

/** When the author made the review request that no reminder answered, or null. */
export function openRequest(review: ReviewIdentity) {
  const at = requestedAt(review);
  return at === null || isReminded(review, at) ? null : at;
}

/** The entry in `following.notified` for a notification since the request of `requestAt`. */
export const requestKey = (requestAt: number) => JSON.stringify(['request', requestAt]);

/**
 * Whether the open request can still lead to a reminder in place of a notification: the owner
 * did not hear of it, and the agent can still go through it in time.
 */
export function awaitsRequest(review: ReviewIdentity, now: number): boolean {
  const { following } = review;
  const request = openRequest(review);
  if (request === null || following.notified.includes(requestKey(request))) return false;
  return following.owedSince === null
    ? following.heard?.request !== request
    : awaitsAgent(following, now);
}

/** When the author last said that the work is ready for another look, or 0. */
export function saidReadyAt(
  review: ReviewIdentity & Pick<ReviewRecord, 'hostThreads'>,
  now: number,
): number {
  const { author, hostData, hostThreads, following } = review;
  const { assessment } = following;
  const wrote = [
    ...authorComments(review).map((each) => ({
      times: 'submittedAt' in each ? [each.submittedAt] : [shownAt(each), each.editedAt ?? 0],
    })),
    ...hostThreads
      .flatMap((thread) => byOthers(thread, review))
      .filter((each) => each.author.login === author)
      .map((each) => ({ times: [shownAt(each), each.editedAt ?? 0] })),
  ];
  const said = assessment?.authorDone
    ? wrote.flatMap(({ times }) => times).filter((time) => time <= assessment.at)
    : [];
  const requested = awaitsRequest(review, now) ? null : requestedAt(review);
  return Math.max(requested ?? 0, hostData.readyAt ?? 0, ...said);
}

/** When the reviewer asked for more in the resolved `thread`, as `mark` says, or null. */
export function askedMoreAt(
  thread: HostReviewThread,
  mark: ConcernMark | undefined,
  review: ReviewIdentity,
): number | null {
  const { own } = aroundLastOwn(thread, review);
  return own && thread.resolved && mark?.group === 'waiting' && mark.resolved ? shownAt(own) : null;
}

/**
 * Whether the author said since the last review that the work is ready, or there was no review yet.
 * The owner can have asked for more after that. A review request that a reminder answered or can
 * answer does not count.
 */
export function saysReady(
  review: ReviewIdentity & Pick<ReviewRecord, 'reviewedHead'>,
  now: number,
): boolean {
  const { following, hostData } = review;
  const { approvals, rounds } = following;
  if (review.reviewedHead === null && approvals.length + rounds.length === 0) return true;
  if (openRequest(review) !== null && !awaitsRequest(review, now)) return true;
  return (hostData.readyAt ?? 0) > lastRoundAt(review) || !!following.assessment?.authorDone;
}

/**
 * Whether the author finished the work on the owner's concerns, `threads` and `points`. A commit
 * alone does not say so, and neither does what they said before the owner asked for more.
 */
export function authorDone(
  review: ReviewIdentity & Pick<ReviewRecord, 'hostThreads' | 'concernMarks' | 'reviewedHead'>,
  { threads, points }: { threads: HostReviewThread[]; points: Point[] },
  now: number,
): boolean {
  const { following, concernMarks, hostData } = review;
  const { viewer } = hostData;
  const isReady = saysReady(review, now);
  if (viewer === null) return isReady;
  const byAuthor = new Set(authorComments(review).map(({ id }) => id));
  const settled = (id: string, isCurrent: (found: ConcernAssessment) => boolean) => {
    const found = following.concerns[id];
    return found?.decision === 'settled' && isCurrent(found);
  };
  const isHandled = (thread: HostReviewThread) => {
    const mark = concernMarks[thread.id];
    const asksMore = mark?.group === 'waiting' && mark.resolved;
    return (
      (thread.resolved && !asksMore) ||
      (mark?.group === 'settled' && holds(mark, thread, review)) ||
      settled(thread.id, (found) => isAbout(found, thread, review)) ||
      isApprovedThread(thread, review) ||
      isAnswered(thread, review) ||
      matchedAnswers(review, thread).length > 0
    );
  };
  if (isReady) {
    const readyAt = saidReadyAt(review, now);
    return threads.every((thread) => {
      const askedAt = askedMoreAt(thread, concernMarks[thread.id], review);
      return askedAt === null || readyAt > askedAt || isHandled(thread);
    });
  }
  return (
    now - following.headAt >= QUIET_MS &&
    threads.every(isHandled) &&
    points.every((point) => {
      const { after } = aroundLastOwnIn(point, review);
      const mark = concernMarks[point.id];
      return (
        (mark?.group === 'settled' && holdsForPoint(mark, point, review)) ||
        settled(point.id, (found) => isAboutPoint(found, point, review)) ||
        isApprovedPoint(point, review) ||
        after.some((match) => match.kind === 'comment' && byAuthor.has(match.id))
      );
    })
  );
}
