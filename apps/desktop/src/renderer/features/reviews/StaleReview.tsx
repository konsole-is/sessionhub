import { useQueryClient } from '@tanstack/react-query';
import { keys } from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';
import { Button } from '../../components/Button.tsx';
import styles from './SubmitBar.module.css';

/** Says that the last read of the review failed, and reads it again when the owner asks. */
export function StaleReview({ sessionId }: { sessionId: string }) {
  const client = useQueryClient();
  const reread = useAction();
  return (
    <p className={styles.warn}>
      The app could not read the review again, so it can show old texts.{' '}
      <Button
        size="sm"
        aria-disabled={reread.busy}
        onClick={() =>
          void reread.run(() => client.refetchQueries({ queryKey: keys.review(sessionId) }))
        }
      >
        Read it again
      </Button>
    </p>
  );
}
