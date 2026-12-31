import { useState } from 'react';
import { isAutoreviewText, type ReviewConcern, type ReviewPoint } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { when } from '../../components/format.ts';
import conversation from '../git/Conversation.module.css';
import { Markdown } from '../overview/Markdown.tsx';
import { Answer } from './Answer.tsx';
import { releaseConcern } from './concernFilter.ts';
import { NewMark } from './NewMark.tsx';
import { ReviewRow } from './ReviewRow.tsx';
import { commentOf, groupName, isReviewId, noteOfPoint, waitOf } from './review.ts';
import { focusBlock, useReviewState } from './reviewState.ts';
import type { Rows } from './rows.ts';
import styles from './Concerns.module.css';

/** Undoes the match of the comment `commentId` to `point`. */
export function Unmatch({ point, commentId }: { point: ReviewPoint; commentId: string }) {
  const { view } = useReviewState();
  const action = useAction();
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        aria-disabled={action.busy}
        onClick={(event) => {
          if (action.busy) return;
          // The button goes away with the match.
          focusBlock(event.currentTarget);
          void action.run(() =>
            request('reviews.editPoint', {
              sessionId: view.sessionId,
              id: point.id,
              action: 'unmatch',
              commentId,
            }),
          );
        }}
      >
        Not about this
      </Button>
      <ErrorText error={action.error} />
    </>
  );
}

