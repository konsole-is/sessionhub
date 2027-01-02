import { use, useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { RpcError, type ResultOf, type ReviewEvent, type ReviewView } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { keys, useFeature, useReview } from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';
import { Badge } from '../../components/Badge.tsx';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { plural } from '../../components/format.ts';
import { menuStep } from '../../components/menuKeys.ts';
import { Markdown } from '../overview/Markdown.tsx';
import { InTour } from '../tour/in-tour.ts';
import {
  afterSubmit,
  droppedCount,
  genericApprovalHint,
  isCurrent,
  isUnsent,
  overallOf,
  reviewTargetKey,
  sendable,
  submissionWaitHint,
  suggestedOverall,
  undecided,
} from './review.ts';
import { StaleReview } from './StaleReview.tsx';
import { useHasUnsaved, useSubmitHeld } from './unsaved.ts';
import changes from '../changes/Changes.module.css';
import styles from './SubmitBar.module.css';

const verdicts = (target?: string): Array<{ event: ReviewEvent; label: string; hint: string }> => [
  { event: 'comment', label: 'Comment', hint: 'Feedback without a decision.' },
  {
    event: 'approve',
    label: 'Approve',
    hint: target ? `Ready to merge into ${target}.` : genericApprovalHint,
  },
  {
    event: 'request_changes',
    label: 'Request changes',
    hint: 'The author must change something before the merge.',
  },
];

const outdatedMessage =
  'The review changed. Check the target branch, commits and comments before submitting again.';
const pendingMessage =
  'You have a pending review on this pull request on GitHub. Submit or discard it there first.';
const idle = 'You have no review in progress.';
const emptyHint = 'Write an overall comment or a line comment first.';

/**
 * The foot of Changes. While the owner writes a review, it says what the next Submit sends, and
 * holds Submit, which asks for the verdict. Else it leads to the review in progress.
 */
export function SubmitBar({
  view,
  agent,
  writing,
  onWrite,
  onNext,
  onSent,
  onOpenConcerns,
}: {
  view: ReviewView;
  /** The name of the agent, as the texts show it. */
  agent: string;
  writing: boolean;
  /** Shows the review in progress. */
  onWrite: () => void;
  /** Opens the next suggestion without a decision. */
  onNext: () => void;
  onSent: () => void;
  onOpenConcerns: () => void;
}) {
  const queryClient = useQueryClient();
  // A stop of the tour shows one tab.
  const inTour = use(InTour);
  const submit = useAction();
  const pr = view.pullRequest;
  const validatesTarget = useFeature('review-target-validation');
  const target = reviewTargetKey(view);
  const [menuTarget, setMenuTarget] = useState<string | null>(null);
  const open = menuTarget !== null;
  if (open && menuTarget !== target) setMenuTarget(null);
  const [sent, setSent] = useState<'nothing' | 'replies' | 'comments'>('nothing');
  const [finished, setFinished] = useState<string | null>(null);
  const menuId = useId();
  const waitHintId = useId();
  const waitHint = submissionWaitHint(view);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const popup = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    return () => {
      if (element.contains(document.activeElement)) button.current?.focus();
    };
  }, []);
  // A disabled entry takes the focus too. Else the menu could open with the focus on Approve.
  const entries = () => [
    ...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []),
  ];

  useEffect(() => {
    if (!open) return;
    entries()[0]?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setMenuTarget(null);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  // On their own pull request the owner cannot approve, and an older daemon sends no approval.
  const canApprove = !!view.approval && !pr.isOwn;
  const approves = useChoice(view.approval?.onSubmit, view.approval?.permission);
  const canRemind = !!view.reminder && !pr.isOwn;
  const reminds = useChoice(view.reminder?.onSubmit, view.reminder?.on);
  const ended = pr.state === 'merged' || pr.state === 'closed';
  const overall = overallOf(view);
  // A verdict on another diff is not a suggestion for this one.
  const verdictOf = [view.proposedReview, overall ?? suggestedOverall(view)].find(
    (text) => text && isCurrent(view, text),
  );
  const suggested = verdictOf?.event ?? null;
  const unsaved = useHasUnsaved(view.sessionId);
  const held = useSubmitHeld(view.sessionId);
  // After a failed read, the view can hold a text that the owner replaced or sent.
  const stale = useReview(view.sessionId, false).isError;
  const blocked = submit.busy || unsaved || held || stale;
  const comments = sendable(view);
  const replies = comments.filter((comment) => comment.replyTo !== null).length;
  const repliesOnly = replies > 0 && replies === comments.length && !overall?.body.trim();
  const waiting = undecided(view).length;
  const dropped = droppedCount(view);
  const parts = [
    ...(overall ? ['your overall comment'] : []),
    ...(comments.length > replies ? [plural(comments.length - replies, 'line comment')] : []),
    ...(replies > 0 ? [plural(replies, 'reply', 'replies')] : []),
  ];

  const close = () => {
    setMenuTarget(null);
    button.current?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (!menu.current?.contains(document.activeElement)) return;
    const next = menuStep(event.key, entries(), document.activeElement as HTMLElement);
    if (!next) return;
    event.preventDefault();
    next.focus();
  };
  const queryKey = keys.review(view.sessionId);
  const finishSelfReview = () => {
    void submit.run(async () => {
      try {
        await request('reviews.finishSelfReview', {
          sessionId: view.sessionId,
          head: view.head,
          base: view.base,
          baseRefName: pr.baseRefName,
          feedback: view.selfReviewFeedback,
        });
        await queryClient.cancelQueries({ queryKey });
        const current = queryClient.getQueryData<ReviewView>(queryKey);
        if (
          current &&
          (reviewTargetKey(current) !== target ||
            (current.canFinishSelfReview && current.selfReviewFeedback !== view.selfReviewFeedback))
        )
          return;
        if (current)
          queryClient.setQueryData<ReviewView>(queryKey, {
            ...current,
            reviewedHead: view.head,
            changedSinceReview: [],
            canFinishSelfReview: undefined,
            selfReviewFeedback: undefined,
          });
        setFinished(target);
        onSent();
      } finally {
        void queryClient.invalidateQueries({ queryKey });
      }
    });
  };
  const send = (event: ReviewEvent) => {
    close();
    void submit
      .run(async () => {
        let result: ResultOf<'reviews.submit'>;
        try {
          result = await request('reviews.submit', {
            sessionId: view.sessionId,
            event,
            body: overall?.body ?? '',
            head: view.head,
            base: view.base,
            baseRefName: pr.baseRefName,
            overall: view.overall?.body ?? null,
            proposal: view.proposedReview?.body ?? null,
            comments: comments.map(({ id, body }) => ({ id, body })),
            undecided: view.comments
              .filter((comment) => comment.state === 'proposed')
              .map(({ id }) => id),
            ...(canApprove ? { approveWhenSettled: approves.on } : {}),
            ...(canRemind ? { remindEarly: reminds.on } : {}),
          });
        } catch (failure) {
          if (!(failure instanceof RpcError) || failure.code !== 'outdated') throw failure;
          void queryClient.invalidateQueries({ queryKey });
          throw new Error(outdatedMessage, { cause: failure });
        }
        // A slow or failed read must not offer the sent texts again, in this tab or the other.
        await queryClient.cancelQueries({ queryKey });
        queryClient.setQueryData<ReviewView>(
          queryKey,
          (now) => now && afterSubmit(now, view, result.reviewId),
        );
        void queryClient.invalidateQueries({ queryKey });
      })
      .then((ok) => {
        if (!ok) return;
        approves.set(null);
        reminds.set(null);
        setSent(comments.length > replies ? 'comments' : 'replies');
        onSent();
      });
  };

  const all = sentence(parts);
  const decide = waiting > 0 && (
    <span className={styles.warn}> {plural(waiting, 'suggestion')} to decide.</span>
  );
  if (!writing)
    return (
      <footer
        className={styles.bar}
        aria-label="Your review"
        role="group"
        data-part
        data-tour="review-submit"
      >
        <p className={styles.words} role="status">
          {sent !== 'nothing' && 'Your review is on GitHub. '}
          {sent === 'comments' && `Its comments are now concerns that wait for ${pr.author}. `}
          {all
            ? `Your new review, not sent: ${all}.`
            : sent === 'nothing' &&
              !waiting &&
              (finished === target ? 'Self-review finished locally.' : idle)}
          {decide}
        </p>
        {sent === 'comments' && !inTour && (
          <Button onClick={onOpenConcerns}>See your concerns</Button>
        )}
        <Button
          onClick={() => {
            setSent('nothing');
            setFinished(null);
            onWrite();
          }}
        >
          {isUnsent(view) ? 'Continue your review' : 'Write a review'}
        </Button>
      </footer>
    );
  if (pr.isOwn && view.canFinishSelfReview && !ended && !view.pendingReview && !isUnsent(view))
    return (
      <footer
        className={styles.bar}
        aria-label="Your review"
        role="group"
        data-part
        data-tour="review-submit"
      >
        <div className={styles.words}>
          <p role="status">
            {submit.busy ? 'Finishing self-review…' : 'Nothing will be posted to GitHub.'}
          </p>
          {stale && <StaleReview sessionId={view.sessionId} />}
          <ErrorText error={submit.error} />
        </div>
        <Button
          key={target + ':' + (view.selfReviewFeedback ?? '')}
          variant="primary"
          disabled={blocked}
          onClick={finishSelfReview}
        >
          Finish self-review
        </Button>
      </footer>
    );
  return (
    <footer
      className={styles.bar}
      aria-label="Submit the review"
      role="group"
      data-part
      data-tour="review-submit"
    >
      <div className={styles.words}>
        <p role="status">
          {submit.busy
            ? 'Sending your review to GitHub…'
            : all
              ? `Will be sent: ${all}.`
              : 'Nothing to send yet.'}
          {!submit.busy && decide}
        </p>
        {ended && <p>This pull request is {pr.state}. You cannot submit a review.</p>}
        {view.pendingReview && !submit.error && <p className={styles.warn}>{pendingMessage}</p>}
        {held && (
          <p className={styles.warn}>Submit waits until every suggestion is in your review.</p>
        )}
        {unsaved && (
          <p className={styles.warn}>
            You have a text that is not saved. Save it or cancel it, then submit.
          </p>
        )}
        {stale && <StaleReview sessionId={view.sessionId} />}
        <ErrorText error={submit.error} />
      </div>
      {waiting > 0 && <Button onClick={onNext}>Next to decide</Button>}
      <div
        ref={root}
        className={styles.submit}
        onBlur={(event) => {
          // Without a target, the focus went to no other control, as after a click on the text.
          if (event.relatedTarget && !root.current?.contains(event.relatedTarget))
            setMenuTarget(null);
        }}
      >
        <Button
          ref={button}
          variant="primary"
          disabled={ended}
          aria-disabled={blocked}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={open ? menuId : undefined}
          onClick={() => !blocked && setMenuTarget(open ? null : target)}
        >
          Submit review…
        </Button>
        {open && (
          <div
            ref={popup}
            data-section="dialogs"
            className={styles.popup}
            data-tour-popup
            onKeyDown={onKeyDown}
          >
            <section className={styles.overall} aria-label="Overall comment to send" tabIndex={0}>
              {overall ? (
                <>
                  <Markdown breaks text={overall.body} />
                  {!isCurrent(view, overall) && (
                    <p className={styles.warn}>
                      The pull request changed since this text was written.
                    </p>
                  )}
                </>
              ) : (
                <p>No overall comment.</p>
              )}
              {dropped > 0 && (
                <p className={styles.warn}>
                  Submit {view.discards ? 'drops' : 'leaves out'} {plural(dropped, 'suggestion')}{' '}
                  that you did not decide on.
                </p>
              )}
            </section>
            {(canApprove || canRemind) && (
              <div className={styles.choices}>
                {canApprove && (
                  <label>
                    <input
                      type="checkbox"
                      className={changes.checkbox}
                      checked={approves.on}
                      onChange={(event) => approves.set(event.target.checked)}
                    />
                    <span>
                      Let {agent} approve when my concerns are settled
                      <span className={styles.hint}>You get a notification with the reason.</span>
                    </span>
                  </label>
                )}
                {canRemind && (
                  <label>
                    <input
                      type="checkbox"
                      className={changes.checkbox}
                      checked={reminds.on}
                      onChange={(event) => reminds.set(event.target.checked)}
                    />
                    <span>
                      Remind {pr.author} of open concerns
                      <span className={styles.hint}>
                        When they request your review again too early.
                      </span>
                    </span>
                  </label>
                )}
              </div>
            )}
            {waitHint && (
              <div id={waitHintId} className={`${styles.choices} ${styles.warn}`}>
                {waitHint}
              </div>
            )}
            <div
              ref={menu}
              id={menuId}
              role="menu"
              aria-label="Submit as"
              className={styles.verdicts}
            >
              {verdicts(validatesTarget ? pr.baseRefName : undefined)
                .filter(({ event }) => event === 'comment' || !pr.isOwn)
                .map(({ event, label, hint }) => {
                  // GitHub takes an approval without text, but no other empty review.
                  const empty = event !== 'approve' && parts.length === 0;
                  // The review can change while the menu is open.
                  const waits =
                    event === 'approve'
                      ? !!waitHint
                      : view.verifyingTarget && !(event === 'comment' && repliesOnly);
                  const off = blocked || ended || empty || waits;
                  return (
                    <button
                      key={event}
                      type="button"
                      role="menuitem"
                      tabIndex={-1}
                      aria-disabled={off || undefined}
                      aria-describedby={waits ? waitHintId : undefined}
                      onClick={() => !off && send(event)}
                    >
                      <span className={styles.verdict}>
                        {label}
                        {suggested === event && <Badge tone="accent">Suggested</Badge>}
                      </span>
                      {!waits && <span className={styles.hint}>{empty ? emptyHint : hint}</span>}
                    </button>
                  );
                })}
            </div>
          </div>
        )}
      </div>
    </footer>
  );
}

/**
 * A checkbox that starts as `start`. A later choice in Your concerns, which changes `current`,
 * counts more than what the owner did with the checkbox. `set(null)` forgets that too.
 */
function useChoice(start: boolean | undefined, current: unknown) {
  const [changed, set] = useState<boolean | null>(null);
  const [before, setBefore] = useState(current);
  if (before !== current) {
    setBefore(current);
    set(null);
  }
  return { on: changed ?? start ?? false, set };
}

const sentence = (parts: string[]) =>
  parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
