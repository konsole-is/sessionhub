import { request } from '../../api/bridge.ts';
import { Badge } from '../../components/Badge.tsx';
import { Composer } from '../../components/chat/Composer.tsx';
import { when } from '../../components/format.ts';
import conversation from '../git/Conversation.module.css';
import { Markdown } from '../overview/Markdown.tsx';
import { useRestartHint } from '../restart/hint.ts';
import { Answer, PUBLIC_HINT } from './Answer.tsx';
import { ThreadTalk } from './HostThread.tsx';
import { NewMark } from './NewMark.tsx';
import { OpenThread, type OpenFile } from './Place.tsx';
import { AboutConcerns, CommentMarks } from './PointCard.tsx';
import { ReviewRow } from './ReviewRow.tsx';
import { linesOfThread, newInItem, otherItemId, otherItems, type OtherItem } from './review.ts';
import { useReviewState } from './reviewState.ts';
import type { Rows } from './rows.ts';
import { Verdict } from './SentReview.tsx';
import styles from './Concerns.module.css';

function OtherRow({
  item,
  rows,
  onOpenFile,
  onOpenConcern,
}: {
  item: OtherItem;
  rows: Rows;
  onOpenFile: OpenFile;
  onOpenConcern: (id: string) => void;
}) {
  const id = otherItemId(item);
  const { view, fresh } = useReviewState();
  const unseen = newInItem(view, item).length > 0;
  const row = { open: rows.isOpen(id), onOpen: (open: boolean) => rows.setOpen(id, open) };
  if (item.kind === 'thread') {
    const { thread } = item;
    const [first] = thread.comments;
    const lines = linesOfThread(thread);
    const place = `on ${thread.path}${lines && `, ${lines}`}`;
    const meta = `${first?.author.login ?? 'someone'} · ${place} · ${when(first?.createdAt ?? 0)}`;
    const isNew = unseen || thread.comments.some((comment) => fresh?.has(comment.id));
    return (
      <ReviewRow
        {...row}
        label={`Thread ${place}`}
        icon="file"
        kind="Code thread"
        clamped
        text={first?.body ?? ''}
        meta={meta}
        status={meta}
        action={isNew ? <Badge tone="attention">New</Badge> : thread.resolved ? 'Resolved' : 'Open'}
      >
        <div className={conversation.meta}>
          <code>
            {thread.path}
            {lines && ` · ${lines}`}
          </code>
          <OpenThread thread={thread} onOpenFile={onOpenFile} />
          {thread.outdated && <Badge>outdated</Badge>}
          <span className={conversation.resolution}>
            {thread.resolved ? 'Resolved' : 'Unresolved'} on GitHub
          </span>
        </div>
        <ThreadTalk thread={thread} />
      </ReviewRow>
    );
  }
  const review = item.kind === 'review' ? item.review : null;
  const { author, body } = item.kind === 'review' ? item.review : item.comment;
  const at = item.kind === 'review' ? item.review.submittedAt : item.comment.createdAt;
  const edited = item.kind === 'comment' && item.comment.editedAt !== null;
  const meta = `${author.login} · ${when(at)}${edited ? ' · edited' : ''}`;
  return (
    <ReviewRow
      {...row}
      label={`${review ? 'Review' : 'Comment'} by ${author.login}`}
      icon={review ? 'pullRequest' : 'comment'}
      kind={review ? 'Review' : 'Comment'}
      clamped
      text={body}
      meta={meta}
      status={
        <>
          {review && <Verdict state={review.state} />} {meta}
        </>
      }
      action={
        unseen || fresh?.has(id) ? (
          <Badge tone="attention">New</Badge>
        ) : (
          review && <Verdict state={review.state} />
        )
      }
    >
      <section className={conversation.discussion}>
        <NewMark id={id} />
        <Markdown breaks text={body} />
      </section>
      <AboutConcerns commentId={id} onOpen={onOpenConcern} />
      {!review && author.login === view.host?.viewer && <CommentMarks commentId={id} />}
      <Answer
        about={{ kind: review ? 'hostReview' : 'hostComment', id }}
        target={{ kind: 'comment', commentId: id }}
      />
    </ReviewRow>
  );
}

/** What everyone wrote on the pull request outside the owner's reviews, oldest first. */
export function OtherComments({
  rows,
  onOpenFile,
  onOpenConcern,
}: {
  rows: Rows;
  onOpenFile: OpenFile;
  /** Opens the concern with this id. */
  onOpenConcern: (id: string) => void;
}) {
  const { view } = useReviewState();
  const restartHint = useRestartHint();
  const items = otherItems(view);
  return (
    <>
      {items.length === 0 && <p className={styles.dim}>No comments yet.</p>}
      <div className={conversation.conversation}>
        {items.map((item) => (
          <OtherRow
            key={otherItemId(item)}
            item={item}
            rows={rows}
            onOpenFile={onOpenFile}
            onOpenConcern={onOpenConcern}
          />
        ))}
      </div>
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
    </>
  );
}