/** The comments and the commits that belong to `point`, oldest first. */
function SinceThen({ point }: { point: ReviewPoint }) {
  const { view } = useReviewState();
  const { viewer } = view.host!;
  if (point.since.length === 0) return null;
  return (
    <section className={conversation.discussion}>
      <b>Since then</b>
      <ol className={styles.since} aria-label="Since then">
        {point.since.map((match) => {
          if (match.kind === 'commit')
            return (
              <li key={match.oid}>
                <b>
                  Commit <code>{match.oid.slice(0, 7)}</code>
                </b>{' '}
                <small>{when(match.at)}</small>
                <p>{match.subject}</p>
              </li>
            );
          const comment = commentOf(view, match.id);
          if (!comment) return null;
          const own = comment.author.login === viewer;
          const canUnmatch = !own || (view.pullRequest.isOwn && !isAutoreviewText(comment.body));
          return (
            <li key={match.id}>
              <div className={styles.sinceHead}>
                <span>
                  <b>{own ? 'You' : comment.author.login} commented on the pull request</b>{' '}
                  <small>{when(comment.at)}</small> <NewMark id={match.id} />
                </span>
                {canUnmatch && <Unmatch point={point} commentId={match.id} />}
              </div>
              <Markdown breaks text={comment.body} />
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** A concern from a comment on the whole pull request, as a row that opens in place. */
export function PointCard({
  concern,
  point,
  rows,
  onPost,
}: {
  concern: ReviewConcern;
  point: ReviewPoint;
  rows: Rows;
  /** Called before the reply of the owner goes out. */
  onPost?: () => void;
}) {
  const { view, agent } = useReviewState();
  const action = useAction();
  const [whole, setWhole] = useState(false);
  const { sessionId } = view;
  const { group } = concern;
  const comment = commentOf(view, point.commentId);
  const isWhole = point.by === 'you' || comment?.body.trim() === point.text;
  const from = isReviewId(view, point.commentId)
    ? 'From your overall comment'
    : 'From your comment';
  const note = noteOfPoint(view, point, waitOf(view, concern, agent));
  const run = (send: () => Promise<unknown>) => {
    if (action.busy) return;
    void action.run(send).then((done) => {
      if (done) releaseConcern(sessionId, point.id);
    });
  };
  const settle = (settled: boolean) =>
    run(() => request('reviews.settle', { sessionId, id: point.id, settled }));
  return (
    <ReviewRow
      label={`Your concern: ${point.text}`}
      icon="comment"
      kind="Comment"
      text={point.text}
      meta={`${from} · ${note}`}
      status={`${groupName(view, group)} · ${note}`}
      needsYou={group === 'needs_you'}
      action={
        group === 'needs_you' ? (
          <>
            <b>Needs you</b>Review
          </>
        ) : group === 'settled' ? (
          'Settled'
        ) : (
          'Open'
        )
      }
      buttons={
        group === 'settled' ? (
          <Button
            size="sm"
            variant="ghost"
            aria-disabled={action.busy}
            onClick={() => settle(false)}
          >
            Reopen
          </Button>
        ) : (
          <>
            <Button
              size="sm"
              variant="ghost"
              aria-disabled={action.busy}
              onClick={() =>
                run(() =>
                  request('reviews.editPoint', { sessionId, id: point.id, action: 'remove' }),
                )
              }
            >
              Not a concern
            </Button>
            <Button
              size="sm"
              variant="primary"
              aria-disabled={action.busy}
              onClick={() => settle(true)}
            >
              Settle
            </Button>
          </>
        )
      }
      error={action.error}
      open={rows.isOpen(point.id)}
      onOpen={(open) => rows.setOpen(point.id, open)}
    >
      <div className={conversation.meta}>
        <span>{from}</span>
        {!isWhole && comment && (
          <button type="button" aria-expanded={whole} onClick={() => setWhole(!whole)}>
            {whole ? 'Hide my comment' : 'Show my whole comment'}
          </button>
        )}
      </div>
      <section className={conversation.discussion} aria-label="Your concern">
        {point.by === 'you' ? (
          <Markdown breaks text={point.text} />
        ) : (
          <p>
            <b className={styles.request}>{point.text}</b>
          </p>
        )}
        {whole && comment && (
          <div className={styles.whole}>
            <Markdown breaks text={comment.body} />
          </div>
        )}
      </section>
      <SinceThen point={point} />
      <Answer
        about={{ kind: 'point', id: point.id }}
        concern={concern}
        target={{ kind: 'point', id: point.id }}
        onPost={onPost}
      />
    </ReviewRow>
  );
}

/**
 * What the agent and the owner found in the comment `commentId` of the owner besides its
 * concerns: a removed point, and a way to make the whole comment a concern.
 */
export function CommentMarks({ commentId }: { commentId: string }) {
  const { view, agent } = useReviewState();
  const action = useAction();
  const { sessionId } = view;
  if (!view.points) return null;
  const points = view.points.filter((point) => point.commentId === commentId);
  const removed = points.filter((point) => point.removed);
  const unread = view.unreadComments?.includes(commentId);
  if (view.pullRequest.isOwn && !unread && removed.length === 0) return null;
  const run = (send: () => Promise<unknown>) => {
    if (!action.busy) void action.run(send);
  };
  return (
    <div className={styles.marks}>
      {unread && (
        <p className={styles.dim}>{agent} did not look for concerns in this comment yet.</p>
      )}
      {removed.map((point) => (
        <p key={point.id} className={styles.dim}>
          Not a concern: {point.by === 'you' ? 'the whole comment' : point.text}{' '}
          <Button
            size="sm"
            variant="ghost"
            aria-disabled={action.busy}
            onClick={(event) => {
              focusBlock(event.currentTarget);
              run(() =>
                request('reviews.editPoint', { sessionId, id: point.id, action: 'restore' }),
              );
            }}
          >
            Undo
          </Button>
        </p>
      ))}
      {!view.pullRequest.isOwn && !points.some((point) => !point.removed || point.by === 'you') && (
        <Button
          size="sm"
          variant="ghost"
          aria-disabled={action.busy}
          onClick={(event) => {
            focusBlock(event.currentTarget);
            run(() => request('reviews.markConcern', { sessionId, commentId }));
          }}
        >
          Mark as a concern
        </Button>
      )}
      <ErrorText error={action.error} />
    </div>
  );
}

/** The concerns that the comment `commentId` belongs to, each as a link to it. */
export function AboutConcerns({
  commentId,
  onOpen,
}: {
  commentId: string;
  /** Opens the concern with this id. */
  onOpen: (id: string) => void;
}) {
  const { view } = useReviewState();
  const comment = commentOf(view, commentId);
  const own = comment?.author.login === view.host?.viewer;
  const canUnmatch =
    !own || (view.pullRequest.isOwn && !!comment && !isAutoreviewText(comment.body));
  const points = (view.points ?? []).filter(
    ({ removed, since }) =>
      !removed && since.some((match) => match.kind === 'comment' && match.id === commentId),
  );
  return points.map((point) => (
    <div key={point.id} className={`${conversation.meta} ${styles.about}`}>
      <span>About your concern</span>
      <button type="button" onClick={() => onOpen(point.id)}>
        {point.text}
      </button>
      {canUnmatch && <Unmatch point={point} commentId={commentId} />}
    </div>
  ));
}
