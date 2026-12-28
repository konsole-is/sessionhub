import type { HostReview } from '@sessionhub/protocol';
import { bridge } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { Badge } from '../../components/Badge.tsx';
import { plural, when } from '../../components/format.ts';
import conversation from '../git/Conversation.module.css';
import { Markdown } from '../overview/Markdown.tsx';
import { Answer } from './Answer.tsx';
import { ConcernRow } from './ConcernsPage.tsx';
import type { OpenFile } from './Place.tsx';
import { ReviewRow } from './ReviewRow.tsx';
import { concernThreads } from './review.ts';
import { useReviewState } from './reviewState.ts';
import type { Rows } from './rows.ts';
import styles from './Concerns.module.css';

export const verdictLabels: Record<HostReview['state'], string> = {
  approved: 'Approved',
  changes_requested: 'Changes requested',
  commented: 'Commented',
  dismissed: 'Dismissed',
  pending: 'Pending',
};

const verdictTones = {
  approved: 'done',
  changes_requested: 'attention',
  commented: 'neutral',
  dismissed: 'neutral',
  pending: 'neutral',
} as const;

export const Verdict = ({ state }: { state: HostReview['state'] }) => (
  <Badge tone={verdictTones[state]}>{verdictLabels[state]}</Badge>
);

/** A review that the owner sent, as a row that opens to its overall comment and its concerns. */
function SentReview({
  review,
  rows,
  onOpenFile,
}: {
  review: HostReview;
  rows: Rows;
  onOpenFile: OpenFile;
}) {
  const { view } = useReviewState();
  const browser = useAction();
  const { id, url, body, state, submittedAt } = review;
  const concerns = concernThreads(view).filter(({ thread }) => thread.reviewId === id);
  const settled = concerns.filter(({ concern }) => concern.group === 'settled').length;
  const meta = [
    when(submittedAt),
    ...(concerns.length > 0 ? [`${plural(concerns.length, 'concern')}, ${settled} settled`] : []),
  ].join(' · ');
  return (
    <ReviewRow
      label={`${verdictLabels[state]}, ${when(submittedAt)}`}
      icon="pullRequest"
      kind="Review"
      text={verdictLabels[state]}
      meta={meta}
      status={
        <>
          <Verdict state={state} /> {meta}
        </>
      }
      action={null}
      error={browser.error}
      open={rows.isOpen(id)}
      onOpen={(open) => rows.setOpen(id, open)}
    >
      {url && (
        <div className={conversation.meta}>
          <button
            type="button"
            aria-disabled={browser.busy}
            onClick={() => void browser.run(() => bridge().openUrl(url))}
          >
            Open on GitHub ↗
          </button>
        </div>
      )}
      {concerns.length > 0 && (
        <ol
          className={`${conversation.list} ${conversation.threads}`}
          aria-label="Concerns of this review"
        >
          {concerns.map(({ concern, thread }) => (
            <li key={concern.id}>
              <ConcernRow concern={concern} thread={thread} rows={rows} onOpenFile={onOpenFile} />
            </li>
          ))}
        </ol>
      )}
      <section className={conversation.discussion} aria-label="Overall comment">
        {body.trim() ? <Markdown breaks text={body} /> : <p>This review has no overall comment.</p>}
      </section>
      {body.trim() && (
        <Answer about={{ kind: 'hostReview', id }} target={{ kind: 'comment', commentId: id }} />
      )}
    </ReviewRow>
  );
}

/** The reviews that the owner sent, newest first. `awaited` is one that just went out. */
export function SentReviews({
  rows,
  awaited,
  onOpenFile,
}: {
  rows: Rows;
  awaited: string | null;
  onOpenFile: OpenFile;
}) {
  const { view } = useReviewState();
  const sent = [...(view.host?.sentReviews ?? [])].reverse();
  const missing = awaited !== null && !sent.some(({ id }) => id === awaited);
  return (
    <div className={conversation.conversation}>
      {missing && (
        <p className={styles.dim} role="status">
          Your review is on GitHub. It shows here after the next read of the pull request.
        </p>
      )}
      {!missing && sent.length === 0 && (
        <p className={styles.dim}>You did not send a review yet.</p>
      )}
      {sent.map((review) => (
        <SentReview key={review.id} review={review} rows={rows} onOpenFile={onOpenFile} />
      ))}
    </div>
  );
}
