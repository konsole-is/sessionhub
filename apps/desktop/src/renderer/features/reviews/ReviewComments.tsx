import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { RpcError, type ReviewComment, type ReviewView } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { keys, useFile } from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { DraftSpeech } from '../speech/DraftSpeech.tsx';
import { HostThreadBlock } from './HostThread.tsx';
import { DraftThread } from './DraftThread.tsx';
import { UpdatedNote } from './Discussion.tsx';
import { editName } from './keptTexts.ts';
import { focusBlock, useReviewState } from './reviewState.ts';
import { useUnsavedField } from './unsaved.ts';
import { Markdown } from '../overview/Markdown.tsx';
import { splitLines } from '../changes/rows.ts';
import { rangeLabel } from '../changes/ThreadBlock.tsx';
import styles from './ReviewView.module.css';

/**
 * True for a comment that is not sent. An older daemon, which sends no overall comment, cannot
 * take a rejection back, so a rejected one does not show.
 */
const isShown = (view: ReviewView, { state }: ReviewComment) =>
  state === 'draft' || state === 'proposed' || (state === 'rejected' && view.overall !== undefined);

/** The comments of the review that show under their lines. A reply shows in its thread. */
export const lineComments = (view: ReviewView) =>
  view.comments.filter((comment) => comment.replyTo === null && isShown(view, comment));

/**
 * The field that edits the text of a comment, with the microphone. `value` is the text as the
 * review has it now. When it changes under a text that the owner typed, both show.
 */
