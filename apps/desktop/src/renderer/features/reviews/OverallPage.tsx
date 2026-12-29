import { useCallback, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { RpcError } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { keys } from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { when } from '../../components/format.ts';
import { Markdown } from '../overview/Markdown.tsx';
import { useRestartHint } from '../restart/hint.ts';
import { UpdatedNote } from './Discussion.tsx';
import { DraftThread } from './DraftThread.tsx';
import { EditField } from './ReviewComments.tsx';
import { isCurrent, overallOf, suggestedOverall } from './review.ts';
import { useReviewState } from './reviewState.ts';
import { useUnsavedField } from './unsaved.ts';
import styles from './WriteReview.module.css';

/** The diff that a text was started at, and the suggestion that it started from. */
interface Start {
  body: string;
  head: string;
  base: string;
  proposal: number | undefined;
}

/** The overall comment of the review in progress, in the place of a file. */
export function OverallPage() {
  const { view, agent } = useReviewState();
  const { sessionId, head, base } = view;
  const queryClient = useQueryClient();
  const restartHint = useRestartHint();
  const root = useRef<HTMLElement>(null);
  const page = useRef<HTMLElement>(null);
  const act = useAction();
  // What the field started from. A save must not drop a newer suggestion, or count as written at
  // a newer head.
  const [editing, setEditing] = useState<Start | null>(null);
  const [edited, setEdited] = useState(false);
  // A first text that the owner types stays also when a suggestion arrives.
  const [typed, setTyped] = useState<Start | null>(null);
  const [round, setRound] = useState(0);
  const onDirty = useCallback(
    (dirty: boolean) =>
      setTyped((now) => (dirty ? (now ?? { body: '', head, base, proposal: undefined }) : null)),
    [head, base],
  );
  const [changing, setChanging] = useState(false);
  useUnsavedField(sessionId, changing);
  // Submit sends the text of the view, so a change ends only when the view has it.
  const change = async (send: () => Promise<unknown>) => {
    setChanging(true);
    try {
      await send();
      await queryClient.refetchQueries(
        { queryKey: keys.review(sessionId) },
        { throwOnError: true },
      );
    } catch (failure) {
      if (failure instanceof RpcError && failure.code === 'outdated')
        void queryClient.invalidateQueries({ queryKey: keys.review(sessionId) });
      throw failure;
    } finally {
      setChanging(false);
    }
  };
  const save = (
    body: string,
    replaces: string,
    at: Pick<Start, 'head' | 'base' | 'proposal'>,
    stays = false,
  ) =>
    change(() =>
      request('reviews.setOverall', {
        sessionId,
        body,
        replaces,
        head: at.head,
        base: at.base,
        ...(at.proposal !== undefined ? { proposal: at.proposal } : {}),
        ...(stays ? { proposed: true } : {}),
      }),
    );
  const take = (proposal: number) =>
    change(() =>
      request('reviews.useProposedOverall', {
        sessionId,
        proposal,
        replaces: view.overall?.body ?? '',
      }),
    );
  const run = (send: () => Promise<unknown>) =>
    void act.run(send).then((ok) => ok && (root.current ?? page.current)?.focus());

  const overall = overallOf(view);
  const suggested = suggestedOverall(view);
  // The daemon keeps a suggestion that the owner discussed as the overall comment.
  const discussed = view.overall?.proposed ? view.overall : null;
  const kept = overall ?? discussed;
  const proposal = discussed ? undefined : suggested?.at;
  const shown = overall ?? suggested;
  if (editing && !shown && !edited) setEditing(null);
  const isSuggestion = editing?.proposal !== undefined || !!discussed;
  const isNew = !editing && (typed !== null || !shown);
  const waits = editing?.proposal !== undefined && !!view.proposedReview;
  const newer = view.overall === undefined || !(kept || typed) ? null : view.proposedReview;
  const canWrite = view.overall !== undefined;
  // An older daemon puts a suggestion into the review when the owner discusses it.
  const canDiscuss = !suggested || !!view.discards;
  const busy = act.busy || changing;
  const previous = kept?.previous;
  return (
    <section ref={page} className={styles.overall} aria-label="Overall comment" tabIndex={-1}>
      <h3>Overall comment</h3>
      <p className={styles.dim}>
        It stands at the top of your review, above the comments on the lines.
      </p>
      {canWrite && isNew ? (
        <EditField
          key={round}
          label="Overall comment"
          placeholder="What do you think of the whole pull request?"
          value=""
          saveLabel="Add to review"
          cancelable={typed !== null}
          onDirty={onDirty}
          onSave={(body, replaces) =>
            save(body, replaces, typed ?? { head, base, proposal: undefined })
          }
          onClose={() => {
            setTyped(null);
            setRound(round + 1);
          }}
        />
      ) : (
        (editing || shown) && (
          <DraftThread
            root={root}
            name={suggested ? 'Suggested overall comment' : 'Overall comment in your review'}
            icon="comment"
            state={suggested ? 'suggested' : 'in'}
            {...(canWrite && canDiscuss && shown ? { about: { kind: 'overall' } as const } : {})}
            updated={!!previous}
            error={act.error}
            text={shown?.body ?? ''}
            buttons={
              canWrite &&
              !editing &&
              shown && (
                <>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-disabled={busy}
                    onClick={() =>
                      !busy && run(() => save('', kept?.body ?? '', { head, base, proposal }))
                    }
                  >
                    {suggested ? 'Reject' : 'Remove'}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-disabled={busy}
                    onClick={() => !busy && setEditing({ body: shown.body, head, base, proposal })}
                  >
                    Edit
                  </Button>
                  {suggested && (
                    <Button
                      size="sm"
                      variant="primary"
                      aria-disabled={busy}
                      onClick={() =>
                        !busy &&
                        run(() =>
                          discussed
                            ? save(discussed.body, discussed.body, {
                                head: discussed.head,
                                base: discussed.base,
                                proposal: undefined,
                              })
                            : take(suggested.at),
                        )
                      }
                    >
                      Add to review
                    </Button>
                  )}
                </>
              )
            }
          >
            {editing ? (
              <EditField
                label="Overall comment"
                value={kept?.body ?? (waits ? editing.body : '')}
                saveLabel={isSuggestion ? 'Add to review' : 'Save'}
                onDirty={setEdited}
                onSave={(body, replaces) => save(body, replaces, editing)}
                onKeep={
                  isSuggestion && view.savesSuggestions
                    ? (body, replaces) => save(body, replaces, editing, true)
                    : undefined
                }
                onClose={() => setEditing(null)}
              />
            ) : (
              <>
                <Markdown breaks className={styles.prose!} text={shown!.body} />
                {previous && (
                  <UpdatedNote
                    previous={previous.body}
                    onRestore={() =>
                      save(
                        previous.body,
                        kept.body,
                        { head: kept.head, base: kept.base, proposal: undefined },
                        !!discussed,
                      )
                    }
                  />
                )}
                {!isCurrent(view, shown!) && (
                  <p className={styles.warn}>
                    The pull request changed since this text was written.
                  </p>
                )}
              </>
            )}
          </DraftThread>
        )
      )}
      {!canWrite && (
        <p className={styles.dim}>
          This version of the daemon cannot keep an overall comment. {restartHint}
        </p>
      )}
      {canWrite && !view.discussions && (
        <p className={styles.dim}>
          This version of the daemon cannot discuss a comment. {restartHint}
        </p>
      )}
      {canWrite && view.discussions && !canDiscuss && (
        <p className={styles.dim}>
          This version of the daemon cannot discuss a suggestion. {restartHint}
        </p>
      )}
      {newer && (
        <div className={styles.newer} role="group" aria-label={`Newer text by ${agent}`}>
          <p className={styles.dim}>
            {agent} wrote another overall comment, {when(newer.at)}
          </p>
          <Markdown breaks className={styles.prose!} text={newer.body} />
          <Button
            size="sm"
            aria-disabled={busy || !!editing || !!typed}
            title={editing || typed ? 'Save or cancel your text first' : undefined}
            onClick={() => !busy && !editing && !typed && run(() => take(newer.at))}
          >
            Use this text
          </Button>
          {!shown && <ErrorText error={act.error} />}
        </div>
      )}
    </section>
  );
}
