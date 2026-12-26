import type { HostReview, HostReviewThread } from '@sessionhub/protocol';
import { bridge } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { Badge } from '../../components/Badge.tsx';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { plural, when } from '../../components/format.ts';
import { Icon } from '../../components/Icon.tsx';
import { Markdown } from '../overview/Markdown.tsx';
import { Answer } from './Answer.tsx';
import { COMMIT_GONE, CommitExcerpt } from './Excerpt.tsx';
import { NewMark } from './NewMark.tsx';
import { OpenThread, Place, type Lines, type OpenFile } from './Place.tsx';
import { lineLabel } from './ReviewComments.tsx';
import { sentThreads, stateOf } from './review.ts';
import { useReviewState } from './reviewState.ts';
import styles from './ReviewsView.module.css';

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

const states = {
  resolved: <Badge tone="done">Resolved</Badge>,
  answered: <Badge tone="accent">Answered</Badge>,
  open: <Badge>No reply yet</Badge>,
};

/** A line comment that went out, under the code that it was written on, with its answers. */
function SentComment({
  thread,
  commit,
  onOpenFile,
}: {
  thread: HostReviewThread;
  /** The commit of the review, or null when the host does not have it. */
  commit: string | null;
  onOpenFile: OpenFile;
}) {
  const { view } = useReviewState();
  const line = thread.originalLine ?? thread.line;
  const at: Lines = {
    path: thread.path,
    fromLine: thread.originalStartLine ?? null,
    toLine: line,
  };
  const place = line === null ? '' : `, ${lineLabel(at).toLowerCase()}`;
  return (
    <article
      className={styles.card}
      aria-label={`Comment on ${thread.path}${place}`}
      data-part
      data-part-self
      tabIndex={-1}
    >
      <header className={styles.cardHead}>
        <Place at={at} />
        {states[stateOf(thread)]}
        {thread.outdated && <Badge>Outdated</Badge>}
        <OpenThread thread={thread} onOpenFile={onOpenFile} />
      </header>
      {line !== null &&
        (thread.oldSide ? (
          <p className={styles.noCode}>This comment is on lines that the pull request removed.</p>
        ) : commit === null ? (
          <p className={styles.noCode}>{COMMIT_GONE}</p>
        ) : (
          <CommitExcerpt
            view={view}
            commit={commit}
            path={thread.path}
            from={at.fromLine ?? line}
            to={line}
          />
        ))}
      <div className={styles.comment} data-comment-kind="review">
        {thread.comments.map((comment, index) => (
          <div key={comment.id} className={styles.message}>
            {index > 0 && (
              <p className={styles.who}>
                <b>{comment.author.login}</b> {when(comment.createdAt)} <NewMark id={comment.id} />{' '}
                {comment.pending && <Badge>Not submitted</Badge>}
              </p>
            )}
            <Markdown breaks text={comment.body} />
          </div>
        ))}
        <Answer
          about={{ kind: 'hostThread', id: thread.id }}
          target={{ kind: 'thread', threadId: thread.id }}
        />
      </div>
    </article>
  );
}

/** A review that the owner sent, with what became of each comment. */
export function SentReview({ id, onOpenFile }: { id: string; onOpenFile: OpenFile }) {
  const { view } = useReviewState();
  const browser = useAction();
  const review = view.host?.sentReviews.find((each) => each.id === id);
  if (!review)
    return (
      <p className={styles.empty} role="status">
        Your review is on GitHub. It shows here after the next read of the pull request.
      </p>
    );
  const { url } = review;
  const threads = sentThreads(view, id);
  const resolved = threads.filter((thread) => thread.resolved).length;
  return (
    <div className={styles.page}>
      <section aria-label="Overall comment" tabIndex={-1}>
        <div className={styles.sectionHead}>
          <h3>Your review</h3>
          <Verdict state={review.state} />
          <span className={styles.dim}>{when(review.submittedAt)}</span>
          {url && (
            <Button
              className={styles.end}
              size="sm"
              variant="ghost"
              disabled={browser.busy}
              onClick={() => void browser.run(() => bridge().openUrl(url))}
            >
              <Icon name="external" size={13} />
              Open on GitHub
            </Button>
          )}
        </div>
        <ErrorText error={browser.error} />
        {review.body.trim() ? (
          <>
            <Markdown breaks className={styles.prose!} text={review.body} />
            <Answer
              about={{ kind: 'hostReview', id }}
              target={{ kind: 'comment', commentId: id }}
            />
          </>
        ) : (
          <p className={styles.dim}>This review has no overall comment.</p>
        )}
      </section>
      {threads.length > 0 && (
        <section aria-label="Line comments" className={styles.list} tabIndex={-1}>
          <div className={styles.sectionHead}>
            <h3>Line comments</h3>
            <span className={styles.dim}>
              {plural(threads.length, 'comment')} · {resolved} resolved
            </span>
          </div>
          {threads.map((thread) => (
            <SentComment
              key={thread.id}
              thread={thread}
              commit={review.commitOid ?? null}
              onOpenFile={onOpenFile}
            />
          ))}
        </section>
      )}
    </div>
  );
}
