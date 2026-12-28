import type { ConcernGroup, HostReviewThread, ReviewConcern } from '@sessionhub/protocol';
import type { ReviewRecord } from '../store/store.ts';
import {
  aroundLastOwn,
  aroundLastOwnIn,
  authorComments,
  authorDone,
  awaitsAgent,
  byOthers,
  isAbout,
  isFollowed,
  lastOwn,
  newAnswers,
  published,
  requestedAt,
  sameState,
  stateOfThread,
  type ConcernAssessment,
  type ThreadState,
} from './following.ts';
import { openPoints, stateOfPoint } from './points.ts';

/** What the owner last decided about a concern, and what the thread held then. */
export interface ConcernMark {
  group: Exclude<ConcernGroup, 'needs_you'>;
  resolved: boolean;
  /** The ids of the comments of other people that sessionhub knew. */
  known: string[];
  at: number;
  /** `Following.code` then. */
  code: string;
  /** The owner reopened the thread from sessionhub, and nobody resolved it since. */
  reopened?: true;
}

/** The marks of a review, by the id of the concern. */
export type ConcernMarks = Record<string, ConcernMark>;

/** The mark for `thread` as it is now, at the changes `code` of the pull request. */
export const markOf = (
  thread: HostReviewThread,
  viewer: string,
  group: ConcernMark['group'],
  code = '',
): ConcernMark => ({
  group,
  resolved: thread.resolved,
  known: byOthers(thread, viewer).map(({ id }) => id),
  at: Date.now(),
  code,
});

/** The mark for a point of `review` as it is now. */
export const markOfPoint = (
  review: Pick<ReviewRecord, 'author' | 'hostData' | 'following'>,
  group: ConcernMark['group'],
): ConcernMark => ({
  group,
  resolved: false,
  known: authorComments(review).map(({ id }) => id),
  at: Date.now(),
  code: review.following.code,
});

/** Whether nobody but the owner changed `thread` since the decision `mark`. */
function holds(mark: ConcernMark, thread: HostReviewThread, viewer: string): boolean {
  if (!byOthers(thread, viewer).every(({ id }) => mark.known.includes(id))) return false;
  if (mark.group === 'settled') return !mark.resolved || thread.resolved;
  return mark.resolved === thread.resolved;
}

/** The group of `thread` by its comments, its state on the host and the last decision `mark`. */
function plainGroup(
  thread: HostReviewThread,
  viewer: string,
  mark: ConcernMark | undefined,
): ConcernGroup {
  const answers = newAnswers(thread, viewer);
  if (thread.resolved) {
    // Data from before sessionhub read who resolved a thread. The next read of the host adds it.
    if (thread.resolvedBy === undefined) return 'settled';
    if (thread.resolvedBy !== viewer) return 'needs_you';
    // Without a mark of the resolved thread, nothing says if a comment came after the resolve.
    const isLater = mark?.resolved && answers.some(({ id }) => !mark.known.includes(id));
    return isLater ? 'needs_you' : 'settled';
  }
  return answers.length > 0 ? 'needs_you' : 'waiting';
}

/** The group that the assessment `found` gives, while the author is `done` or not. */
function assessedGroup(found: ConcernAssessment, done: boolean): ConcernGroup {
  if (found.decision === 'settled') return 'settled';
  // The author sees a resolved thread as closed, so nobody goes on with it.
  const asks = found.decision === 'ask_owner' || found.resolved;
  return asks && (found.authorAsks || done) ? 'needs_you' : 'waiting';
}

/** Whether the owner `viewer` started `thread`, and others can see it. */
export const isConcern = (thread: HostReviewThread, viewer: string | null) =>
  viewer !== null && published(thread)[0]?.author.login === viewer;

/**
 * The marks of a review whose host threads become `threads`. A mark of a resolved thread goes when
 * someone reopened it, and `reopened` goes when someone resolved it. A thread that someone else
 * resolved gets a mark when the owner answered in it on the host since the stored threads.
 */
export function marksAfterRead(
  review: Pick<ReviewRecord, 'hostData' | 'hostThreads' | 'concernMarks' | 'following'>,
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
    if (reopened || !before?.resolved || !isConcern(thread, viewer)) continue;
    const mark = marks[thread.id];
    if (mark && holds(mark, thread, viewer)) continue;
    if (plainGroup(thread, viewer, mark) !== 'needs_you') continue;
    const last = aroundLastOwn(thread, viewer);
    if (!last.own || published(before).some(({ id }) => id === last.own?.id)) continue;
    const then = { ...thread, comments: last.before };
    marks[thread.id] = markOf(then, viewer, 'waiting', review.following.code);
  }
  return marks;
}

/** The threads of `review` that the owner started, in the order of the host. */
export const concernThreads = ({
  hostData: { viewer },
  hostThreads,
}: Pick<ReviewRecord, 'hostData' | 'hostThreads'>) =>
  hostThreads.filter((thread) => isConcern(thread, viewer));

