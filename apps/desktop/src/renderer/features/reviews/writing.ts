import { useSyncExternalStore } from 'react';
import type { ReviewView } from '@sessionhub/protocol';
import { concernThreads } from './review.ts';

/** What the owner chose for each review session: to write a review, or to follow the sent ones. */
const chosen = new Map<string, boolean>();
/** The sessions where the owner folded the list of the new review. */
const folded = new Set<string>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/**
 * Shows the new review in Changes, or the concerns. With null, the review decides again. The list
 * of the new review is open the next time, unless `writing` is true.
 */
export function setWriting(sessionId: string, writing: boolean | null) {
  if (writing === null) chosen.delete(sessionId);
  else chosen.set(sessionId, writing);
  if (!writing) folded.delete(sessionId);
  for (const listener of listeners) listener();
}

/** Folds the list of the new review, so that the files have the room, or opens it. */
export function setListFolded(sessionId: string, fold: boolean) {
  if (fold) folded.add(sessionId);
  else folded.delete(sessionId);
  for (const listener of listeners) listener();
}

export const useListFolded = (sessionId: string) =>
  useSyncExternalStore(subscribe, () => folded.has(sessionId));

/** True when the owner sent a review, so that Changes has something to follow. */
export const canFollow = (view: ReviewView) =>
  view.reviewedHead !== null || !!view.host?.sentReviews.length || concernThreads(view).length > 0;

/** True while Changes shows the new review. It starts so when there is nothing to follow. */
export const useWriting = (sessionId: string, view: ReviewView | undefined) => {
  const choice = useSyncExternalStore(subscribe, () => chosen.get(sessionId));
  return choice ?? !(view && canFollow(view));
};
