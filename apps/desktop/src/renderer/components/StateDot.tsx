import type { SessionState } from '@sessionhub/protocol';
import { stateLabel } from './sessionState.ts';
import styles from './StateDot.module.css';

export function StateDot({ state }: { state: SessionState }) {
  return (
    <span className={`${styles.dot} ${styles[state]}`} role="img" aria-label={stateLabel[state]} />
  );
}
