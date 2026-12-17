import styles from './Git.module.css';

/**
 * The count of the entries of an item that wait for the owner or that the session fixed on
 * its own. The list row and the Summary show the same badge, so the owner sees where a count
 * comes from.
 */
export function CountBadge({ kind, count }: { kind: 'waiting' | 'fixed'; count: number }) {
  return (
    <span
      className={styles.count}
      data-kind={kind}
      aria-label={kind === 'waiting' ? `${count} wait for you` : `${count} Auto-fixed`}
    >
      {count}
    </span>
  );
}
