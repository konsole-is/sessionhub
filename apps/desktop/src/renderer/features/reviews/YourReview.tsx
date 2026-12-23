import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { RpcError, type ReviewComment } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { keys } from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';
import { Badge } from '../../components/Badge.tsx';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { when } from '../../components/format.ts';
import { LoadingDots } from '../../components/LoadingDots.tsx';
import { Markdown } from '../overview/Markdown.tsx';
import { useRestartHint } from '../restart/hint.ts';
import { Discussion, DiscussButton, UpdatedNote } from './Discussion.tsx';
import { Excerpt } from './Excerpt.tsx';
import { CommentContent, EditField, lineLabel, useUpdateComment } from './ReviewComments.tsx';
import { focusBlock, useReviewState } from './reviewState.ts';
import { commentsInOrder, isCurrent, overallOf, sendable, toDecide } from './review.ts';
import { holdingSubmit, useUnsavedField } from './unsaved.ts';
import styles from './ReviewsView.module.css';

/** Opens a file in Changes, at a line when it has one. */
export type OpenFile = (path: string, line?: number) => void;

/** The overall comment as it goes out, and a newer proposal of the agent that waits beside it. */
function OverallComment() {
  const { view, agent } = useReviewState();
  // What the field started from. A save must not drop a newer proposal, or count as written at
  // a newer head.
  const [editing, setEditing] = useState<{
    body: string;
    head: string;
    base: string;
    proposal: number | undefined;
  } | null>(null);
  const queryClient = useQueryClient();
  const [discussing, setDiscussing] = useState(false);
  const use = useAction();
  const [changing, setChanging] = useState(false);
  useUnsavedField(view.sessionId, changing);
  // Submit sends the text of the view, so a change ends only when the view has it.
  const change = async (send: () => Promise<unknown>) => {
    setChanging(true);
    try {
      await send();
      await queryClient.refetchQueries(
        { queryKey: keys.review(view.sessionId) },
        { throwOnError: true },
      );
    } catch (failure) {
      if (failure instanceof RpcError && failure.code === 'outdated')
        void queryClient.invalidateQueries({ queryKey: keys.review(view.sessionId) });
      throw failure;
    } finally {
      setChanging(false);
    }
  };
  const restartHint = useRestartHint();
  const root = useRef<HTMLElement>(null);
  const overall = overallOf(view);
  const newer = view.overall ? (view.proposedReview ?? null) : null;
  const waits = editing?.proposal !== undefined && !!view.proposedReview;
  return (
    <section ref={root} aria-label="Overall comment" tabIndex={-1}>
      <div className={styles.sectionHead}>
        <h3>Overall comment</h3>
        {overall?.by === 'agent' && (
          <span className={styles.dim}>
            Written by {agent}, {when(overall.at)}
          </span>
        )}
      </div>
      {editing ? (
        <EditField
          label="Overall comment"
          value={view.overall?.body ?? (waits ? editing.body : '')}
          allowEmpty
          onSave={(body, replaces) =>
            change(() =>
              request('reviews.setOverall', {
                sessionId: view.sessionId,
                body,
                replaces,
                head: editing.head,
                base: editing.base,
                ...(editing.proposal !== undefined ? { proposal: editing.proposal } : {}),
              }),
            )
          }
          onClose={() => setEditing(null)}
        />
      ) : (
        <>
          {overall ? (
            <Markdown breaks className={styles.prose!} text={overall.body} />
          ) : (
            <p className={styles.dim}>No overall comment yet.</p>
          )}
          {overall?.previous && (
            <UpdatedNote
              previous={overall.previous.body}
              onRestore={() =>
                change(() =>
                  request('reviews.setOverall', {
                    sessionId: view.sessionId,
                    body: overall.previous!.body,
                    replaces: overall.body,
                    head: overall.head,
                    base: overall.base,
                  }),
                )
              }
            />
          )}
          {overall && !isCurrent(view, overall) && (
            <p className={styles.warn}>The pull request changed since this text was written.</p>
          )}
          {view.overall === undefined ? (
            <p className={styles.dim}>
              This version of the daemon cannot keep an overall comment. {restartHint}
            </p>
          ) : (
            <div className={styles.actions}>
              <Button
                size="sm"
                aria-disabled={use.busy}
                onClick={() =>
                  !use.busy &&
                  setEditing({
                    body: overall?.body ?? '',
                    head: view.head,
                    base: view.base,
                    proposal: view.overall ? undefined : view.proposedReview?.at,
                  })
                }
              >
                {overall ? 'Edit' : 'Write one'}
              </Button>
              {overall && (
                <DiscussButton
                  about={{ kind: 'overall' }}
                  open={discussing}
                  onOpen={setDiscussing}
                />
              )}
            </div>
          )}
          {view.overall !== undefined && !view.discussions && (
            <p className={styles.dim}>
              This version of the daemon cannot discuss a comment. {restartHint}
            </p>
          )}
        </>
      )}
      {overall && (
        <Discussion
          about={{ kind: 'overall' }}
          open={discussing}
          updated={!!overall.previous}
          onClose={() => setDiscussing(false)}
        />
      )}
      {newer && (
        <div className={styles.newer} role="group" aria-label={`Newer text by ${agent}`}>
          <p className={styles.dim}>
            {agent} wrote another overall comment, {when(newer.at)}
          </p>
          <Markdown breaks className={styles.prose!} text={newer.body} />
          <div className={styles.actions}>
            <Button
              size="sm"
              aria-disabled={use.busy || editing !== null}
              title={editing ? 'Save or cancel your text first' : undefined}
              onClick={() =>
                !editing &&
                void use
                  .run(() =>
                    change(() =>
                      request('reviews.useProposedOverall', {
                        sessionId: view.sessionId,
                        proposal: newer.at,
                        replaces: view.overall?.body ?? '',
                      }),
                    ),
                  )
                  .then((ok) => ok && root.current?.focus())
              }
            >
              Use this text
            </Button>
          </div>
          <ErrorText error={use.error} />
        </div>
      )}
    </section>
  );
}

