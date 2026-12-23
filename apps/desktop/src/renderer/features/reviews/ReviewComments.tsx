import { createContext, use, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { HostReviewThread, ReviewComment, ReviewView } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { keys, useFile } from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';
import { Badge } from '../../components/Badge.tsx';
import { Button } from '../../components/Button.tsx';
import { Composer } from '../../components/chat/Composer.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { plural } from '../../components/format.ts';
import { Icon } from '../../components/Icon.tsx';
import { DraftSpeech } from '../speech/DraftSpeech.tsx';
import { useUnsavedField } from './unsaved.ts';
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
  /** The name of the agent of the session, as the texts show it. */
  agent: string;
}

export const ReviewContext = createContext<ReviewState | null>(null);

export function useReviewState(): ReviewState {
  const state = use(ReviewContext);
  if (!state) throw new Error('A review block needs a ReviewContext.');
  return state;
}

/** The comments of the review that show under their lines: no rejected, sent or reply ones. */
export const lineComments = (view: ReviewView) =>
  view.comments.filter(
    (comment) =>
      comment.replyTo === null && (comment.state === 'draft' || comment.state === 'proposed'),
  );

/** Focuses the block around `element`, for a control that goes away with its own action. */
export const focusBlock = (element: Element | null) =>
  element?.parentElement?.closest<HTMLElement>('[tabindex="-1"]')?.focus();

/** The field that edits the text of a comment, with the microphone. */
export function EditField({
  label,
  value,
  saveLabel = 'Save',
  allowEmpty = false,
  onSave,
  onClose,
}: {
  label: string;
  value: string;
  saveLabel?: string;
  allowEmpty?: boolean;
  onSave: (body: string) => Promise<unknown>;
  /** Called after a save, and on Cancel. */
  onClose: () => void;
}) {
  const [body, setBody] = useState(value);
  const [dictating, setDictating] = useState(false);
  const save = useAction();
  const field = useRef<HTMLTextAreaElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const { view } = useReviewState();
  useUnsavedField(view.sessionId, save.busy || dictating || body !== value);
  const blocked = save.busy || dictating || (!allowEmpty && body.trim() === '');
  const close = () => {
    focusBlock(root.current);
    onClose();
  };
  return (
    <div ref={root} className={styles.editField} data-composer>
      <textarea
        ref={field}
        aria-label={label}
        autoFocus
        rows={3}
        value={body}
        readOnly={save.busy}
        onChange={(event) => setBody(event.target.value)}
      />
      <div className={styles.actions}>
        <Button
          size="sm"
          variant="primary"
          aria-disabled={blocked}
          onClick={() => {
            if (blocked) return;
            void save.run(() => onSave(body.trim())).then((ok) => ok && close());
          }}
        >
          {saveLabel}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-disabled={save.busy}
          onClick={() => !save.busy && close()}
        >
          Cancel
        </Button>
        <span className={styles.end} />
        <DraftSpeech
          field={field}
          disabled={save.busy}
          cancelClassName={styles.cancelSpeech!}
          onBusy={setDictating}
        />
      </div>
      <ErrorText error={save.error} />
    </div>
  );
}

/** A review comment on one line has no first line, where a thread repeats the line. */
export const lineLabel = (comment: Pick<ReviewComment, 'fromLine' | 'toLine'>) =>
  rangeLabel({ fromLine: comment.fromLine ?? comment.toLine, toLine: comment.toLine });

type CommentAction = 'accept' | 'reject' | 'undo' | 'delete' | 'edit';

/** Acts on a comment of the review, and shows the result before the next read of the review. */
export function useUpdateComment(sessionId: string) {
  const queryClient = useQueryClient();
  return async (id: number, action: CommentAction, body?: string) => {
    const updated = await request('reviews.updateComment', {
      sessionId,
      id,
      action,
      ...(body !== undefined ? { body } : {}),
    });
    const queryKey = keys.review(sessionId);
    // A write to the cache clears the error of a failed read, and Submit then sends old texts.
    if (queryClient.getQueryState(queryKey)?.error)
      return queryClient.invalidateQueries({ queryKey });
    queryClient.setQueryData<ReviewView>(
      queryKey,
      (view) =>
        view && {
          ...view,
          comments: updated
            ? view.comments.map((comment) => (comment.id === id ? updated : comment))
            : view.comments.filter((comment) => comment.id !== id),
        },
    );
  };
}

