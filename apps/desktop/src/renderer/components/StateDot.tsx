import type { Session, SessionState } from '@sessionhub/protocol';
import styles from './StateDot.module.css';

export const stateLabel: Record<SessionState, string> = {
  starting: 'Starting',
  working: 'Working',
  needs_you: 'Needs you',
  idle: 'Idle',
  ended: 'Ended',
  archived: 'Archived',
};

/** True until a session ends or is archived. */
export function isLive(session: Pick<Session, 'state'>): boolean {
  return session.state !== 'ended' && session.state !== 'archived';
}

/** What a session waits for when it needs the owner, otherwise the name of its state. */
export function statusText(session: Pick<Session, 'state' | 'attention'>): string {
  return session.state === 'needs_you' && session.attention
    ? session.attention
    : stateLabel[session.state];
}

export function StateDot({ state }: { state: SessionState }) {
  return (
    <span className={`${styles.dot} ${styles[state]}`} role="img" aria-label={stateLabel[state]} />
  );
}
