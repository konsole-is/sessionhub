import type { KeyboardEvent } from 'react';
import type { HostReviewThread, ReviewConcern } from '@sessionhub/protocol';
import { Badge } from '../../components/Badge.tsx';
import conversation from '../git/Conversation.module.css';
import git from '../git/Git.module.css';
import { step } from '../git/git.ts';
import { useRestartHint } from '../restart/hint.ts';
import type { ConcernFilter } from './concernFilter.ts';
import { COMMIT_GONE, CommitExcerpt } from './Excerpt.tsx';
import { Advice } from './Finding.tsx';
import { ThreadTalk, useDecisions } from './HostThread.tsx';
import { OpenThread, type OpenFile } from './Place.tsx';
import { ReviewRow } from './ReviewRow.tsx';
import { concernThreads, groupName, groups, linesOfThread, newInThread, noteOf } from './review.ts';
import { useReviewState } from './reviewState.ts';
import type { Rows } from './rows.ts';
import styles from './Concerns.module.css';

const filters = ['all', ...groups] as const;

const filename = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** The code of a thread that Changes cannot show at a line, as it was at the commit of the review. */
function LostCode({ thread }: { thread: HostReviewThread }) {
  const { view } = useReviewState();
  const line = thread.originalLine ?? thread.line;
  const there =
    thread.line !== null &&
    !thread.oldSide &&
    view.workspace.diff.some((file) => file.path === thread.path);
  if (there || line === null) return null;
  if (thread.oldSide)
    return <p className={styles.dim}>This comment is on lines that the pull request removed.</p>;
  const review = view.host?.sentReviews.find((each) => each.id === thread.reviewId);
  if (!review?.commitOid) return <p className={styles.dim}>{COMMIT_GONE}</p>;
  return (
    <CommitExcerpt
      view={view}
      commit={review.commitOid}
      path={thread.path}
      from={thread.originalStartLine ?? line}
      to={line}
    />
  );
}

/** A concern of the owner as a row that opens to its conversation. */
export function ConcernRow({
  concern,
  thread,
  rows,
  onAct,
  onOpenFile,
}: {
  concern: ReviewConcern;
  thread: HostReviewThread;
  rows: Rows;
  /** Called before the owner replies, settles or opens the concern. */
  onAct?: () => void;
  onOpenFile: OpenFile;
}) {
  const { view, agent, fresh } = useReviewState();
  const { buttons, error } = useDecisions(concern, thread, onAct);
  const { group } = concern;
  const lines = linesOfThread(thread);
  const place = `${filename(thread.path)}${lines && ` · ${lines}`}`;
  const note = noteOf(view, thread, concern.checking ? agent : undefined);
  const text = thread.comments[0]?.body ?? '';
  const isNew =
    newInThread(view, thread).length > 0 || thread.comments.some(({ id }) => fresh?.has(id));
  return (
    <ReviewRow
      label={`Your comment on ${thread.path}${lines && `, ${lines}`}`}
      icon="file"
      kind="Code thread"
      text={text}
      meta={`${place} · ${note}`}
      status={`${groupName(view, group)} · ${note}`}
      needsYou={group === 'needs_you'}
      action={
        group === 'needs_you' ? (
          <>
            <b>Needs you</b>Review
          </>
        ) : isNew ? (
          <Badge tone="attention">New</Badge>
        ) : group === 'settled' ? (
          'Settled'
        ) : (
          'Open'
        )
      }
      buttons={buttons}
      error={error}
      open={rows.isOpen(thread.id)}
      onOpen={(open) => rows.setOpen(thread.id, open)}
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
      <LostCode thread={thread} />
      <ThreadTalk thread={thread} {...(onAct ? { onAct } : {})} />
    </ReviewRow>
  );
}

/** Every concern of the owner, with whose turn it is. */
export function ConcernsPage({
  rows,
  filter,
  onOpenFile,
}: {
  rows: Rows;
  filter: ConcernFilter;
  onOpenFile: OpenFile;
}) {
  const { view } = useReviewState();
  const restartHint = useRestartHint();
  const all = concernThreads(view);
  const inOrder = groups.flatMap((group) =>
    all.filter(({ concern }) => filter.placeOf(concern) === group),
  );
  if (!view.concerns)
    return (
      <p className={styles.dim}>
        This version of the daemon does not list your concerns. {restartHint}
      </p>
    );
  if (all.length === 0)
    return (
      <div className={conversation.conversation}>
        <Advice view={view} />
        <p className={styles.dim}>
          {view.host?.sentReviews.length
            ? 'You raised no concern on a line of this pull request.'
            : 'You did not send a review yet.'}
        </p>
      </div>
    );
  const onFilterKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const next = step(event, index, filters.length, 'ArrowLeft', 'ArrowRight');
    if (next === null) return;
    event.preventDefault();
    filter.choose(filters[next]!);
    event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus();
  };
  return (
    <div className={conversation.conversation}>
      <Advice view={view} />
      <div className={conversation.bar}>
        <div className={git.filters} role="radiogroup" aria-label="Show concerns">
          {filters.map((id, index) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={filter.chosen === id}
              tabIndex={filter.chosen === id ? 0 : -1}
              onClick={() => filter.choose(id)}
              onKeyDown={(event) => onFilterKey(event, index)}
            >
              {id === 'all' ? 'All' : groupName(view, id)}{' '}
              <span
                className={conversation.count}
                data-filter={id === 'needs_you' ? 'waiting' : undefined}
              >
                {id === 'all'
                  ? all.length
                  : all.filter(({ concern }) => concern.group === id).length}
              </span>
            </button>
          ))}
        </div>
        <span>Needs you first</span>
      </div>
      {!all.some(({ concern }) => filter.shows(concern)) && (
        <p className={styles.dim}>No concern is in this group.</p>
      )}
      <ol className={conversation.list} aria-label="Your concerns">
        {inOrder.map(({ concern, thread }) => (
          // A row that the filter hides keeps the texts in its fields.
          <li key={concern.id} hidden={!filter.shows(concern)}>
            <ConcernRow
              concern={concern}
              thread={thread}
              rows={rows}
              onAct={() => filter.hold(concern)}
              onOpenFile={onOpenFile}
            />
          </li>
        ))}
      </ol>
    </div>
  );
}
