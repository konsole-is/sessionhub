import { useLayoutEffect, useRef, useState } from 'react';
import type { HostReviewThread, ReviewComment, ReviewView } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { Button } from '../../components/Button.tsx';
import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { basename, plural } from '../../components/format.ts';
import { LoadingDots } from '../../components/LoadingDots.tsx';
import changes from '../changes/Changes.module.css';
import { lineLabel, useUpdateComment } from './ReviewComments.tsx';
import { useRestartHint } from '../restart/hint.ts';
import {
  commentsInOrder,
  concernItems,
  concernThreads,
  groupName,
  isUnsent,
  linesOfThread,
  overallOf,
  suggestedOverall,
  undecided,
  type DraftEntry,
} from './review.ts';
import { editName } from './keptTexts.ts';
import { useReviewState } from './reviewState.ts';
import { holdingSubmit } from './unsaved.ts';
import styles from './WriteReview.module.css';

/** The file and the lines of a comment. A push moves the lines of a thread, not of a reply to it. */
function placeOf(view: ReviewView, comment: ReviewComment): string {
  const thread = view.hostThreads.find(({ id }) => id === comment.replyTo);
  const { path } = thread ?? comment;
  const lines = thread
    ? linesOfThread(thread)
    : comment.toLine === null
      ? ''
      : lineLabel(comment).toLowerCase();
  const name = path.slice(path.lastIndexOf('/') + 1);
  return `${comment.replyTo === null ? '' : 'Reply · '}${name}${lines && ` · ${lines}`}`;
}

const states = {
  none: { label: 'Not written' },
  decide: { label: 'To decide', tone: 'attention' },
  in: { label: 'In review', tone: 'accent' },
  outdated: { label: 'Outdated', tone: 'attention' },
  unsaved: { label: 'Not saved' },
} as const;

function Item({
  title,
  state,
  text,
  current,
  onOpen,
}: {
  title: string;
  state: { label: string; tone?: 'attention' | 'accent' | undefined };
  text: string;
  current: boolean;
  onOpen: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        className={`${changes.commentLink} ${styles.item}`}
        aria-current={current}
        onClick={onOpen}
      >
        <span className={styles.itemTitle}>{title}</span>
        <span className={styles.state} data-tone={state.tone}>
          {state.label}
        </span>
        {text && <span className={styles.preview}>{text}</span>}
      </button>
    </li>
  );
}

export function OpenConcerns({
  path,
  onOpen,
  onOpenPoint,
}: {
  path: string | null;
  onOpen: (thread: HostReviewThread) => void;
  onOpenPoint: (id: string) => void;
}) {
  const { view, openThreads } = useReviewState();
  const open = concernItems(view).filter(({ concern }) => concern.group !== 'settled');
  if (open.length === 0) return <p className={styles.dim}>No open concerns.</p>;
  return (
    <section aria-label="Open concerns" data-part data-part-start>
      <ul className={styles.entries}>
        {open.map(({ concern, thread, point }) => (
          <Item
            key={concern.id}
            title={
              thread
                ? [basename(thread.path), linesOfThread(thread)].filter(Boolean).join(' · ')
                : 'Whole pull request'
            }
            state={{
              label: groupName(view, concern.group),
              tone: concern.group === 'needs_you' ? 'attention' : undefined,
            }}
            text={thread ? (thread.comments[0]?.body ?? '') : point.text}
            current={
              thread?.path === path && openThreads?.size === 1 && openThreads.has(concern.id)
            }
            onOpen={() => (thread ? onOpen(thread) : onOpenPoint(concern.id))}
          />
        ))}
      </ul>
    </section>
  );
}

/** Asks the agent for suggestions, and says when it found nothing. */
function Suggestions() {
  const { view, agent } = useReviewState();
  const ask = useAction();
  const { state } = view.pullRequest;
  const asked = view.suggestions;
  if (asked?.state === 'asked')
    return (
      <p className={styles.dim} role="status">
        {agent} reads the changes
        <LoadingDots />
      </p>
    );
  return (
    <>
      {asked?.found === 0 && (
        <p className={styles.dim}>{agent} read the changes and found nothing new.</p>
      )}
      <Button
        size="sm"
        disabled={state === 'merged' || state === 'closed'}
        aria-disabled={ask.busy}
        onClick={() =>
          void ask.run(async () => {
            if (!(await request('reviews.propose', { sessionId: view.sessionId })))
              throw new Error(`${agent} is not running. Reopen the session, then ask again.`);
          })
        }
      >
        {asked ? 'Suggest more comments' : `Let ${agent} suggest comments`}
      </Button>
      <ErrorText error={ask.error} />
    </>
  );
}

