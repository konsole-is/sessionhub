import type { Session, SessionState } from '@sessionhub/protocol';

export const stateLabel: Record<SessionState, string> = {
  starting: 'Starting',
  working: 'Working',
  needs_you: 'Needs you',
  idle: 'Idle',
  waiting: 'Waiting',
  ended: 'Ended',
  archived: 'Archived',
};

/** True until a session ends or is archived. */
export function isLive(session: Pick<Session, 'state'>): boolean {
  return session.state !== 'ended' && session.state !== 'archived';
}

/**
 * What a session waits for when it needs the owner, what it waits on when it waits on
 * outside work, otherwise the name of its state.
 */
export function statusText(session: Pick<Session, 'state' | 'attention'>): string {
  if (session.state === 'needs_you' && session.attention) return session.attention;
  if (session.state === 'waiting' && session.attention) return `Waiting: ${session.attention}`;
  return stateLabel[session.state];
}
