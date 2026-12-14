import styles from './Changes.module.css';

/** The lines that a file adds and deletes, such as "+12 -3". */
export function DiffStat({ additions, deletions }: { additions: number; deletions: number }) {
  return (
    <span className={styles.navStat}>
      <span className={styles.plus}>+{additions}</span>{' '}
      <span className={styles.minus}>-{deletions}</span>
    </span>
  );
}