/** Puts each suggestion on a line in the review. It stops at the first one that fails. */
function AddAll() {
  const { view } = useReviewState();
  const act = useAction();
  const update = useUpdateComment(view.sessionId);
  const ids = undecided(view);
  const waiting = view.comments.filter(({ id }) => ids.includes(id));
  return (
    <>
      {waiting.length > 1 && (
        <Button
          size="sm"
          variant="ghost"
          aria-disabled={act.busy}
          onClick={() =>
            void act.run(() =>
              holdingSubmit(view.sessionId, async () => {
                for (const { id, body } of waiting) await update(id, 'accept', { replaces: body });
              }),
            )
          }
        >
          Add all {waiting.length} to your review
        </Button>
      )}
      <ErrorText error={act.error} />
    </>
  );
}

/** Deletes everything that is not sent, after a question. */
function Discard({ onDiscarded }: { onDiscarded: () => void }) {
  const { view, agent } = useReviewState();
  const restartHint = useRestartHint();
  const [asks, setAsks] = useState(false);
  const discard = useAction();
  if (!view.discards)
    return (
      <p className={styles.dim}>
        This version of the daemon cannot discard a review. {restartHint}
      </p>
    );
  return (
    <>
      <Button size="sm" variant="ghost" className={styles.discard} onClick={() => setAsks(true)}>
        Discard review
      </Button>
      {asks && (
        <ConfirmDialog
          title="Discard your review?"
          icon="warning"
          confirm="Discard"
          variant="danger"
          busy={discard.busy}
          error={discard.error}
          onClose={() => setAsks(false)}
          onConfirm={() =>
            void discard
              .run(() => request('reviews.discard', { sessionId: view.sessionId }))
              .then((ok) => {
                if (!ok) return;
                setAsks(false);
                onDiscarded();
              })
          }
        >
          This deletes your overall comment, your line comments and the suggestions of {agent}. The
          reviews that you sent stay on GitHub.
        </ConfirmDialog>
      )}
    </>
  );
}

export function NewReviewList({
  current,
  reveal,
  onOpen,
  onClose,
  onDiscarded,
  showEarlier,
  onShowEarlier,
}: {
  /** The entry that the owner opened last. */
  current: DraftEntry | null;
  /** Another number scrolls the list to `current`, also when that is the same entry. */
  reveal: number;
  onOpen: (entry: DraftEntry) => void;
  /** Goes back to the concerns. Absent while there is nothing to follow. */
  onClose?: (() => void) | undefined;
  onDiscarded: () => void;
  showEarlier: boolean;
  onShowEarlier: (show: boolean) => void;
}) {
  const { view, texts } = useReviewState();
  const overall = overallOf(view);
  const suggested = suggestedOverall(view);
  const comments = commentsInOrder(view).filter(({ state }) => state !== 'rejected');
  const earlier = concernThreads(view).length;
  const entries = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    entries.current?.querySelector('[aria-current="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [current, reveal]);
  return (
    <section
      className={styles.review}
      aria-label="Your new review"
      data-tour="review-draft"
      data-part
    >
      {onClose && (
        <header>
          <h3>Your new review</h3>
          <Button size="sm" variant="ghost" onClick={onClose}>
            Close
          </Button>
        </header>
      )}
      <div className={styles.content} data-part data-part-start>
        <ul ref={entries} className={styles.entries} data-list-scroller>
          <Item
            title="Overall comment"
            state={overall ? states.in : suggested ? states.decide : states.none}
            text={(overall ?? suggested)?.body ?? ''}
            current={current === 'overall'}
            onOpen={() => onOpen('overall')}
          />
          {comments.map((comment) => (
            <Item
              key={comment.id}
              title={placeOf(view, comment)}
              state={
                texts?.names.has(editName(comment.id))
                  ? states.unsaved
                  : comment.outdated
                    ? states.outdated
                    : comment.state === 'proposed'
                      ? states.decide
                      : states.in
              }
              text={comment.body}
              current={current === comment.id}
              onOpen={() => onOpen(comment.id)}
            />
          ))}
        </ul>
        {comments.length === 0 && (
          <p className={styles.dim}>
            Click a line number in the code to comment on it. Drag to select more lines.
          </p>
        )}
        <Suggestions />
        <AddAll />
        {earlier > 0 && (
          <label className={changes.reviewed}>
            <input
              type="checkbox"
              className={changes.checkbox}
              checked={showEarlier}
              onChange={(event) => onShowEarlier(event.target.checked)}
            />
            Show {plural(earlier, 'earlier concern')}
          </label>
        )}
        {isUnsent(view) && <Discard onDiscarded={onDiscarded} />}
      </div>
    </section>
  );
}
