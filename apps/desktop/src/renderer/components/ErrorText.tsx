import styles from './ErrorText.module.css';

/** The message of a request that failed, read out by screen readers when it appears. */
export function ErrorText({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <p className={styles.error} role="alert">
      {error}
    </p>
  );
}
