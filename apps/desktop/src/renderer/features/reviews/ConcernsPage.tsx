import type { KeyboardEvent } from 'react';
import type { HostReviewThread, ReviewConcern } from '@sessionhub/protocol';
import { Badge } from '../../components/Badge.tsx';
import { plural } from '../../components/format.ts';
import conversation from '../git/Conversation.module.css';
import git from '../git/Git.module.css';
import { step } from '../git/git.ts';
import { useRestartHint } from '../restart/hint.ts';
import { ApprovalRows } from './Approval.tsx';
import { AuthorUpdate } from './AuthorUpdate.tsx';
import type { ConcernFilter } from './concernFilter.ts';
import { COMMIT_GONE, CommitExcerpt } from './Excerpt.tsx';
import { Advice } from './Finding.tsx';
import { ThreadTalk, useDecisions } from './HostThread.tsx';
import { OpenThread, type OpenFile } from './Place.tsx';
import { PointCard } from './PointCard.tsx';
import { ReviewRow } from './ReviewRow.tsx';
import {
  concernItems,
  groupName,
  groups,
  linesOfThread,
  newInThread,
  noteOf,
  waitOf,
  type ConcernItem,
} from './review.ts';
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
  onPost,
  onOpenFile,
}: {
  concern: ReviewConcern;
  thread: HostReviewThread;
  rows: Rows;
  /** Called before the reply of the owner goes out. */
  onPost?: () => void;
  onOpenFile: OpenFile;
}) {
  const { view, agent, fresh } = useReviewState();
  const { buttons, error } = useDecisions(concern, thread);
  const { group } = concern;
  const lines = linesOfThread(thread);
  const place = `${filename(thread.path)}${lines && ` · ${lines}`}`;
  const note = noteOf(view, thread, waitOf(view, concern, agent));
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
      <ThreadTalk thread={thread} {...(onPost ? { onPost } : {})} />
    </ReviewRow>
  );
}

/** A concern as a row: a thread, or a point of a comment on the whole pull request. */
export function ConcernItemRow({
  item,
  ...rest
}: {
  item: ConcernItem;
  rows: Rows;
  onPost?: () => void;
  onOpenFile: OpenFile;
}) {
  if (item.thread) return <ConcernRow concern={item.concern} thread={item.thread} {...rest} />;
  const { onOpenFile: _, ...props } = rest;
  return <PointCard concern={item.concern} point={item.point} {...props} />;
}

/** What the approval waits on, and every concern of the owner, with whose turn it is. */
export function ConcernsPage({
  rows,
  filter,
  onOpenFile,
  onWrite,
}: {
  rows: Rows;
  filter: ConcernFilter;
  onOpenFile: OpenFile;
  /** Opens the review in progress. */
  onWrite: () => void;
}) {
  const { view } = useReviewState();
  return (
    <>
      <Advice view={view} onWrite={onWrite} />
      <ApprovalRows />
      <AuthorUpdate />
      <ConcernList rows={rows} filter={filter} onOpenFile={onOpenFile} />
    </>
  );
}

function ConcernList({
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
  const all = concernItems(view);
  const held = all.filter(({ concern }) => concern.held).length;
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
      <p className={styles.dim}>
        {view.host?.sentReviews.length
          ? 'You raised no concern on this pull request.'
          : 'You did not send a review yet.'}
      </p>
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
      {held > 0 && (
        <p className={styles.held}>
          {plural(held, 'decision')} for you {held === 1 ? 'waits' : 'wait'} until{' '}
          {view.pullRequest.author} is done.
        </p>
      )}
      {!all.some(({ concern }) => filter.shows(concern)) && (
        <p className={styles.dim}>No concern is in this group.</p>
      )}
      <ol className={conversation.list} aria-label="Your concerns">
        {inOrder.map((item) => (
          // A row that the filter hides keeps the texts in its fields.
          <li key={item.concern.id} hidden={!filter.shows(item.concern)}>
            <ConcernItemRow
              item={item}
              rows={rows}
              onPost={() => filter.hold(item.concern)}
              onOpenFile={onOpenFile}
            />
          </li>
        ))}
      </ol>
    </div>
  );
}
