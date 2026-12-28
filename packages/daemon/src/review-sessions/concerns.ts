import type { ConcernGroup, HostReviewThread, ReviewConcern } from '@sessionhub/protocol';
import type { ReviewRecord } from '../store/store.ts';
import { shownAt } from './new-comments.ts';

/** What the owner last decided about a concern, and what the thread held then. */
export interface ConcernMark {
  group: Exclude<ConcernGroup, 'needs_you'>;
  resolved: boolean;
  /** The ids of the comments of other people that sessionhub knew. */
  known: string[];
}

/** The marks of a review, by the id of the concern. */
export type ConcernMarks = Record<string, ConcernMark>;

const published = (thread: HostReviewThread) => thread.comments.filter(({ pending }) => !pending);

/** The comments of other people in `thread`. A bot does not act for the author. */
const byOthers = (thread: HostReviewThread, viewer: string) =>
  published(thread).filter(({ author }) => author.login !== viewer && !author.bot);

/** The mark for `thread` as it is now. */
export const markOf = (
  thread: HostReviewThread,
  viewer: string,
  group: ConcernMark['group'],
): ConcernMark => ({
  group,
  resolved: thread.resolved,
  known: byOthers(thread, viewer).map(({ id }) => id),
});

/** The newest comment of the owner `viewer` in `thread`, with what came before and after it. */
function aroundLastOwn(thread: HostReviewThread, viewer: string) {
  const comments = published(thread).sort((a, b) => shownAt(a) - shownAt(b));
  const at = comments.findLastIndex(({ author }) => author.login === viewer);
  return { own: comments[at], before: comments.slice(0, at), after: comments.slice(at + 1) };
}

function groupOf(
  thread: HostReviewThread,
  viewer: string,
  mark: ConcernMark | undefined,
): ConcernGroup {
  const isLater = ({ id }: { id: string }) => !mark?.known.includes(id);
  const { after } = aroundLastOwn(thread, viewer);
  const unanswered = byOthers({ ...thread, comments: after }, viewer);
  if (mark && !byOthers(thread, viewer).some(isLater)) {
    const reopened = mark.resolved && !thread.resolved;
    if (mark.group === 'settled' && !reopened) return 'settled';
    if (mark.group === 'waiting' && mark.resolved === thread.resolved) return 'waiting';
  }
  if (thread.resolved) {
    // Data from before sessionhub read who resolved a thread. The next read of the host adds it.
    if (thread.resolvedBy === undefined) return 'settled';
    if (thread.resolvedBy !== viewer) return 'needs_you';
    // Without a mark of the resolved thread, nothing says if a comment came after the resolve.
    return mark?.resolved && unanswered.some(isLater) ? 'needs_you' : 'settled';
  }
  return unanswered.length > 0 ? 'needs_you' : 'waiting';
}

/** Whether the owner `viewer` started `thread`, and others can see it. */
export const isConcern = (thread: HostReviewThread, viewer: string | null) =>
  viewer !== null && published(thread)[0]?.author.login === viewer;

/**
 * The marks of a review whose host threads become `threads`. A mark of a resolved thread goes when
 * someone reopened it. A thread that someone else resolved gets one when the owner answered in it
 * on the host since the stored threads.
 */
export function marksAfterRead(
  {
    hostData: { viewer },
    hostThreads,
    concernMarks,
  }: Pick<ReviewRecord, 'hostData' | 'hostThreads' | 'concernMarks'>,
  threads: HostReviewThread[],
): ConcernMarks {
  if (viewer === null) return concernMarks;
  const stored = new Map(hostThreads.map((thread) => [thread.id, thread]));
  const marks = { ...concernMarks };
  for (const thread of threads) {
    const before = stored.get(thread.id);
    const { resolvedBy } = before ?? {};
    // Another person can resolve it again between two reads.
    const isOther = resolvedBy !== undefined && resolvedBy !== thread.resolvedBy;
    const reopened = !thread.resolved || (before?.resolved && isOther);
    if (reopened && marks[thread.id]?.resolved) delete marks[thread.id];
    if (reopened || !before?.resolved || !isConcern(thread, viewer)) continue;
    if (groupOf(thread, viewer, marks[thread.id]) !== 'needs_you') continue;
    const last = aroundLastOwn(thread, viewer);
    if (!last.own || published(before).some(({ id }) => id === last.own?.id)) continue;
    marks[thread.id] = markOf({ ...thread, comments: last.before }, viewer, 'waiting');
  }
  return marks;
}

/** The threads that the owner started, each with whose turn it is, in the order of the host. */
export function concernsOf({
  hostData: { viewer },
  hostThreads,
  concernMarks,
}: Pick<ReviewRecord, 'hostData' | 'hostThreads' | 'concernMarks'>): ReviewConcern[] {
  if (viewer === null) return [];
  return hostThreads
    .filter((thread) => isConcern(thread, viewer))
    .map((thread) => ({
      id: thread.id,
      kind: 'thread',
      group: groupOf(thread, viewer, concernMarks[thread.id]),
    }));
}
