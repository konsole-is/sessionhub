import { request } from '../../api/bridge.ts';
import { useFeature } from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { isEnded } from './review.ts';
import { focusBlock, useReviewState } from './reviewState.ts';
import styles from './Concerns.module.css';

/** Says that the agent runs the review, and gives the review back to the owner. */
export function AutoreviewBar() {
  const { view, agent } = useReviewState();
  const action = useAction();
  const canAutoreview = useFeature('autoreview') ?? false;
  const canOwnAutoreview = useFeature('autoreview-own') ?? false;
  const { approval, pullRequest, sessionId } = view;
  const canRun = pullRequest.isOwn ? canOwnAutoreview : canAutoreview;
  if (!canRun || approval?.permission !== 'autoreview') return null;
  if (isEnded(view)) return null;
  return (
    <div className={styles.autoreview} role="group" aria-label="Autoreview" data-part>
      <p>{agent} runs this review.</p>
      <ErrorText error={action.error} />
      <Button
        size="sm"
        aria-disabled={action.busy}
        onClick={(event) => {
          const button = event.currentTarget;
          void action
            .run(() => request('reviews.setPermission', { sessionId, permission: 'ask' }))
            // The button goes away with the next read of the review.
            .then((done) => done && focusBlock(button));
        }}
      >
        Take over
      </Button>
    </div>
  );
}