export function EditField({
  label,
  value,
  saveLabel = 'Save',
  placeholder,
  cancelable = true,
  allowEmpty = false,
  keepAs,
  onDirty,
  onSave,
  onKeep,
  onClose,
}: {
  label: string;
  value: string;
  saveLabel?: string;
  placeholder?: string;
  cancelable?: boolean;
  allowEmpty?: boolean;
  /** The name in `KeptTexts` that keeps the text. Drop it in `onClose`. */
  keepAs?: string;
  /** Called when the field starts or stops to hold a text that is not saved. */
  onDirty?: (dirty: boolean) => void;
  /** `replaces` is the newest text that the owner saw. */
  onSave: (body: string, replaces: string) => Promise<unknown>;
  /** Saves the text of a suggestion, and leaves the decision on it open. */
  onKeep?: ((body: string, replaces: string) => Promise<unknown>) | undefined;
  /** Called after a save, and on Cancel. */
  onClose: () => void;
}) {
  const { view, texts } = useReviewState();
  const [kept] = useState(() => (keepAs === undefined ? undefined : texts?.read(keepAs)));
  const [start, setStart] = useState(kept?.start ?? value);
  const [body, setBody] = useState(kept?.body ?? value);
  const [dictating, setDictating] = useState(false);
  const save = useAction();
  const changed = value !== start && value !== body.trim();
  if (changed && body === start && !dictating && !save.busy) {
    setStart(value);
    setBody(value);
  }
  // A save that started before the field came back put this text into the review.
  if (value !== start && value === body.trim() && !save.busy) {
    setStart(value);
    setBody(value);
  }
  const field = useRef<HTMLTextAreaElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const keep = texts?.keep;
  useEffect(() => {
    if (keepAs !== undefined) keep?.(keepAs, body === start ? null : { start, body });
  }, [keepAs, keep, start, body]);
  const dirty = save.busy || dictating || body !== start;
  useUnsavedField(view.sessionId, dirty);
  useEffect(() => onDirty?.(dirty), [dirty, onDirty]);
  const blocked = save.busy || dictating || (!allowEmpty && body.trim() === '');
  const close = () => {
    focusBlock(root.current);
    onClose();
  };
  const send = (how: typeof onSave) => {
    if (blocked) return;
    void save
      .run(() => how(body.trim(), value))
      .then((ok) => {
        const now = keepAs === undefined ? undefined : texts?.read(keepAs);
        // The field came back during the save, and holds a text that did not go out.
        if (ok && (!now || now.body === body)) close();
      });
  };
  const saves = onKeep ? 'A save' : saveLabel;
  return (
    <div ref={root} className={styles.editField} data-composer>
      {changed && !save.busy && (
        <div role="status" className={styles.changedText}>
          <p>
            {value
              ? `The text changed while you edited it. ${saves} replaces this version:`
              : `The text was removed while you edited it. ${saves} writes it again.`}
          </p>
          <Markdown breaks text={value} />
        </div>
      )}
      <textarea
        ref={field}
        aria-label={label}
        autoFocus
        rows={3}
        placeholder={placeholder}
        value={body}
        readOnly={save.busy}
        onChange={(event) => setBody(event.target.value)}
      />
      <div className={styles.actions}>
        <Button size="sm" variant="primary" aria-disabled={blocked} onClick={() => send(onSave)}>
          {saveLabel}
        </Button>
        {onKeep && (
          <Button size="sm" aria-disabled={blocked} onClick={() => send(onKeep)}>
            Save
          </Button>
        )}
        {cancelable && (
          <Button
            size="sm"
            variant="ghost"
            aria-disabled={save.busy}
            onClick={() => !save.busy && close()}
          >
            Cancel
          </Button>
        )}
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
  return async (
    id: number,
    action: CommentAction,
    edit?: { body?: string; replaces: string; proposed?: true },
  ) => {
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

export const commentElementId = (id: number) => `review-comment-${id}`;

/**
 * A comment of the review in progress under its line. A comment that the owner took out stays as
 * one line, so that they can take it back until the next Submit.
 */
export function CommentBlock({ comment }: { comment: ReviewComment }) {
  const { view, editing, setEditing, texts } = useReviewState();
  const act = useAction();
  const update = useUpdateComment(view.sessionId);
  const root = useRef<HTMLElement>(null);
  const { id, state, body } = comment;
  const proposed = state === 'proposed';
  const leftOut = state === 'rejected';
  const isReply = comment.replyTo !== null;
  // An older daemon, which sends no overall comment, rejects only a suggestion.
  const rejects = proposed || (comment.origin === 'agent' && view.overall !== undefined);
  const run = (action: CommentAction) =>
    void act
      .run(() => update(id, action, { replaces: body }))
      .then((ok) => ok && root.current?.focus());
  const button = (label: string, action: CommentAction, variant: 'ghost' | 'primary' = 'ghost') => (
    <Button size="sm" variant={variant} aria-disabled={act.busy} onClick={() => run(action)}>
      {label}
    </Button>
  );
  // Stays open when the owner takes a change back, although no text is kept then.
  const [reopened, setReopened] = useState(false);
  if (!reopened && texts?.names.has(editName(id))) setReopened(true);
  const isEditing = (editing === id || reopened) && !leftOut;
  const place = comment.toLine !== null && !isReply ? lineLabel(comment) : null;
  const name = proposed
    ? 'Suggested comment'
    : leftOut
      ? 'Comment left out'
      : isReply
        ? 'Your reply in the review'
        : 'Comment in your review';
  return (
    <DraftThread
      root={root}
      id={commentElementId(id)}
      name={place ? `${name}, ${place}` : name}
      icon={isReply ? 'comment' : 'file'}
      state={leftOut ? 'out' : proposed ? 'suggested' : 'in'}
      place={place?.toLowerCase()}
      outdated={comment.outdated}
      {...(isReply ? {} : { about: { kind: 'comment', id } as const })}
      updated={!!comment.previous}
      error={act.error}
      text={body}
      buttons={
        leftOut
          ? button('Undo', 'undo')
          : !isEditing && (
              <>
                {button(proposed ? 'Reject' : 'Remove', rejects ? 'reject' : 'delete')}
                <Button size="sm" variant="ghost" onClick={() => setEditing(id)}>
                  Edit
                </Button>
                {proposed && button('Add to review', 'accept', 'primary')}
              </>
            )
      }
    >
      {isEditing ? (
        <EditField
          label="Comment text"
          value={body}
          saveLabel={proposed ? 'Add to review' : 'Save'}
          keepAs={editName(id)}
          onSave={(text, replaces) => update(id, 'edit', { body: text, replaces })}
          onKeep={
            proposed && view.savesSuggestions
              ? (text, replaces) => update(id, 'edit', { body: text, replaces, proposed: true })
              : undefined
          }
          onClose={() => {
            texts?.keep(editName(id), null);
            setReopened(false);
            if (editing === id) setEditing(null);
          }}
        />
      ) : (
        <>
          <Markdown breaks className={styles.text!} text={body} />
          {comment.previous && (
            <UpdatedNote
              previous={comment.previous}
              onRestore={() => update(id, 'restore', { replaces: body })}
            />
          )}
        </>
      )}
    </DraftThread>
  );
}

/**
 * The comments of the review that no line shows: their file left the diff, was deleted or became
 * binary, their line is past the end of the open file, or their thread on GitHub is gone. Also
 * the threads on GitHub on such a file, with their draft replies. Renders nothing
 * when there are none. Needs the FileSourceContext of the review, to count the lines of the
 * file at `openPath`.
 */
export function ChangedCodeComments({
  openPath,
  part,
  visible = true,
}: {
  openPath: string | null;
  /** The review with only the comments that show. The other ones stay mounted, with their texts. */
  part: ReviewView;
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
    if (!isShown(view, comment)) return false;
    if (comment.replyTo !== null) return !hostIds.has(comment.replyTo);
    if (!showsLines(comment.path) || comment.toLine === null) return true;
    if (diffs.get(comment.path)?.status === 'deleted') return true;
    return comment.path === openPath && lineCount !== null && comment.toLine > lineCount;
  });
  if (lost.length === 0 && lostThreads.length === 0) return null;
  const shows = (item: { id: number | string }) =>
    [...part.comments, ...part.hostThreads].some(({ id }) => id === item.id);
  return (
    <section
      className={styles.lost}
      aria-label="Comments on code that changed"
      hidden={![...lost, ...lostThreads].some(shows)}
    >
      <p className={styles.muted}>
        Comments on code that changed. Their file or line is gone, so no line shows them.
      </p>
      {lostThreads.map((thread) => (
        <div key={thread.id} hidden={!shows(thread)}>
          <p className={styles.muted}>
            <code>{thread.path}</code>,{' '}
            {diffs.has(thread.path) ? 'now a binary file' : 'no longer in the pull request'}
          </p>
          <HostThreadBlock thread={thread} />
        </div>
      ))}
      {lost.map((comment) => (
        <div key={comment.id} hidden={!shows(comment)}>
          <code className={styles.muted}>{comment.path}</code>
          <CommentBlock comment={comment} />
        </div>
      ))}
    </section>
  );
}
