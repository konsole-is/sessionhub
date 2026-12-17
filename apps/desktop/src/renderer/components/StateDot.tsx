import type { SessionState } from '@sessionhub/protocol';
import { stateLabel } from './sessionState.ts';
import styles from './StateDot.module.css';

/** `done` marks an idle or ended session whose agent said that the work is done. */
export function StateDot({ state, done = false }: { state: SessionState; done?: boolean }) {
  return (
    <span
      className={`${styles.dot} ${styles[state]} ${done ? styles.done : ''}`}
      role="img"
      aria-label={done ? 'Done' : stateLabel[state]}
    />
  );
}
