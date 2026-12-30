import styles from './AskedDot.module.css';

/** Marks a control that leads to something the owner was asked to look at. `label` says what. */
export function AskedDot({ label = 'The agent asks you to look' }: { label?: string }) {
  return <span className={styles.dot} role="img" aria-label={label} />;
}