type Lines = Pick<ReviewComment, 'path' | 'fromLine' | 'toLine'>;

/** The file and the lines of a comment. */
function Place({ at }: { at: Lines }) {
  const slash = at.path.lastIndexOf('/') + 1;
  return (
    <>
      <code className={styles.path} title={at.path}>
        <span>{at.path.slice(0, slash)}</span>
        {at.path.slice(slash)}
      </code>
      {at.toLine !== null && <span className={styles.dim}>{lineLabel(at)}</span>}
    </>
  );
}

/** One comment under the code that it is about. A rejected one is a line, which keeps its place. */
function CommentCard({ comment, onOpenFile }: { comment: ReviewComment; onOpenFile: OpenFile }) {
  const { view, agent } = useReviewState();
  const act = useAction();
  const update = useUpdateComment(view.sessionId);
  const root = useRef<HTMLElement>(null);
  const thread = view.hostThreads.find((each) => each.id === comment.replyTo);
  const rejected = comment.state === 'rejected';
  const proposed = comment.state === 'proposed';
  // A push moves the lines of a thread on GitHub, but not the lines of a draft reply to it.
  const at: Lines = thread
    ? { path: thread.path, fromLine: thread.startLine, toLine: thread.line }
    : comment;
  const place = at.toLine === null ? '' : `, ${lineLabel(at).toLowerCase()}`;
  const inDiff = view.workspace.diff.some((file) => file.path === at.path);
  const undo = () =>
    void act.run(() => update(comment.id, 'undo')).then((ok) => ok && root.current?.focus());
  return (
    <article
      ref={root}
      className={styles.card}
      data-state={comment.state}
      aria-label={`${rejected ? 'Rejected comment' : 'Comment'} on ${at.path}${place}`}
      data-part
      data-part-self
      tabIndex={-1}
    >
      <header className={styles.cardHead}>
        <Place at={at} />
        {rejected ? (
          <>
            <Badge>Rejected</Badge>
            {/* An older daemon, which sends no overall comment, cannot take a rejection back. */}
            {view.overall !== undefined && (
              <Button size="sm" variant="ghost" aria-disabled={act.busy} onClick={undo}>
                Undo
              </Button>
            )}
          </>
        ) : (
          inDiff && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                // The line of an outdated comment names other code now.
                comment.outdated || at.toLine === null
                  ? onOpenFile(at.path)
                  : onOpenFile(at.path, at.toLine)
              }
            >
              Open in Changes
            </Button>
          )
        )}
      </header>
      <ErrorText error={act.error} />
      {!rejected && (
        <>
          {!comment.outdated && at.toLine !== null && (
            <Excerpt
              view={view}
              path={at.path}
              from={at.fromLine ?? at.toLine}
              to={at.toLine}
              kind={proposed ? 'suggestion' : 'review'}
            />
          )}
          <div className={styles.comment} data-comment-kind={proposed ? 'suggestion' : 'review'}>
            <div className={styles.who}>
              <span>
                {comment.origin === 'agent'
                  ? `Suggested by ${agent}`
                  : comment.replyTo !== null
                    ? `Your reply to ${thread?.comments[0]?.author.login ?? 'a thread on GitHub'}`
                    : 'Your comment'}
              </span>
              {comment.outdated ? (
                <Badge tone="attention">Outdated: the code changed</Badge>
              ) : (
                !proposed && <Badge tone="done">Will be sent</Badge>
              )}
            </div>
            <CommentContent comment={comment} />
          </div>
        </>
      )}
    </article>
  );
}

