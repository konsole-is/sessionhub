import type { ConcernGroup, HostReviewThread, ReviewConcern } from '@sessionhub/protocol';
import type { ReviewRecord } from '../store/store.ts';
import {
  aroundLastOwn,
  authorDone,
  awaitsAgent,
  byOthers,
  isAbout,
  isFollowed,
  newAnswers,
  published,
  sameState,
  stateOfThread,
  type ConcernAssessment,
} from './following.ts';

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

/**
 * The threads that the owner started, each with whose turn it is, in the order of the host.
 * `agentRuns` says that the agent of the session can assess them. Without it, an answer of
 * someone else needs the owner at once.
 */
export function concernsOf(
  review: ReviewRecord,
  { agentRuns = false, now = Date.now() }: { agentRuns?: boolean; now?: number } = {},
): ReviewConcern[] {
  const { hostData, concernMarks, following } = review;
  const { viewer } = hostData;
  if (viewer === null) return [];
  const threads = concernThreads(review);
  const done = authorDone(review, threads, now);
  const waits = agentRuns && isFollowed(review) && awaitsAgent(following, now);
  return threads.map((thread): ReviewConcern => {
    const concern = { id: thread.id, kind: 'thread' as const };
    const mark = concernMarks[thread.id];
    const decided = mark && holds(mark, thread, viewer) ? mark : null;
    if (decided?.group === 'settled') return { ...concern, group: 'settled', settledBy: 'you' };
    // The owner closed it on the host, and nobody answered since.
    const closed = thread.resolved && thread.resolvedBy === viewer;
    if (closed && !decided && published(thread).at(-1)?.author.login === viewer)
      return { ...concern, group: 'settled', settledBy: 'you' };
    const found = following.concerns[thread.id];
    const state = stateOfThread(thread, viewer);
    const sameThread = found !== undefined && sameState(found, state);
    const newer = !decided || (found?.at ?? 0) >= decided.at ? found : undefined;
    const isDue =
      decided && !newer
        ? decided.code !== following.code
        : found
          ? !sameThread || found.code !== following.code
          : state.replies.length > 0 ||
            thread.resolved ||
            following.code !== following.reviewedCode;
    if (waits && isDue) {
      const group = newer ? assessedGroup(newer, done) : 'waiting';
      return { ...concern, group: closed && !newer ? 'settled' : group, checking: true };
    }
    if (newer && isAbout(newer, thread, viewer)) {
      const { note, at, fix, suggestedReply } = newer;
      const group = assessedGroup(newer, done);
      return {
        ...concern,
        group,
        note,
        assessedAt: at,
        ...(fix ? { fix } : {}),
        ...(suggestedReply && group !== 'settled' ? { suggestedReply } : {}),
        ...(group === 'settled' ? { settledBy: 'agent' } : {}),
      };
    }
    if (decided) return { ...concern, group: decided.group };
    const group = plainGroup(thread, viewer, mark);
    return { ...concern, group, ...(group === 'settled' ? { settledBy: 'you' } : {}) };
  });
}
