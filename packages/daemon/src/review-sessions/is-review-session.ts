import type { Store } from '../store/store.ts';

/**
 * True when the session reviews a pull request of someone else. Such a pull request is not
 * the session's own work, so no feedback, CI result or reminder about it goes to the session.
 */
export function isReviewSession(store: Store, sessionId: string): boolean {
  return store.review(sessionId) !== null;
}
