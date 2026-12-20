import styles from './AskedDot.module.css';

/** Marks a hidden tab that contains an item the agent asked the owner to review. */
export function AskedDot() {
  return <span className={styles.dot} role="img" aria-label="The agent asks you to look" />;
}
