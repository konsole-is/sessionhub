import { useId } from 'react';
import type { Message, ReviewConcern, ReviewReplyTarget, ReviewView } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { useFeature, useReview } from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import {
  adviceTitle,
  genericApprovalHint,
  isUnsent,
  linesText,
  reviewTargetKey,
  submissionWaitHint,
} from './review.ts';
import { focusBlock, useReviewState } from './reviewState.ts';
import { StaleReview } from './StaleReview.tsx';
import { useHasUnsaved, useSubmitHeld } from './unsaved.ts';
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
export function Advice({
  view,
  onWrite,
}: {
  view: ReviewView;
  /** Shows the review in progress. */
  onWrite: () => void;
}) {
  const action = useAction();
  const targetId = useId();
  const validatesTarget = useFeature('review-target-validation');
  const unsaved = useHasUnsaved(view.sessionId);
  const held = useSubmitHeld(view.sessionId);
  // After a failed read, the view can show a review that changed.
  const stale = useReview(view.sessionId, false).isError;
  if (!view.advice) return null;
  const { outcome, reason } = view.advice;
  const { sessionId, head, base, pullRequest } = view;
  const canApprove = (outcome === 'approve' || outcome === 'ask_owner') && !pullRequest.isOwn;
  const title = adviceTitle(outcome, pullRequest.isOwn);
  const waitHint = submissionWaitHint(view);
  const blocked = action.busy || held || stale || !!waitHint;
  return (
    <section className={styles.advice} aria-label={title} data-part>
      <b>{title}</b>
      <p className={styles.wrap}>{reason}</p>
      {outcome !== 'review_again' && (unsaved || isUnsent(view)) ? (
        <div className={styles.adviceActions}>
          <Button size="sm" onClick={onWrite}>
            Continue your review
          </Button>
        </div>
      ) : (
        canApprove && (
          <div className={styles.adviceActions}>
            <Button
              key={reviewTargetKey(view)}
              size="sm"
              variant="primary"
              aria-describedby={targetId}
              aria-disabled={blocked}
              onClick={() => {
                if (blocked) return;
                void action.run(() =>
                  request('reviews.submit', {
                    sessionId,
                    event: 'approve',
                    body: '',
                    head,
                    base,
                    baseRefName: pullRequest.baseRefName,
                    overall: null,
                    proposal: null,
                    comments: [],
                  }),
                );
              }}
            >
              Approve
            </Button>
            <span id={targetId} className={`${styles.dim} ${styles.wrap}`}>
              {waitHint ? (
                waitHint
              ) : validatesTarget ? (
                <>
                  Target branch <code>{pullRequest.baseRefName}</code>
                </>
              ) : (
                genericApprovalHint
              )}
            </span>
          </div>
        )
      )}
      {canApprove && stale && <StaleReview sessionId={sessionId} />}
      <ErrorText error={action.error} />
    </section>
  );
}