/** The text of a suggestion or of a comment in the review, with the actions of its state. */
export function CommentContent({ comment }: { comment: ReviewComment }) {
  const { view, editing, setEditing } = useReviewState();
  const act = useAction();
  const update = useUpdateComment(view.sessionId);
  const root = useRef<HTMLDivElement>(null);
  const proposed = comment.state === 'proposed';
  // An older daemon, which sends no overall comment, rejects only a suggestion.
  const rejects = comment.origin === 'agent' && (proposed || view.overall !== undefined);
  const run = (action: CommentAction) => {
    void act.run(() => update(comment.id, action)).then((ok) => ok && focusBlock(root.current));
  };
  if (editing === comment.id)
    return (
      <EditField
        label="Comment text"
        value={comment.body}
        // An edit also accepts a suggestion.
        saveLabel={proposed ? 'Save and accept' : 'Save'}
        onSave={(body) => update(comment.id, 'edit', body)}
        onClose={() => setEditing(null)}
      />
    );
  return (
    <div ref={root}>
      <Markdown breaks className={styles.text!} text={comment.body} />
      <div className={styles.actions}>
        {proposed && (
          <Button size="sm" aria-disabled={act.busy} onClick={() => run('accept')}>
            Accept
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={() => setEditing(comment.id)}>
          Edit
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-disabled={act.busy}
          onClick={() => run(rejects ? 'reject' : 'delete')}
        >
          {rejects ? 'Reject' : 'Delete'}
        </Button>
      </div>
      <ErrorText error={act.error} />
    </div>
  );
}

/** A suggestion of the agent, or a comment that goes out with the next Submit, under its line. */
export function CommentBlock({ comment }: { comment: ReviewComment }) {
  const { agent } = useReviewState();
  const proposed = comment.state === 'proposed';
  const name = proposed
    ? 'Suggested comment'
    : comment.replyTo
      ? 'Draft reply'
      : 'Comment in your review';
  const place = comment.toLine !== null && !comment.replyTo ? lineLabel(comment) : null;
  return (
    <div
      className={proposed ? styles.proposal : styles.draft}
      data-outdated={comment.outdated}
      role="group"
      aria-label={place ? `${name}, ${place}` : name}
      data-part
      data-part-self
      tabIndex={-1}
    >
      <div className={styles.blockHeader}>
        <span>{proposed ? `Suggested by ${agent}` : name}</span>
        {place && <span className={styles.muted}>· {place}</span>}
        {comment.outdated && <Badge tone="attention">Outdated: the code changed</Badge>}
      </div>
      <CommentContent comment={comment} />
    </div>
  );
}

/**
 * A review thread that exists on GitHub. It is read-only: a reply is a draft that goes out with
 * the next Submit. A resolved thread without a draft reply shows as one line until it is opened.
 */
export function HostThreadBlock({ thread }: { thread: HostReviewThread }) {
  const { view } = useReviewState();
  const [replying, setReplying] = useState(false);
  const [reply, setReply] = useState('');
  const [dictating, setDictating] = useState(false);
  useUnsavedField(view.sessionId, replying && (dictating || reply.trim() !== ''));
  const replies = view.comments.filter(
    (comment) => comment.replyTo === thread.id && comment.state === 'draft',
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
            <CommentBlock key={reply.id} comment={reply} />
          ))}
          {replying ? (
            <Composer
              autoFocus
              placeholder={`Reply to ${last?.author.login ?? 'the thread'}`}
              value={reply}
              onChange={setReply}
              onDictating={setDictating}
              onCancel={() => {
                setReply('');
                setReplying(false);
              }}
              onSend={async (body) => {
                await request('reviews.addDraft', {
                  sessionId: view.sessionId,
                  replyTo: thread.id,
                  body,
                  origin: 'you',
                });
              }}
              onSent={() => setReplying(false)}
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
  const { view } = useReviewState();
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
