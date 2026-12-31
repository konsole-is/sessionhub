import type { ConcernGroup, HostReviewThread, ReviewConcern } from '@sessionhub/protocol';
import type { ReviewRecord } from '../store/store.ts';
import {
  addedIn,
  approvedAt,
  aroundLastOwn,
  aroundLastOwnIn,
  askedMoreAt,
  authorComments,
  authorDone,
  awaitsAgent,
  awaitsRequest,
  byOthers,
  commentKey,
  holds,
  holdsForPoint,
  isAbout,
  isAboutPoint,
  isApprovedPoint,
  isApprovedThread,
  isAutoreview,
  isFollowed,
  isKnown,
  isReplySent,
  isReviewerComment,
  isRewritten,
  isSameThread,
  keyedComment,
  newAnswers,
  ownKey,
  published,
  requestedAt,
  resolvedByReviewer,
  sameState,
  saidReadyAt,
  saysReady,
  stateOfThread,
  writtenByOwner,
  type ConcernAssessment,
  type Following,
  type Heard,
  type Point,
  type ReviewIdentity,
  type ThreadState,
} from './following.ts';
import { openPoints, pointKey, stateOfPoint } from './points.ts';

/** What the owner last decided about a concern, and what the thread held then. */
export interface ConcernMark {
  group: Exclude<ConcernGroup, 'needs_you'>;
  resolved: boolean;
  /** The `commentKey` of each comment of other people that sessionhub knew. */
  known: string[];
  /** What the owner wrote about a point then, as `aroundLastOwnIn` says. */
  own?: string | null;
  at: number;
  /** `Following.code` then. */
  code: string;
  /** The owner reopened the thread from sessionhub, and nobody resolved it since. */
  reopened?: true;
}

/** The marks of a review, by the id of the concern. */
export type ConcernMarks = Record<string, ConcernMark>;

/** Names a decision of the owner on the concern `id`. */
export const markKey = (id: string, { at }: ConcernMark) => `${id}@${at}`;

/** Whether the owner did something with the concern `id` after the message `heard` to the agent. */
export function isChangedSince(
  heard: Heard,
  { concernMarks }: Pick<ReviewRecord, 'concernMarks'>,
  { id, point }: { id: string; point?: Point | undefined },
): boolean {
  const mark = concernMarks[id];
  if (mark && heard.marks && !heard.marks.includes(markKey(id, mark))) return true;
  return !!point && point.changedAt !== null && !heard.points?.includes(pointKey(point));
}

/** The mark for `thread` as it is now, at the changes `code` of the pull request. */
export const markOf = (
  thread: HostReviewThread,
  review: ReviewIdentity,
  group: ConcernMark['group'],
  code = '',
): ConcernMark => ({
  group,
  resolved: thread.resolved,
  known: byOthers(thread, review).map(commentKey),
  at: Date.now(),
  code,
});

/** The mark for `point` of `review` as it is now. */
export const markOfPoint = (
  review: ReviewIdentity,
  point: Point,
  group: ConcernMark['group'],
): ConcernMark => ({
  group,
  resolved: false,
  known: authorComments(review).map(commentKey),
  own: aroundLastOwnIn(point, review).own,
  at: Date.now(),
  code: review.following.code,
});

/** The group of `thread` by its comments, its state on the host and the last decision `mark`. */
function plainGroup(
  thread: HostReviewThread,
  review: ReviewIdentity & Pick<ReviewRecord, 'concernMarks'>,
  mark: ConcernMark | undefined,
): ConcernGroup {
  const answers = newAnswers(thread, review);
  if (thread.resolved) {
    // Data from before sessionhub read who resolved a thread. The next read of the host adds it.
    if (thread.resolvedBy === undefined) return 'settled';
    if (!resolvedByReviewer(thread, review)) return 'needs_you';
    // Without a mark of the resolved thread, nothing says if a comment came after the resolve.
    const isLater = mark?.resolved && answers.some((answer) => !isKnown(mark, answer));
    return isLater ? 'needs_you' : 'settled';
  }
  return answers.length > 0 ? 'needs_you' : 'waiting';
}

/**
 * The group that the assessment `found` gives, while the author is `done` with it or not.
 * `reopens` says that sessionhub opens the thread again if someone resolved it.
 */