/** What `concernsOf` needs to know about a thread or a point. */
interface Subject {
  concern: Pick<ReviewConcern, 'id' | 'kind'>;
  state: ThreadState;
  /** The owner closed it on the host. */
  closed: boolean;
  /** The last comment in it is of the owner. */
  answered: boolean;
  /** Whether `found` still says something without another assessment. */
  isAbout: (found: ConcernAssessment) => boolean;
  /** Whether the decision `mark` of the owner is still current. */
  holds: (mark: ConcernMark) => boolean;
  /** The group without an assessment, when the last decision `mark` is no longer current. */
  plain: (mark: ConcernMark | undefined) => ConcernGroup;
}

function threadSubject(thread: HostReviewThread, viewer: string): Subject {
  return {
    concern: { id: thread.id, kind: 'thread' },
    state: stateOfThread(thread, viewer),
    closed: thread.resolved && thread.resolvedBy === viewer,
    answered: published(thread).at(-1)?.author.login === viewer,
    isAbout: (found) => isAbout(found, thread, viewer),
    holds: (mark) => holds(mark, thread, viewer),
    plain: (mark) => plainGroup(thread, viewer, mark),
  };
}

function pointSubjects(review: ReviewRecord): Subject[] {
  const state = stateOfPoint(review);
  const answers = authorComments(review);
  return openPoints(review).map((point) => ({
    concern: { id: point.id, kind: 'point' },
    state,
    closed: false,
    answered: false,
    // Without the agent, nobody knows if a new comment of the author is about the point.
    isAbout: ({ own }) => own === aroundLastOwnIn(point, review).own,
    // Only the agent can say if a new comment is about the point, so a settled one stays settled.
    holds: ({ group, known }) =>
      group === 'settled' || answers.every((answer) => known.includes(answer.id)),
    plain: () => 'waiting',
  }));
}

/** The threads that the owner started and the points of their comments. */
export const concernParts = (review: ReviewRecord) => ({
  threads: concernThreads(review),
  points: openPoints(review),
});

/** The id of the newest comment of the owner in each concern that has one, by its id. */
export function ownInConcerns(review: ReviewRecord): Record<string, string> {
  const { threads, points } = concernParts(review);
  const { viewer } = review.hostData;
  return Object.fromEntries([
    ...threads.map((thread) => [thread.id, lastOwn(thread, viewer!)!.id]),
    ...points.flatMap((point) => {
      const { own } = aroundLastOwnIn(point, review);
      return own === null ? [] : [[point.id, own]];
    }),
  ]);
}

/**
 * The threads that the owner started and the points of their comments, each with whose turn it
 * is, in the order of the host. `agentRuns` says that the agent of the session can assess them.
 * Without it, an answer of someone else in a thread needs the owner at once.
 */
export function concernsOf(
  review: ReviewRecord,
  { agentRuns = false, now = Date.now() }: { agentRuns?: boolean; now?: number } = {},
): ReviewConcern[] {
  const { hostData, concernMarks, following } = review;
  const { viewer } = hostData;
  if (viewer === null) return [];
  // A reminder names only the concerns that the author did nothing about. The owner gets the rest.
  const done = requestedAt(review) !== null || authorDone(review, concernParts(review), now);
  const waits = agentRuns && isFollowed(review) && awaitsAgent(following, now);
  const subjects = [
    ...pointSubjects(review),
    ...concernThreads(review).map((thread) => threadSubject(thread, viewer)),
  ];
  return subjects.map((subject): ReviewConcern => {
    const { concern, state, closed, answered, isAbout: about, holds: isCurrent, plain } = subject;
    const mark = concernMarks[concern.id];
    const decided = mark && isCurrent(mark) ? mark : null;
    if (decided?.group === 'settled') return { ...concern, group: 'settled', settledBy: 'you' };
    const found = following.concerns[concern.id];
    const unchanged = found !== undefined && sameState(found, state);
    const byAgent = unchanged && found.decision === 'settled';
    if (closed && answered && !decided && !byAgent)
      return { ...concern, group: 'settled', settledBy: 'you' };
    const newer = !decided || (found?.at ?? 0) >= decided.at ? found : undefined;
    const isDue =
      decided && !newer
        ? decided.code !== following.code
        : found
          ? !unchanged || found.code !== following.code
          : state.replies.length > 0 || state.resolved || following.code !== following.reviewedCode;
    if (waits && isDue) {
      const group = newer ? assessedGroup(newer, done) : 'waiting';
      return { ...concern, group: closed && !newer ? 'settled' : group, checking: true };
    }
    if (newer && about(newer)) {
      const { note, at, fix, suggestedReply } = newer;
      const group = assessedGroup(newer, done);
      return {
        ...concern,
        group,
        ...(note ? { note } : {}),
        assessedAt: at,
        ...(fix ? { fix } : {}),
        ...(suggestedReply && group !== 'settled' ? { suggestedReply } : {}),
        ...(group === 'settled' ? { settledBy: 'agent' } : {}),
      };
    }
    if (decided) return { ...concern, group: decided.group };
    const group = plain(mark);
    return { ...concern, group, ...(group === 'settled' ? { settledBy: 'you' } : {}) };
  });
}
