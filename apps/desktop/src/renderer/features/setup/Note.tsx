import type { ReactNode } from 'react';
import { Icon } from '../../components/Icon.tsx';
import styles from './SetupPage.module.css';

/** A remark under the controls of a step. `attention` marks one that the user must act on. */
export function Note({
  attention = false,
  children,
}: {
  attention?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      role={attention ? 'status' : undefined}
      className={`${styles.note} ${attention ? styles.attention : ''}`}
    >
      {attention && <Icon name="warning" size={14} />}
      <div className={styles.noteText}>{children}</div>
    </div>
  );
}
