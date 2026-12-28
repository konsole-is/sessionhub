import { useSyncExternalStore } from 'react';
import type { ReviewView } from '@sessionhub/protocol';
import { concernThreads } from './review.ts';

/** What the owner chose for each review session: to write a review, or to follow the sent ones. */
const chosen = new Map<string, boolean>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Shows the new review in Changes, or the concerns. With null, the review decides again. */
export function setWriting(sessionId: string, writing: boolean | null) {
  if (writing === null) chosen.delete(sessionId);
  else chosen.set(sessionId, writing);
  for (const listener of listeners) listener();
}

/** True when the owner sent a review, so that Changes has something to follow. */
export const canFollow = (view: ReviewView) =>
  view.reviewedHead !== null || !!view.host?.sentReviews.length || concernThreads(view).length > 0;

/** True while Changes shows the new review. It starts so when there is nothing to follow. */
export const useWriting = (sessionId: string, view: ReviewView | undefined) => {
  const choice = useSyncExternalStore(subscribe, () => chosen.get(sessionId));
  return choice ?? !(view && canFollow(view));
};
