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

function groupOf(
  thread: HostReviewThread,
  viewer: string,
  mark: ConcernMark | undefined,
): ConcernGroup {
  const others = byOthers(thread, viewer);
  if (mark && others.every(({ id }) => mark.known.includes(id))) {
    const reopened = mark.resolved && !thread.resolved;
    if (mark.group === 'settled' && !reopened) return 'settled';
    if (mark.group === 'waiting' && mark.resolved === thread.resolved) return 'waiting';
  }
  if (thread.resolved) {
    // Data from before sessionhub read who resolved a thread. The next read of the host adds it.
    if (thread.resolvedBy === undefined) return 'settled';
    return thread.resolvedBy === viewer ? 'settled' : 'needs_you';
  }
  const own = published(thread).filter(({ author }) => author.login === viewer);
  const lastOwn = Math.max(...own.map(shownAt));
  return others.some((comment) => shownAt(comment) >= lastOwn) ? 'needs_you' : 'waiting';
}

/** Whether the owner `viewer` started `thread`, and others can see it. */
export const isConcern = (thread: HostReviewThread, viewer: string | null) =>
  viewer !== null && published(thread)[0]?.author.login === viewer;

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