function assessedGroup(found: ConcernAssessment, done: boolean, reopens: boolean): ConcernGroup {
  if (found.decision === 'settled') return 'settled';
  // The author sees a resolved thread as closed, so nobody goes on with it.
  const asks = found.decision === 'ask_owner' || (found.resolved && !reopens);
  return asks && (found.authorAsks || done) ? 'needs_you' : 'waiting';
}

/** Whether the comment `id` was there at the assessment `found`. */
const knew = (found: ThreadState, id: string) =>
  found.replies.some((key) => keyedComment(key) === id);

/** Whether the reviewer started `thread`, and others can see it. */
export const isConcern = (thread: HostReviewThread, review: ReviewIdentity) => {
  const first = published(thread)[0];
  return (
    review.hostData.viewer !== null &&
    first !== undefined &&
    isReviewerComment(first, thread, review)
  );
};

/**
 * The marks of a review whose host threads become `threads`. A mark of a resolved thread goes when
 * someone reopened it, and `reopened` goes when someone resolved it. A thread that someone else
 * resolved gets a mark when the owner answered in it on the host since the stored threads.
 */
export function marksAfterRead(
  review: ReviewIdentity & Pick<ReviewRecord, 'hostThreads' | 'concernMarks'>,
  threads: HostReviewThread[],
): ConcernMarks {
  const { viewer } = review.hostData;
  if (viewer === null) return review.concernMarks;
  const stored = new Map(review.hostThreads.map((thread) => [thread.id, thread]));
  const marks = { ...review.concernMarks };
  for (const thread of threads) {
    const before = stored.get(thread.id);
    const { resolvedBy } = before ?? {};
    // Another person can resolve it again between two reads.
    const isOther = resolvedBy !== undefined && resolvedBy !== thread.resolvedBy;
    const reopened = !thread.resolved || (before?.resolved && isOther);
    if (reopened && marks[thread.id]?.resolved) delete marks[thread.id];
    if (thread.resolved && !before?.resolved && marks[thread.id]?.reopened) {
      const { reopened: _, ...mark } = marks[thread.id]!;
      marks[thread.id] = mark;
    }
    if (reopened || !before?.resolved || !isConcern(thread, review)) continue;
    const mark = marks[thread.id];
    if (mark && holds(mark, thread, review)) continue;
    if (plainGroup(thread, review, mark) !== 'needs_you') continue;
    const last = aroundLastOwn(thread, review);
    if (!last.own || published(before).some(({ id }) => id === last.own?.id)) continue;
    if (!writtenByOwner(thread, review).some(({ id }) => id === last.own?.id)) continue;
    const then = { ...thread, comments: last.before };
    marks[thread.id] = markOf(then, review, 'waiting', review.following.code);
  }
  return marks;
}

/** The assessments `concerns` after a read of `threads`: `closed` ends when a thread is open. */
export function withReopened(
  concerns: Following['concerns'],
  threads: HostReviewThread[],
): Following['concerns'] {
  const reopened = threads.filter(({ id, resolved }) => !resolved && concerns[id]?.closed);
  const entries = reopened.map(({ id }) => {
    const { closed: _, ...found } = concerns[id]!;
    return [id, found] as const;
  });
  return entries.length > 0 ? { ...concerns, ...Object.fromEntries(entries) } : concerns;
}

/** `resolvedThreads` after a read of `threads`, dropping threads that are open or resolved by another user. */
export function resolvedThreadsAfter(
  resolvedThreads: string[] | undefined,
  threads: HostReviewThread[],
  viewer: string | null,
): string[] | undefined {
  if (!resolvedThreads?.length) return resolvedThreads;
  const dropped = new Set(
    threads
      .filter((thread) => !thread.resolved || thread.resolvedBy !== viewer)
      .map(({ id }) => id),
  );
  const kept = resolvedThreads.filter((id) => !dropped.has(id));
  return kept.length === resolvedThreads.length ? resolvedThreads : kept;
}

/** The threads of `review` that the reviewer started, in the order of the host. */
export const concernThreads = (review: ReviewIdentity & Pick<ReviewRecord, 'hostThreads'>) =>
  review.hostThreads.filter((thread) => isConcern(thread, review));

