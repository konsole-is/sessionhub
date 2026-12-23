import { useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  RpcError,
  type HostReviewThread,
  type ReviewComment,
  type ReviewView,
} from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { keys, useFile } from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';
import { Badge } from '../../components/Badge.tsx';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { plural } from '../../components/format.ts';
import { Icon } from '../../components/Icon.tsx';
import { DraftSpeech } from '../speech/DraftSpeech.tsx';
import { Answer } from './Answer.tsx';
import { Discussion, DiscussButton, UpdatedNote } from './Discussion.tsx';
import { NewMark } from './NewMark.tsx';
import { OpenThread, type OpenFile } from './Place.tsx';
import { focusBlock, useReviewState } from './reviewState.ts';
import { useUnsavedField } from './unsaved.ts';
import { Markdown } from '../overview/Markdown.tsx';
import { splitLines } from '../changes/rows.ts';
import { rangeLabel } from '../changes/ThreadBlock.tsx';
import styles from './ReviewView.module.css';

/** The comments of the review that show under their lines: no rejected, sent or reply ones. */
export const lineComments = (view: ReviewView) =>
  view.comments.filter(
    (comment) =>
      comment.replyTo === null && (comment.state === 'draft' || comment.state === 'proposed'),
  );

/**
 * The field that edits the text of a comment, with the microphone. `value` is the text as the
 * review has it now. When it changes under a text that the owner typed, both show.
 */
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
  /** `replaces` is the newest text that the owner saw. */
  onSave: (body: string, replaces: string) => Promise<unknown>;
  /** Called after a save, and on Cancel. */
  onClose: () => void;
}) {
  const [start, setStart] = useState(value);
  const [body, setBody] = useState(value);
  const [dictating, setDictating] = useState(false);
  const save = useAction();
  const changed = value !== start && value !== body.trim();
  if (changed && body === start && !dictating && !save.busy) {
    setStart(value);
    setBody(value);
  }
  const field = useRef<HTMLTextAreaElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const { view } = useReviewState();
  useUnsavedField(view.sessionId, save.busy || dictating || body !== start);
  const blocked = save.busy || dictating || (!allowEmpty && body.trim() === '');
  const close = () => {
    focusBlock(root.current);
    onClose();
  };
  return (
    <div ref={root} className={styles.editField} data-composer>
      {changed && !save.busy && (
        <div role="status" className={styles.changedText}>
          <p>
            {value
              ? `The text changed while you edited it. ${saveLabel} replaces this version:`
              : `The text was removed while you edited it. ${saveLabel} writes it again.`}
          </p>
          <Markdown breaks text={value} />
        </div>
      )}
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
            void save.run(() => onSave(body.trim(), value)).then((ok) => ok && close());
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

type CommentAction = 'accept' | 'reject' | 'undo' | 'restore' | 'delete' | 'edit';

/** Acts on a comment of the review, and shows the result before the next read of the review. */
export function useUpdateComment(sessionId: string) {
  const queryClient = useQueryClient();
  return async (id: number, action: CommentAction, edit?: { body?: string; replaces: string }) => {
    const queryKey = keys.review(sessionId);
    const updated = await request('reviews.updateComment', {
      sessionId,
      id,
      action,
      ...edit,
    }).catch((failure: unknown) => {
      if (failure instanceof RpcError && failure.code === 'outdated')
        void queryClient.invalidateQueries({ queryKey });
      throw failure;
    });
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
  const [discussing, setDiscussing] = useState(false);
  const about = { kind: 'comment', id: comment.id } as const;
  const proposed = comment.state === 'proposed';
  // An older daemon, which sends no overall comment, rejects only a suggestion.
  const rejects = proposed || (comment.origin === 'agent' && view.overall !== undefined);
  const run = (action: CommentAction) => {
    void act
      .run(() => update(comment.id, action, { replaces: comment.body }))
      .then((ok) => ok && focusBlock(root.current));
  };
  return (
    <div ref={root}>
      {editing === comment.id ? (
        <EditField
          label="Comment text"
          value={comment.body}
          // An edit also accepts a suggestion.
          saveLabel={proposed ? 'Save and accept' : 'Save'}
          onSave={(body, replaces) => update(comment.id, 'edit', { body, replaces })}
          onClose={() => setEditing(null)}
        />
      ) : (
        <>
          <Markdown breaks className={styles.text!} text={comment.body} />
          {comment.previous && (
            <UpdatedNote
              previous={comment.previous}
              onRestore={() => update(comment.id, 'restore', { replaces: comment.body })}
            />
          )}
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
            {comment.replyTo === null && (
              <DiscussButton about={about} open={discussing} onOpen={setDiscussing} />
            )}
          </div>
          <ErrorText error={act.error} />
        </>
      )}
      <Discussion
        about={about}
        open={discussing}
        updated={!!comment.previous}
        onClose={() => setDiscussing(false)}
      />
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
 * A review thread that exists on GitHub, with the draft replies that go out with the next Submit.
 * A resolved thread without a draft reply shows as one line until it is opened. With
 * `onOpenFile`, the thread is away from its code: it names its lines, and starts as one
 * line also when it is open on GitHub. A thread with a new comment starts open.
 */
export function HostThreadBlock({
  thread,
  onOpenFile,
}: {
  thread: HostReviewThread;
  onOpenFile?: OpenFile;
}) {
  const { view, fresh } = useReviewState();
  const replies = view.comments.filter(
    (comment) => comment.replyTo === thread.id && comment.state === 'draft',
  );
  const first = thread.comments[0];
  const away = onOpenFile !== undefined;
  const line = thread.line ?? thread.originalLine ?? null;
  const start = thread.line === null ? thread.originalStartLine : thread.startLine;
  const range = line === null ? '' : `, ${lineLabel({ fromLine: start ?? null, toLine: line })}`;
  const place = `on ${thread.path}${range.toLowerCase()}`;
  const hasNew = thread.comments.some(({ id }) => fresh?.has(id));
  // Until the owner chooses, a thread with a new comment is open.
  const [chosen, setChosen] = useState<boolean | null>(null);
  const opened = chosen ?? hasNew;
  const folds = (thread.resolved || away) && replies.length === 0;
  const folded = folds && !opened;
  // Folded after it was open, the thread keeps the texts in its fields.
  const [shown, setShown] = useState(!folded);
  if (!folded && !shown) setShown(true);
  return (
    <div
      className={styles.hostThread}
      data-host-thread
      data-resolved={thread.resolved}
      role="group"
      aria-label={away ? `Thread ${place}` : 'Thread on GitHub'}
      data-part
      data-part-self
      tabIndex={-1}
    >
      {folds ? (
        <button
          type="button"
          className={styles.threadToggle}
          aria-expanded={!folded}
          onClick={() => setChosen(!opened)}
        >
          {thread.resolved && <Badge tone="done">resolved</Badge>}
          {thread.outdated && <Badge>outdated</Badge>}
          {folded && hasNew && <Badge tone="attention">New</Badge>}
          <span className={styles.author}>{first?.author.login}</span>
          {away && <span className={styles.place}>{place}</span>}
          <span className={styles.excerpt}>{folded && first?.body}</span>
          <span>{plural(thread.comments.length, 'comment')}</span>
          <Icon name={folded ? 'chevron' : 'up'} size={14} />
        </button>
      ) : (
        <div className={styles.blockHeader}>
          <span>{away ? place : 'On GitHub'}</span>
          {thread.outdated && <Badge>outdated</Badge>}
          {thread.resolved && <Badge tone="done">resolved</Badge>}
        </div>
      )}
      {shown && (
        <div hidden={folded}>
          {thread.comments.map((comment) => (
            <div key={comment.id} className={styles.hostComment}>
              <span className={styles.author}>{comment.author.login}</span>{' '}
              <NewMark id={comment.id} />
              {comment.pending && <Badge>Not submitted</Badge>}
              <Markdown breaks className={styles.text!} text={comment.body} />
            </div>
          ))}
          {replies.map((reply) => (
            <CommentBlock key={reply.id} comment={reply} />
          ))}
          {onOpenFile && <OpenThread thread={thread} onOpenFile={onOpenFile} />}
          <Answer
            about={{ kind: 'hostThread', id: thread.id }}
            target={{ kind: 'thread', threadId: thread.id }}
            // A thread that someone resolves while the owner writes stays open.
            onOpen={() => setChosen(true)}
          />
        </div>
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
