import type { SessionState } from '@sessionhub/protocol';
import styles from './StateDot.module.css';

export const stateLabel: Record<SessionState, string> = {
  starting: 'Starting',
  working: 'Working',
  needs_you: 'Needs you',
  idle: 'Idle',
  ended: 'Ended',
  archived: 'Archived',
};

export function StateDot({ state }: { state: SessionState }) {
  return (
    <span className={`${styles.dot} ${styles[state]}`} role="img" aria-label={stateLabel[state]} />
  );
}
