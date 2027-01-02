import type { Session } from '@sessionhub/protocol';

export const endLabel = { merged: 'Merged', closed: 'Closed' } as const;

/** True until a session ends or is archived. */
export function isLive(session: Pick<Session, 'state'>): boolean {
  return session.state !== 'ended' && session.state !== 'archived';
}

/** A session can ask a question while its agent keeps working. */
export function hasPrompt(session: Pick<Session, 'state' | 'pendingQuestions'>): boolean {
  return session.state === 'needs_you' || !!session.pendingQuestions?.length;
}

/** The dot signals an open question even when the status line still says Working. */
export function dotState(session: Pick<Session, 'state' | 'pendingQuestions'>) {
  return hasPrompt(session) ? 'needs_you' : session.state;
}

/**
 * True for a session whose agent said with end_turn that the work is done, and for a review
 * whose pull request merged or closed, while the session is idle or ended. A session that works
 * again, or that waits for the owner, shows its state.
 */
export function isDone(
  session: Pick<Session, 'state' | 'done' | 'review' | 'pendingQuestions'>,
): boolean {
  return (
    Boolean(session.done || session.review?.ended) &&
    !session.pendingQuestions?.length &&
    (session.state === 'idle' || session.state === 'ended')
  );
}

/**
 * True for a session that is done and that the owner did not stop or clear yet. A review whose
 * pull request ended is one while it is open, also without a report.
 */
export function awaitsClear(session: Session): boolean {
  if (!isDone(session)) return false;
  return session.done?.clearedAt === null || (!!session.review?.ended && isLive(session));
}
