import { createContext, use, useMemo, useState } from 'react';
import type { HostReviewThread, ReviewComment, ReviewView } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { useFile } from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';
import { Badge } from '../../components/Badge.tsx';
import { Button } from '../../components/Button.tsx';
import { Composer } from '../../components/chat/Composer.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { plural } from '../../components/format.ts';
import { Icon } from '../../components/Icon.tsx';
import { Markdown } from '../overview/Markdown.tsx';
import { splitLines } from '../changes/rows.ts';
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
    <div
      className={styles.draft}
      data-outdated={comment.outdated}
      role="group"
      aria-label={`${comment.replyTo ? 'Draft reply' : 'Draft comment'}${comment.toLine !== null && !comment.replyTo ? `, ${lineLabel(comment)}` : ''}`}
      data-part
      data-part-self
      tabIndex={-1}
    >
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
          <Markdown breaks className={styles.text!} text={comment.body} />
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
    <div
      className={styles.proposal}
      data-outdated={comment.outdated}
      role="group"
      aria-label={`Proposed comment, ${lineLabel(comment)}`}
      data-part
      data-part-self
      tabIndex={-1}
    >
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
          <Markdown breaks className={styles.text!} text={comment.body} />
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
 * the next Submit. A resolved thread without a draft reply shows as one line until it is opened.
 */
export function HostThreadBlock({ thread }: { thread: HostReviewThread }) {
  const { view, hidden } = useReviewState();
  const [replying, setReplying] = useState(false);
  const replies = view.comments.filter(
    (comment) =>
      comment.replyTo === thread.id && comment.state === 'draft' && !hidden.has(comment.id),
  );
  const last = thread.comments.at(-1);
  const first = thread.comments[0];
  const [opened, setOpened] = useState(false);
  const folds = thread.resolved && replies.length === 0 && !replying;
  const folded = folds && !opened;
  return (
    <div
      className={styles.hostThread}
      data-host-thread
      data-resolved={thread.resolved}
      role="group"
      aria-label="Thread on GitHub"
      data-part
      data-part-self
      tabIndex={-1}
    >
      {folds ? (
        <button
          type="button"
          className={styles.threadToggle}
          aria-expanded={!folded}
          onClick={() => setOpened(!opened)}
        >
          <Badge tone="done">resolved</Badge>
          {thread.outdated && <Badge>outdated</Badge>}
          <span className={styles.author}>{first?.author.login}</span>
          <span className={styles.excerpt}>{folded && first?.body}</span>
          <span>{plural(thread.comments.length, 'comment')}</span>
          <Icon name={folded ? 'chevron' : 'up'} size={14} />
        </button>
      ) : (
        <div className={styles.blockHeader}>
          <span>On GitHub</span>
          {thread.outdated && <Badge>outdated</Badge>}
          {thread.resolved && <Badge tone="done">resolved</Badge>}
        </div>
      )}
      {!folded && (
        <>
          {thread.comments.map((comment) => (
            <div key={comment.id} className={styles.hostComment}>
              <span className={styles.author}>{comment.author.login}</span>
              <Markdown breaks className={styles.text!} text={comment.body} />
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
        </>
      )}
    </div>
  );
}

/**
 * The drafts and proposals that no line shows: their file left the diff, was deleted or became
 * binary, their line is past the end of the open file, or their thread on GitHub is gone. Also
 * the threads on GitHub on such a file, with their draft replies. Renders nothing
 * when there are none. Needs the FileSourceContext of the review, to count the lines of the
 * file at `openPath`.
 */
export function ChangedCodeComments({
  openPath,
  visible = true,
}: {
  openPath: string | null;
  visible?: boolean;
}) {
  const { view, hidden } = useReviewState();
  const diffs = useMemo(
    () => new Map(view.workspace.diff.map((diff) => [diff.path, diff])),
    [view.workspace.diff],
  );
  const openDeleted = openPath !== null && diffs.get(openPath)?.status === 'deleted';
  const { data: content = null } = useFile(
    view.sessionId,
    view.workspace.root,
    openDeleted ? null : openPath,
    visible,
  );
  const lineCount = useMemo(
    () => (content === null ? null : splitLines(content).length),
    [content],
  );
  // A file that left the diff or became binary shows no lines, so nothing under them.
  const showsLines = (path: string) => {
    const diff = diffs.get(path);
    return diff !== undefined && !diff.binary;
  };
  // Such a thread shows here, with its draft replies inside it.
  const lostThreads = view.hostThreads.filter((thread) => !showsLines(thread.path));
  const hostIds = new Set(view.hostThreads.map((thread) => thread.id));
  const lost = view.comments.filter((comment) => {
    if (comment.state !== 'draft' && comment.state !== 'proposed') return false;
    if (hidden.has(comment.id)) return false;
    if (comment.replyTo !== null) return !hostIds.has(comment.replyTo);
    if (!showsLines(comment.path) || comment.toLine === null) return true;
    if (diffs.get(comment.path)?.status === 'deleted') return true;
    return comment.path === openPath && lineCount !== null && comment.toLine > lineCount;
  });
  if (lost.length === 0 && lostThreads.length === 0) return null;
  return (
    <section className={styles.lost} aria-label="Comments on code that changed">
      <p className={styles.muted}>
        Comments on code that changed. Their file or line is gone, so no line shows them.
      </p>
      {lostThreads.map((thread) => (
        <div key={thread.id}>
          <p className={styles.muted}>
            <code>{thread.path}</code>,{' '}
            {diffs.has(thread.path) ? 'now a binary file' : 'no longer in the pull request'}
          </p>
          <HostThreadBlock thread={thread} />
        </div>
      ))}
      {lost.map((comment) => (
        <div key={comment.id}>
          <code className={styles.muted}>{comment.path}</code>
          <CommentBlock comment={comment} />
        </div>
      ))}
    </section>
  );
}
