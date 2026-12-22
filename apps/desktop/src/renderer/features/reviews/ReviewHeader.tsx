import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { RpcError, type ReviewEvent, type ReviewView } from '@sessionhub/protocol';
import { bridge, request } from '../../api/bridge.ts';
import { keys } from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { plural } from '../../components/format.ts';
import styles from './ReviewView.module.css';

const verdicts: Array<{ event: ReviewEvent; label: string }> = [
  { event: 'approve', label: 'Approve' },
  { event: 'request_changes', label: 'Request changes' },
  { event: 'comment', label: 'Comment' },
];

const outdatedMessage = 'New commits arrived on the pull request. Look at them, then submit again.';

/** The drafts that the next Submit sends. */
export const sendable = (view: ReviewView) =>
  view.comments.filter((comment) => comment.state === 'draft' && !comment.outdated).length;

/** The pull request, the Propose button, and the verdict and Submit of the one GitHub review. */
export function ReviewHeader({ view }: { view: ReviewView }) {
  const queryClient = useQueryClient();
  const pr = view.pullRequest;
  const [event, setEvent] = useState<ReviewEvent>('comment');
  const [body, setBody] = useState('');
  // The time of the last proposal that the box saw, and whether the box still holds it as is.
  const [seenProposal, setSeenProposal] = useState<number | null>(null);
  const [fromProposal, setFromProposal] = useState(false);
  const [edited, setEdited] = useState(false);
  const proposal = view.proposedReview ?? null;
  if (proposal && proposal.at !== seenProposal) {
    setSeenProposal(proposal.at);
    // A new proposal never replaces a text or a verdict that the owner chose.
    if (!edited) {
      setBody(proposal.body);
      setEvent(proposal.event);
      setFromProposal(true);
    }
  }
  // New commits retract the proposal: an untouched copy would approve code nobody reviewed.
  if (!proposal && fromProposal) {
    setBody('');
    setEvent('comment');
    setFromProposal(false);
  }
  const propose = useAction();
  const submit = useAction();
  const [submitError, setSubmitError] = useState<string | null>(null);
  const offered = pr.isOwn ? verdicts.filter((verdict) => verdict.event === 'comment') : verdicts;
  const chosen = pr.isOwn ? 'comment' : event;
  const ended = pr.state === 'merged' || pr.state === 'closed';
  const count = sendable(view);
  const files = view.workspace.diff.length;

  const send = () => {
    const sent = seenProposal;
    setSubmitError(null);
    void submit
      .run(async () => {
        try {
          await request('reviews.submit', {
            sessionId: view.sessionId,
            event: chosen,
            body,
            head: view.head,
            base: view.base,
          });
        } catch (failure) {
          if (failure instanceof RpcError && failure.code === 'outdated') {
            setSubmitError(outdatedMessage);
            void queryClient.invalidateQueries({ queryKey: keys.review(view.sessionId) });
          } else setSubmitError(failure instanceof Error ? failure.message : String(failure));
          throw failure;
        }
      })
      .then((ok) => {
        if (!ok) return;
        setBody('');
        setEvent('comment');
        setFromProposal(false);
        setEdited(false);
        // A proposal that arrived during the Submit fills the box again.
        setSeenProposal((seen) => (seen === sent ? seen : null));
      });
  };

  return (
    <section className={styles.header} aria-label="Review">
      <div className={styles.title}>
        <h2>
          Review{' '}
          <a
            href={pr.url}
            onClick={(click) => {
              click.preventDefault();
              void bridge().openUrl(pr.url);
            }}
          >
            #{pr.number}
          </a>{' '}
          {pr.title}
        </h2>
        <p className={styles.muted}>
          {pr.author} · {pr.slug} · {pr.headRefName} into {pr.baseRefName} ·{' '}
          <code title={view.head}>{view.head.slice(0, 7)}</code> ·{' '}
          {plural(view.workspace.changes.length, 'change')} · {plural(files, 'file')}
        </p>
      </div>
      <div className={styles.headerActions}>
        <Button
          size="sm"
          aria-disabled={propose.busy || ended}
          disabled={ended}
          onClick={() =>
            void propose.run(() => request('reviews.propose', { sessionId: view.sessionId }))
          }
        >
          {view.proposedOnce ? 'Propose again' : 'Propose comments for the whole PR'}
        </Button>
        <select
          aria-label="Verdict"
          value={chosen}
          // A Submit sends this verdict and text, and clears the text when it succeeds.
          disabled={submit.busy}
          onChange={(change) => {
            setEvent(change.target.value as ReviewEvent);
            setFromProposal(false);
            setEdited(true);
          }}
        >
          {offered.map((verdict) => (
            <option key={verdict.event} value={verdict.event}>
              {verdict.label}
            </option>
          ))}
        </select>
        <textarea
          aria-label="Review text"
          placeholder="Review text (optional)"
          rows={fromProposal ? 4 : 1}
          className={styles.reviewText}
          data-proposed={fromProposal || undefined}
          readOnly={submit.busy}
          value={body}
          onChange={(change) => {
            setBody(change.target.value);
            setFromProposal(false);
            setEdited(true);
          }}
        />
        <Button
          size="sm"
          variant="primary"
          disabled={ended}
          aria-disabled={submit.busy}
          onClick={() => !submit.busy && send()}
        >
          Submit review · {plural(count, 'comment')}
        </Button>
      </div>
      {fromProposal && (
        <p className={styles.muted}>
          The review session proposed this text and verdict. Edit them before you submit.
        </p>
      )}
      {ended && (
        <p className={styles.muted}>This pull request is {pr.state}. You cannot submit a review.</p>
      )}
      {view.pendingReview && !submitError && (
        <p className={styles.notice}>
          You have a pending review on this pull request on GitHub. Submit or discard it there
          first.
        </p>
      )}
      <ErrorText error={submitError ?? propose.error} />
    </section>
  );
}
