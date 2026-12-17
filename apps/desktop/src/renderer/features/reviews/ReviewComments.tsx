import { createContext, use, useState } from 'react';
import type { HostReviewThread, ReviewComment, ReviewView } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { Badge } from '../../components/Badge.tsx';
import { Button } from '../../components/Button.tsx';
import { Composer } from '../../components/chat/Composer.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { rangeLabel } from '../changes/ThreadBlock.tsx';
import styles from './ReviewView.module.css';

/** What the blocks of a review share: the view, and the comment that is open for editing. */
export interface ReviewState {
  view: ReviewView;
  /** The id of the comment whose text field is open, or null. */
  editing: number | null;
  setEditing: (id: number | null) => void;
  /** Hides a proposal that the daemon rejected, before the view reads the review again. */
  hide: (id: number) => void;
  hidden: ReadonlySet<number>;
}

export const ReviewContext = createContext<ReviewState | null>(null);

function useReviewState(): ReviewState {
  const state = use(ReviewContext);
  if (!state) throw new Error('A review block needs a ReviewContext.');
  return state;
}

/** The comments of the review that show under their lines: no rejected, sent or reply ones. */
export const lineComments = (view: ReviewView, hidden: ReadonlySet<number>) =>
  view.comments.filter(
    (comment) =>
      comment.replyTo === null &&
      (comment.state === 'draft' || comment.state === 'proposed') &&
      !hidden.has(comment.id),
  );

/** The field that edits the text of a comment. */
function EditField({
  comment,
  saveLabel,
  onSave,
}: {
  comment: ReviewComment;
  saveLabel: string;
  onSave: (body: string) => Promise<unknown>;
}) {
  const { setEditing } = useReviewState();
  const [body, setBody] = useState(comment.body);
  const save = useAction();
  return (
    <div className={styles.editField}>
      <textarea
        aria-label="Comment text"
        autoFocus
        rows={3}
        value={body}
        onChange={(event) => setBody(event.target.value)}
      />
      <div className={styles.actions}>
        <Button
          size="sm"
          variant="primary"
          aria-disabled={save.busy || body.trim() === ''}
          onClick={() => {
            if (body.trim() === '') return;
            void save.run(() => onSave(body.trim())).then((ok) => ok && setEditing(null));
          }}
        >
          {saveLabel}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
          Cancel
        </Button>
      </div>
      <ErrorText error={save.error} />
    </div>
  );
}

/** A review comment on one line has no first line, where a thread repeats the line. */
const lineLabel = (comment: ReviewComment) =>
  rangeLabel({ fromLine: comment.fromLine ?? comment.toLine, toLine: comment.toLine });

const update = (
  sessionId: string,
  id: number,
  action: 'accept' | 'reject' | 'delete' | 'edit',
  body?: string,
) =>
  request('reviews.updateComment', {
    sessionId,
    id,
    action,
    ...(body !== undefined ? { body } : {}),
  });

/** A draft of the owner: it goes out with the next Submit, unless a push made it outdated. */
function DraftBlock({ comment }: { comment: ReviewComment }) {
  const { view, editing, setEditing } = useReviewState();
  const remove = useAction();
  return (
    <div className={styles.draft} data-outdated={comment.outdated}>
      <div className={styles.blockHeader}>
        <span>{comment.replyTo ? 'Draft reply' : 'Draft comment'}</span>
        {comment.toLine !== null && !comment.replyTo && (
          <span className={styles.muted}>· {lineLabel(comment)}</span>
        )}
        {comment.outdated && <Badge tone="attention">Outdated: the code changed</Badge>}
      </div>
      {editing === comment.id ? (
        <EditField
          comment={comment}
          saveLabel="Save"
          onSave={(body) => update(view.sessionId, comment.id, 'edit', body)}
        />
      ) : (
        <>
          <p className={styles.text}>{comment.body}</p>
          <div className={styles.actions}>
            <Button size="sm" variant="ghost" onClick={() => setEditing(comment.id)}>
              Edit
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-disabled={remove.busy}
              onClick={() => void remove.run(() => update(view.sessionId, comment.id, 'delete'))}
            >
              Delete
            </Button>
          </div>
          <ErrorText error={remove.error} />
        </>
      )}
    </div>
  );
}

/** A comment that the review session proposes. Nothing goes out until the owner accepts it. */
function ProposalBlock({ comment }: { comment: ReviewComment }) {
  const { view, editing, setEditing, hide } = useReviewState();
  const act = useAction();
  return (
    <div className={styles.proposal} data-outdated={comment.outdated}>
      <div className={styles.blockHeader}>
        <span>Proposed by the review session</span>
        <span className={styles.muted}>· {lineLabel(comment)}</span>
        {comment.outdated && <Badge tone="attention">Outdated: the code changed</Badge>}
      </div>
      {editing === comment.id ? (
        <EditField
          comment={comment}
          saveLabel="Save and accept"
          // An edit also turns the proposal into a draft.
          onSave={(body) => update(view.sessionId, comment.id, 'edit', body)}
        />
      ) : (
        <>
          <p className={styles.text}>{comment.body}</p>
          <div className={styles.actions}>
            <Button
              size="sm"
              aria-disabled={act.busy}
              onClick={() => void act.run(() => update(view.sessionId, comment.id, 'accept'))}
            >
              Accept
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setEditing(comment.id)}>
              Edit
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-disabled={act.busy}
              onClick={() =>
                void act
                  .run(() => update(view.sessionId, comment.id, 'reject'))
                  .then((ok) => ok && hide(comment.id))
              }
            >
              Reject
            </Button>
          </div>
          <ErrorText error={act.error} />
        </>
      )}
    </div>
  );
}

/** A draft or a proposal, by its state. */
export function CommentBlock({ comment }: { comment: ReviewComment }) {
  return comment.state === 'proposed' ? (
    <ProposalBlock comment={comment} />
  ) : (
    <DraftBlock comment={comment} />
  );
}

/**
 * A review thread that exists on GitHub. It is read-only: a reply is a draft that goes out with
 * the next Submit.
 */
export function HostThreadBlock({ thread }: { thread: HostReviewThread }) {
  const { view, hidden } = useReviewState();
  const [replying, setReplying] = useState(false);
  const replies = view.comments.filter(
    (comment) =>
      comment.replyTo === thread.id && comment.state === 'draft' && !hidden.has(comment.id),
  );
  const last = thread.comments.at(-1);
  return (
    <div className={styles.hostThread} data-host-thread data-resolved={thread.resolved}>
      <div className={styles.blockHeader}>
        <span>On GitHub</span>
        {thread.outdated && <Badge>outdated</Badge>}
        {thread.resolved && <Badge tone="done">resolved</Badge>}
      </div>
      {thread.comments.map((comment) => (
        <div key={comment.id} className={styles.hostComment}>
          <span className={styles.author}>{comment.author.login}</span>
          <p className={styles.text}>{comment.body}</p>
        </div>
      ))}
      {replies.map((reply) => (
        <DraftBlock key={reply.id} comment={reply} />
      ))}
      {replying ? (
        <Composer
          autoFocus
          placeholder={`Reply to ${last?.author.login ?? 'the thread'}`}
          onCancel={() => setReplying(false)}
          onSend={async (body) => {
            await request('reviews.addDraft', {
              sessionId: view.sessionId,
              replyTo: thread.id,
              body,
              origin: 'you',
            });
            setReplying(false);
          }}
        />
      ) : (
        <div className={styles.actions}>
          <Button size="sm" variant="ghost" onClick={() => setReplying(true)}>
            Reply
          </Button>
        </div>
      )}
    </div>
  );
}
