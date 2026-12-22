import styles from './Repositories.module.css';

export function RepositorySession({
  title,
  onOpen,
}: {
  title: string | undefined;
  onOpen: (() => void) | undefined;
}) {
  if (!title) return <small>No linked session</small>;
  return (
    <small className={styles.session}>
      <span>Session ·</span>
      {onOpen ? (
        <button type="button" aria-label={'Open session ' + title} title={title} onClick={onOpen}>
          {title}
        </button>
      ) : (
        <span className={styles.title} title={title}>
          {title}
        </span>
      )}
    </small>
  );
}
