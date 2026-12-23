import type { ReactNode } from 'react';
import styles from './Badge.module.css';

export type Tone = 'neutral' | 'accent' | 'done' | 'attention' | 'danger' | 'private';

export function Badge({
  tone = 'neutral',
  title,
  label,
  children,
}: {
  tone?: Tone;
  title?: string;
  /** The tooltip, and what a screen reader says in place of the content, for a number that needs its color or icon. */
  label?: string;
  children: ReactNode;
}) {
  return (
    <span className={`${styles.badge} ${styles[tone]}`} title={title ?? label}>
      {label === undefined ? (
        children
      ) : (
        <>
          <span className={styles.label}>{label}</span>
          <span className={styles.content} aria-hidden>
            {children}
          </span>
        </>
      )}
    </span>
  );
}
