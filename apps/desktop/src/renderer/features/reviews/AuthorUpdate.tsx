import { useState, type ReactNode } from 'react';
import type { ReviewUpdate } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { when } from '../../components/format.ts';
import { LoadingDots } from '../../components/LoadingDots.tsx';
import changes from '../changes/Changes.module.css';
import { Markdown } from '../overview/Markdown.tsx';
import { EditField } from './ReviewComments.tsx';
import { focusBlock, useReviewState } from './reviewState.ts';
import styles from './Concerns.module.css';

type Draft = NonNullable<ReviewUpdate['draft']>;

/** Asks the agent for a draft. Rejects when the agent does not run. */
function useAskUpdate() {
  const { view, agent } = useReviewState();
  const action = useAction();
  const ask = ({ currentTarget }: { currentTarget: Element }) => {
    if (action.busy) return;
    focusBlock(currentTarget);
    void action.run(async () => {
      if (!(await request('reviews.askUpdate', { sessionId: view.sessionId })))
        throw new Error(`${agent} is not running. Reopen the session, then ask again.`);
    });
  };
  return { ask, busy: action.busy, error: action.error };
}

/**
 * The draft of an update. It goes out only when the owner posts it. While the agent writes another
 * one, it is hidden and keeps what the owner typed and chose.
 */
function UpdateDraft({ draft, canAsk, last }: { draft: Draft; canAsk: boolean; last: ReactNode }) {
  const { view } = useReviewState();
  const { author } = view.pullRequest;
  const { sessionId } = view;
  const action = useAction();
  const again = useAskUpdate();
  const [isOpen, setIsOpen] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  // Another draft can replace the one in the field, and have no text.
  const editing = isOpen && (!!draft.body || isDirty);
  const hasText = !!draft.body || editing;
  const [decisions, setDecisions] = useState(true);
  const line = draft.decisions?.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replaceAll('`', '');
  const canPost = !!(draft.body || line);
  const post = (body: string) =>
    request('reviews.postUpdate', {
      sessionId,
      draft: draft.at,
      body,
      decisions: !!line && (decisions || !hasText),
    });
  const run = (block: Element, send: () => Promise<unknown>) => {
    if (action.busy) return;
    focusBlock(block);
    void action.run(send);
  };
  const discard = () => request('reviews.discardUpdate', { sessionId });
  const title = `Update for ${author}, not sent`;
  return (
    <section
      className={`${styles.block} ${styles.update}`}
      aria-label={title}
      hidden={draft.state !== 'ready'}
      data-part
    >
      <h4>{title}</h4>
      {last}
      {draft.outdated && (
        <p role="status" className={styles.dim}>
          Something changed on the pull request since you asked for it, so it can be out of date.{' '}
          {canAsk && !editing && (
            <Button size="sm" variant="ghost" aria-disabled={again.busy} onClick={again.ask}>
              Write a new one
            </Button>
          )}
        </p>
      )}
      {!hasText ? (
        <p>Nothing waits for {author}.</p>
      ) : editing ? (
        <EditField
          label={`Update for ${author}`}
          value={draft.body}
          saveLabel="Post on GitHub"
          allowEmpty={!!line && decisions}
          onDirty={setIsDirty}
          onSave={post}
          onClose={() => setIsOpen(false)}
        />
      ) : (
        <Markdown breaks text={draft.body} />
      )}
      {!hasText && line && <p>{line}</p>}
      {hasText && line && (
        <label className={styles.updateLine}>
          <input
            type="checkbox"
            className={changes.checkbox}
            checked={decisions}
            onChange={({ target }) => setDecisions(target.checked)}
          />
          <span>{line}</span>
        </label>
      )}
      {!editing && (
        <div className={styles.updateActions}>
          {canPost && (
            <Button
              size="sm"
              variant="primary"
              aria-disabled={action.busy}
              onClick={({ currentTarget }) => run(currentTarget, () => post(draft.body))}
            >
              Post on GitHub
            </Button>
          )}
          {draft.body && (
            <Button
              size="sm"
              variant="ghost"
              aria-disabled={action.busy}
              onClick={() => !action.busy && setIsOpen(true)}
            >
              Edit first
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            aria-disabled={action.busy}
            onClick={({ currentTarget }) => run(currentTarget, discard)}
          >
            {canPost ? 'Discard' : 'Close'}
          </Button>
        </div>
      )}
      <ErrorText error={action.error ?? again.error} />
    </section>
  );
}

/** Tells the author what is open: the button for a draft, the draft, and when the last one went out. */
export function AuthorUpdate() {
  const { view, agent } = useReviewState();
  const { ask, busy, error } = useAskUpdate();
  const { update, concerns, host, pullRequest } = view;
  if (!update) return null;
  const { draft, suggested, sent } = update;
  const ended = pullRequest.state === 'merged' || pullRequest.state === 'closed';
  const canAsk = !ended && !!concerns?.some(({ group }) => group !== 'settled');
  const times = host?.comments.flatMap(({ id, createdAt }) => (sent.includes(id) ? createdAt : []));
  const last = !!times?.length && (
    <p className={styles.dim}>Last update: {when(Math.max(...times))}</p>
  );
  if (!draft && !canAsk && !last) return null;
  const row = draft?.state !== 'ready' && (
    <div className={styles.updateRow}>
      {draft ? (
        <p className={styles.dim} role="status">
          {agent} writes an update for {pullRequest.author}
          <LoadingDots />
        </p>
      ) : (
        canAsk && (
          <Button
            size="sm"
            {...(suggested ? { variant: 'primary' as const } : {})}
            aria-disabled={busy}
            onClick={ask}
          >
            Write an update
          </Button>
        )
      )}
      {canAsk && suggested && !draft && (
        <p className={styles.dim}>
          {pullRequest.author} handled some of your concerns, and others have no answer.
        </p>
      )}
      {last}
      <ErrorText error={error} />
    </div>
  );
  return (
    <>
      {draft && <UpdateDraft draft={draft} canAsk={canAsk} last={last} />}
      {row}
    </>
  );
}
