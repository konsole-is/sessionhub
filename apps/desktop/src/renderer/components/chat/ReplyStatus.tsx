import styles from './Chat.module.css';

export function ReplyStatus({ children }: { children: string }) {
  return (
    <div role="status" aria-label={children} className={styles.replyStatus}>
      {children}
    </div>
  );
}
