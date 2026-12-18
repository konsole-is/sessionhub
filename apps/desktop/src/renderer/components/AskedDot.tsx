import styles from './AskedDot.module.css';

/** On the Artifacts tab while another tab shows: the agent asks the owner to look at artifacts. */
export function AskedDot() {
  return <span className={styles.dot} role="img" aria-label="The agent asks you to look" />;
}