/** What `concernsOf` needs to know about a thread or a point. */
interface Subject {
  concern: Pick<ReviewConcern, 'id' | 'kind'>;
  state: ThreadState;
  /** The owner closed it on the host. */
  closed: boolean;
  /** The key of what the owner wrote in it, or null. */
  own: string | null;
  /** The last comment in it is of the owner. */
  answered: boolean;
  /** Whether nobody but the owner changed anything since `found`. */
  isUnchanged: (found: ConcernAssessment) => boolean;
  /** Whether `found` still says something without another assessment. */
  isAbout: (found: ConcernAssessment) => boolean;
  /** The owner approved the pull request with it as it is now. */
  approved: boolean;
  /** Whether the decision `mark` of the owner is still current. */
  holds: (mark: ConcernMark) => boolean;
  /**
   * Whether someone answered or resolved it after the last comment of the owner, as `found` knew
   * it. `mark` is the last decision of the owner, also when it is no longer current.
   */
  isAnswered: (found: ThreadState, mark: ConcernMark | undefined) => boolean;
  /** When the owner asked for more after someone resolved it, as `mark` says, or null. */
  askedMoreAt: (mark: ConcernMark | undefined) => number | null;
  /** The group without an assessment, when the last decision `mark` is no longer current. */
  plain: (mark: ConcernMark | undefined) => ConcernGroup;
}

function threadSubject(thread: HostReviewThread, review: ReviewRecord): Subject {
  const byReviewer = resolvedByReviewer(thread, review);
  const byAgent = byReviewer && review.following.concerns[thread.id]?.closed === true;
  const last = published(thread).at(-1);
  return {
    concern: { id: thread.id, kind: 'thread' },
    state: stateOfThread(thread, review),
    closed: byReviewer && !byAgent,
    own: ownKey(thread, review),
    answered: last !== undefined && isReviewerComment(last, thread, review),
    approved: isApprovedThread(thread, review),
    isUnchanged: (found) => isSameThread(found, thread, review),
    isAbout: (found) => isAbout(found, thread, review),
    holds: (mark) => holds(mark, thread, review),
    isAnswered: (found, mark) =>
      // The host does not say when someone resolved it, but the mark of a reply does.
      (found.resolved && !byReviewer && !mark?.resolved) ||
      newAnswers(thread, review).some(({ id }) => knew(found, id)),
    askedMoreAt: (mark) => askedMoreAt(thread, mark, review),
    // The host names the owner for it, and the owner decided nothing.
    plain: (mark) => plainGroup(byAgent ? { ...thread, resolved: false } : thread, review, mark),
  };
}

function pointSubjects(review: ReviewRecord): Subject[] {
  const state = stateOfPoint(review);
  const byAuthor = new Set(authorComments(review).map(({ id }) => id));
  return openPoints(review).map((point) => ({
    concern: { id: point.id, kind: 'point' },
    state,
    closed: false,
    own: aroundLastOwnIn(point, review).own,
    answered: false,
    approved: isApprovedPoint(point, review),
    isUnchanged: (found) => sameState(found, state),
    isAbout: (found) => isAboutPoint(found, point, review),
    holds: (mark) => holdsForPoint(mark, point, review),
    isAnswered: (found) =>
      aroundLastOwnIn(point, review).after.some(
        (match) => match.kind === 'comment' && byAuthor.has(match.id) && knew(found, match.id),
      ),
    askedMoreAt: () => null,
    plain: () => 'waiting',
  }));
}

const subjectsOf = (review: ReviewRecord) => [
  ...pointSubjects(review),
  ...concernThreads(review).map((thread) => threadSubject(thread, review)),
];

/** The ids of the assessed concerns that someone answered or resolved, as the agent knew them. */
export function answeredConcerns(review: ReviewRecord): Set<string> {
  const { concernMarks, following } = review;
  const answered = subjectsOf(review).filter(({ concern, isAnswered }) => {
    const found = following.concerns[concern.id];
    return found && isAnswered(found, concernMarks[concern.id]);
  });
  return new Set(answered.map(({ concern }) => concern.id));
}

/** The ids of the concerns that someone answered or resolved after the owner last wrote in them. */
export const answeredNow = (review: ReviewRecord): string[] =>
  subjectsOf(review)
    .filter(({ concern, state, isAnswered }) => isAnswered(state, review.concernMarks[concern.id]))
    .map(({ concern }) => concern.id);

/** The threads that the owner started and the points of their comments. */
export const concernParts = (review: ReviewRecord) => ({
  threads: concernThreads(review),
  points: openPoints(review),
});

/** The key of what the owner wrote in each concern, if anything, by the id of the concern. */
export function ownInConcerns(review: ReviewRecord): Record<string, string> {
  const { threads, points } = concernParts(review);
  return Object.fromEntries([
    ...threads.flatMap((thread) => {
      const own = ownKey(thread, review);
      return own === null ? [] : [[thread.id, own]];
    }),
    ...points.flatMap((point) => {
      const { own } = aroundLastOwnIn(point, review);
      return own === null ? [] : [[point.id, own]];
    }),
  ]);
}

