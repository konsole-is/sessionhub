import type { HostReview } from '@sessionhub/protocol';
import { bridge } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { Badge } from '../../components/Badge.tsx';
import { plural, when } from '../../components/format.ts';
import conversation from '../git/Conversation.module.css';
import { Markdown } from '../overview/Markdown.tsx';
import { Answer } from './Answer.tsx';
import { ConcernItemRow } from './ConcernsPage.tsx';
import type { OpenFile } from './Place.tsx';
import { CommentMarks } from './PointCard.tsx';
import { ReviewRow } from './ReviewRow.tsx';
import { concernItems } from './review.ts';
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

export const Verdict = ({
  state,
  label = verdictLabels[state],
}: {
  state: HostReview['state'];
  label?: string;
}) => <Badge tone={verdictTones[state]}>{label}</Badge>;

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
  const { view, agent } = useReviewState();
  const browser = useAction();
  const { id, url, body, state, submittedAt } = review;
  const own = view.approval?.sent.find(({ reviewId }) => reviewId === id);
  const isReminder = view.reminder?.sent.includes(id) ?? false;
  const verdict = isReminder
    ? 'Reminder'
    : own && state === 'approved'
      ? 'Approved for you'
      : verdictLabels[state];
  const concerns = concernItems(view).filter(
    ({ thread, point }) => (thread ? thread.reviewId : point.commentId) === id,
  );
  const settled = concerns.filter(({ concern }) => concern.group === 'settled').length;
  const meta = [
    when(submittedAt),
    ...(concerns.length > 0 ? [`${plural(concerns.length, 'concern')}, ${settled} settled`] : []),
  ].join(' · ');
  return (
    <ReviewRow
      label={`${verdict}, ${when(submittedAt)}`}
      icon="pullRequest"
      kind="Review"
      text={verdict}
      meta={meta}
      status={
        <>
          <Verdict state={state} label={verdict} /> {meta}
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
      <section
        className={conversation.discussion}
        aria-label={own ? 'Why it was approved' : 'Overall comment'}
      >
        {own ? (
          <p>
            {agent}: {own.reason} <span className={styles.dim}>Only you can see this.</span>
          </p>
        ) : body.trim() ? (
          <Markdown breaks text={body} />
        ) : (
          <p>This review has no overall comment.</p>
        )}
      </section>
      {body.trim() && (
        <>
          {!isReminder && <CommentMarks commentId={id} />}
          <Answer about={{ kind: 'hostReview', id }} target={{ kind: 'comment', commentId: id }} />
        </>
      )}
      {concerns.length > 0 && (
        <ol
          className={`${conversation.list} ${conversation.threads} ${styles.points}`}
          aria-label="Concerns of this review"
        >
          {concerns.map((item) => (
            <li key={item.concern.id}>
              <ConcernItemRow item={item} rows={rows} onOpenFile={onOpenFile} />
            </li>
          ))}
        </ol>
      )}
    </ReviewRow>
  );
}

/** The reviews that the owner sent, newest first. */
export function SentReviews({ rows, onOpenFile }: { rows: Rows; onOpenFile: OpenFile }) {
  const { view } = useReviewState();
  const sent = [...(view.host?.sentReviews ?? [])].reverse();
  return (
    <div className={conversation.conversation}>
      {sent.length === 0 && <p className={styles.dim}>You did not send a review yet.</p>}
      {sent.map((review) => (
        <SentReview key={review.id} review={review} rows={rows} onOpenFile={onOpenFile} />
      ))}
    </div>
  );
}
