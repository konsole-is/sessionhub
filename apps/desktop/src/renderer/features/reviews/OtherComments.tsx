import type { HostComment, HostReview } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { Composer } from '../../components/chat/Composer.tsx';
import { when } from '../../components/format.ts';
import { Markdown } from '../overview/Markdown.tsx';
import { useRestartHint } from '../restart/hint.ts';
import { Answer, PUBLIC_HINT } from './Answer.tsx';
import { NewMark } from './NewMark.tsx';
import type { OpenFile } from './Place.tsx';
import { HostThreadBlock } from './ReviewComments.tsx';
import { otherItems } from './review.ts';
import { useReviewState } from './reviewState.ts';
import { Verdict } from './SentReview.tsx';
import styles from './ReviewsView.module.css';

/** A comment on the whole pull request, or the overall comment of another reviewer. */
function Whole({ comment, review }: { comment: HostComment; review?: HostReview }) {
  const { login } = comment.author;
  return (
    <article
      className={styles.card}
      aria-label={`${review ? 'Review' : 'Comment'} by ${login}`}
      data-part
      data-part-self
      tabIndex={-1}
    >
      <header className={styles.cardHead}>
        <b>{login}</b>
        {review && <Verdict state={review.state} />}
        <NewMark id={comment.id} />
        <span className={styles.dim}>
          {review ? 'overall comment' : 'on the pull request'}, {when(comment.createdAt)}
          {comment.editedAt !== null && ' · edited'}
        </span>
      </header>
      <div className={styles.comment}>
        <Markdown breaks text={comment.body} />
        <Answer
          about={{ kind: review ? 'hostReview' : 'hostComment', id: comment.id }}
          target={{ kind: 'comment', commentId: comment.id }}
        />
      </div>
    </article>
  );
}

/** What everyone wrote on the pull request outside the owner's reviews, oldest first. */
export function OtherComments({ onOpenFile }: { onOpenFile: OpenFile }) {
  const { view } = useReviewState();
  const restartHint = useRestartHint();
  const items = otherItems(view);
  return (
    <div className={styles.page}>
      <section aria-label="Other comments" className={styles.list} tabIndex={-1}>
        <div className={styles.sectionHead}>
          <h3>Other comments</h3>
          <span className={styles.dim}>
            Everything on the pull request outside your reviews, oldest first
          </span>
        </div>
        {items.length === 0 && <p className={styles.dim}>No comments yet.</p>}
        {items.map((item) =>
          item.kind === 'thread' ? (
            <HostThreadBlock key={item.thread.id} thread={item.thread} onOpenFile={onOpenFile} />
          ) : item.kind === 'comment' ? (
            <Whole key={item.comment.id} comment={item.comment} />
          ) : (
            <Whole
              key={item.review.id}
              comment={{ ...item.review, createdAt: item.review.submittedAt, editedAt: null }}
              review={item.review}
            />
          ),
        )}
      </section>
      {view.host ? (
        <Composer
          placeholder="Comment on the pull request"
          sendLabel="Post"
          hint={PUBLIC_HINT}
          onSend={(body) =>
            request('reviews.reply', {
              sessionId: view.sessionId,
              target: { kind: 'pullRequest' },
              body,
            })
          }
        />
      ) : (
        <p className={styles.dim}>
          This version of the daemon does not read the comments on the pull request. {restartHint}
        </p>
      )}
    </div>
  );
}