/** Asks the agent for suggestions, and says what that does or what came of it. */
function AskForSuggestions({ first }: { first: boolean }) {
  const { view, agent } = useReviewState();
  const ask = useAction();
  const root = useRef<HTMLElement>(null);
  const asked = view.suggestions;
  const { state } = view.pullRequest;
  if (asked?.state === 'asked')
    return (
      <section
        ref={root}
        className={styles.ask}
        aria-label="Suggestions"
        data-part
        data-part-self
        tabIndex={-1}
      >
        <div role="status">
          <h3>
            {agent} is reviewing this pull request
            <LoadingDots />
          </h3>
          <p>The suggestions appear on this page. You can read the changes in the meantime.</p>
        </div>
      </section>
    );
  return (
    <section
      ref={root}
      className={styles.ask}
      aria-label="Suggestions"
      data-part
      data-part-self
      tabIndex={-1}
    >
      <div>
        <h3>{first ? `Let ${agent} review this pull request` : 'Look for more'}</h3>
        <p>
          {first
            ? `${agent} reads every changed file and suggests comments here. You accept, change or reject each one. Nothing goes to GitHub until you submit.`
            : asked?.found === 0
              ? `${agent} read the pull request and found nothing new.`
              : `${agent} reads the pull request again and adds only what is not here yet. Your comments stay as they are.`}
        </p>
        <ErrorText error={ask.error} />
      </div>
      <Button
        variant={first ? 'primary' : 'default'}
        disabled={state === 'merged' || state === 'closed'}
        aria-disabled={ask.busy}
        onClick={() =>
          void ask
            .run(async () => {
              if (!(await request('reviews.propose', { sessionId: view.sessionId })))
                throw new Error(`${agent} is not running. Reopen the session, then ask again.`);
            })
            .then((ok) => ok && root.current?.focus())
        }
      >
        {first ? 'Suggest comments' : 'Suggest more comments'}
      </Button>
    </section>
  );
}

/** Accepts each suggestion that waits. It stops at the first one that fails. */
function AcceptAll({ comments }: { comments: ReviewComment[] }) {
  const { view } = useReviewState();
  const act = useAction();
  const update = useUpdateComment(view.sessionId);
  return (
    <>
      {comments.length > 1 && (
        <Button
          size="sm"
          className={styles.end}
          aria-disabled={act.busy}
          onClick={(event) => {
            const button = event.currentTarget;
            focusBlock(button);
            void act.run(() =>
              holdingSubmit(view.sessionId, async () => {
                for (const { id, body } of comments) await update(id, 'accept', { replaces: body });
              }),
            );
          }}
        >
          Accept all {comments.length}
        </Button>
      )}
      <ErrorText error={act.error} />
    </>
  );
}

/** The review in progress: the overall comment, then every comment under its code. */
export function YourReview({ onOpenFile }: { onOpenFile: OpenFile }) {
  const { view } = useReviewState();
  const comments = commentsInOrder(view);
  const waiting = toDecide(view);
  const reading = view.suggestions?.state === 'asked';
  const answered = view.proposedReview || comments.some((comment) => comment.origin === 'agent');
  const first = !view.proposedOnce || (reading && !answered);
  return (
    <div className={styles.page}>
      {first && <AskForSuggestions first />}
      <OverallComment />
      <section aria-label="Line comments" className={styles.list} tabIndex={-1}>
        <div className={styles.sectionHead}>
          <h3>Line comments</h3>
          {comments.length > 0 && (
            <span className={styles.dim}>
              {waiting.length} to decide · {sendable(view).length} will be sent
            </span>
          )}
          <AcceptAll comments={waiting} />
        </div>
        {comments.length === 0 && (
          <p className={styles.dim}>
            No comments yet. To write one yourself, select lines in Changes.
          </p>
        )}
        {comments.map((comment) => (
          <CommentCard key={comment.id} comment={comment} onOpenFile={onOpenFile} />
        ))}
      </section>
      {!first && <AskForSuggestions first={false} />}
    </div>
  );
}
