import type { Message, ReviewConcern, ReviewReplyTarget, ReviewView } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { adviceName, linesText } from './review.ts';
import { focusBlock, useReviewState } from './reviewState.ts';
import styles from './Concerns.module.css';

/** What the agent found about `concern`, as a message in the private chat about it. */
export function findingMessage(concern: ReviewConcern, agent: string): Message | null {
  const { note, assessedAt, fix } = concern;
  if (!note) return null;
  const lines = fix?.line === undefined ? '' : linesText(fix.fromLine ?? fix.line, fix.line);
  const place = [fix?.commit && `commit \`${fix.commit.slice(0, 7)}\``, fix?.path, lines];
  const found = place.filter(Boolean).join(' · ');
  return {
    id: 0,
    threadId: 0,
    author: 'agent',
    authorName: agent,
    body: found ? `${note}\n\nFix: ${found}` : note,
    at: assessedAt ?? 0,
    postedToHost: false,
    fromTranscript: false,
  };
}

/** A reply to the author that the agent suggests. It goes out only when the owner posts it. */
export function SuggestedReply({
  reply,
  target,
  onPost,
  onEdit,
}: {
  reply: string;
  target: ReviewReplyTarget;
  /** Called when the owner posts, before the reply goes out. */
  onPost?: (() => void) | undefined;
  onEdit: () => void;
}) {
  const { view } = useReviewState();
  const action = useAction();
  const title = `Suggested reply to ${view.pullRequest.author}, not sent`;
  return (
    <section className={styles.suggestedReply} aria-label={title}>
      <h4>{title}</h4>
      <p className={styles.wrap}>{reply}</p>
      <div>
        <Button
          size="sm"
          variant="primary"
          aria-disabled={action.busy}
          onClick={(event) => {
            if (action.busy) return;
            // The suggestion goes away once the reply is out.
            focusBlock(event.currentTarget);
            onPost?.();
            void action.run(() =>
              request('reviews.reply', { sessionId: view.sessionId, target, body: reply }),
            );
          }}
        >
          Post on GitHub
        </Button>
        <Button size="sm" variant="ghost" aria-disabled={action.busy} onClick={onEdit}>
          Edit first
        </Button>
      </div>
      <ErrorText error={action.error} />
    </section>
  );
}

/** What the owner must do about the whole pull request, with the reason of the agent. */
export function Advice({ view }: { view: ReviewView }) {
  if (!view.advice) return null;
  const { outcome, reason } = view.advice;
  return (
    <section className={styles.advice} aria-label={adviceName[outcome]} data-part>
      <b>{adviceName[outcome]}</b>
      <p className={styles.wrap}>{reason}</p>
    </section>
  );
}