/**
 * The threads that the owner started and the points of their comments, each with whose turn it
 * is, in the order of the host. `agentRuns` says that the agent of the session can assess them.
 * Without it, an answer of someone else in a thread needs the owner at once. An approval of the
 * owner settles what was open then. Nothing needs the owner after the pull request ended, and
 * `waiting` then says that the concern is not settled.
 */
export function concernsOf(
  review: ReviewRecord,
  { agentRuns = false, now = Date.now() }: { agentRuns?: boolean; now?: number } = {},
): ReviewConcern[] {
  const { hostData, concernMarks, following } = review;
  const { viewer } = hostData;
  if (viewer === null) return [];
  // A reminder names only the concerns that the author did nothing about. The owner gets the rest.
  const isReviewDue = requestedAt(review) !== null && !awaitsRequest(review, now);
  const done =
    isReviewDue || saysReady(review, now) || authorDone(review, concernParts(review), now);
  const waits = agentRuns && isFollowed(review) && awaitsAgent(following, now);
  const approval = approvedAt(review) ?? 0;
  const groupOf = (subject: Subject): ReviewConcern => {
    const { concern, state, closed, answered, isAbout: about, holds: isCurrent, plain } = subject;
    const mark = concernMarks[concern.id];
    const decided = mark && isCurrent(mark) ? mark : null;
    if (decided?.group === 'settled') return { ...concern, group: 'settled', settledBy: 'you' };
    const found = following.concerns[concern.id];
    const unchanged = found !== undefined && subject.isUnchanged(found);
    const byAgent = unchanged && found.decision === 'settled';
    if (closed && answered && !decided && !byAgent)
      return { ...concern, group: 'settled', settledBy: 'you' };
    const isReplied = found !== undefined && addedIn(found.own, subject.own).length > 0;
    const isNewer = !isReplied && (!decided || (found?.at ?? 0) >= decided.at);
    const newer = isNewer ? found : undefined;
    const isDue =
      isReplied ||
      (decided && !newer
        ? decided.code !== following.code
        : found
          ? !unchanged || found.code !== following.code || isRewritten(found.own, subject.own)
          : state.replies.length > 0 ||
            state.resolved ||
            following.code !== following.reviewedCode);
    const askedMoreAt = newer?.decision === 'waiting' ? subject.askedMoreAt(mark) : null;
    const isReady = done && (askedMoreAt === null || saidReadyAt(review, now) > askedMoreAt);
    const isDone =
      newer !== undefined && (isReady || (newer.answered ?? subject.isAnswered(newer, mark)));
    const reopens = isAutoreview(following) && newer?.sends === true;
    const assessed = newer ? assessedGroup(newer, isDone, reopens) : 'waiting';
    const isHeld =
      newer?.decision === 'ask_owner' &&
      newer.own === subject.own &&
      assessed === 'waiting' &&
      review.endedAt === null;
    const held = isHeld ? { held: true as const } : {};
    if (waits && isDue) {
      const group = closed && !newer ? 'settled' : assessed;
      return { ...concern, group, checking: true, ...held };
    }
    if (newer && about(newer)) {
      const { note, at, fix, suggestedReply } = newer;
      const group = assessed;
      return {
        ...concern,
        group,
        ...(note ? { note } : {}),
        assessedAt: at,
        ...(fix ? { fix } : {}),
        ...(suggestedReply && group !== 'settled' && !isReplySent(following, concern.id, at)
          ? { suggestedReply }
          : {}),
        ...(group === 'settled' ? { settledBy: 'agent' } : {}),
        ...held,
      };
    }
    if (decided) return { ...concern, group: decided.group };
    const group = plain(mark);
    return { ...concern, group, ...(group === 'settled' ? { settledBy: 'you' } : {}) };
  };
  return subjectsOf(review).map((subject) => {
    const concern = groupOf(subject);
    if (concern.group === 'settled') return concern;
    // The owner can open a concern again after the approval.
    if (subject.approved && (concernMarks[concern.id]?.at ?? 0) < approval)
      return { ...subject.concern, group: 'settled', settledBy: 'you' };
    return review.endedAt !== null ? { ...concern, group: 'waiting' } : concern;
  });
}
