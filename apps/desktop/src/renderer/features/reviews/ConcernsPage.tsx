import { useState } from 'react';
import type { ConcernGroup, HostReviewThread, ReviewConcern } from '@sessionhub/protocol';
import { Badge } from '../../components/Badge.tsx';
import conversation from '../git/Conversation.module.css';
import git from '../git/Git.module.css';
import { useRestartHint } from '../restart/hint.ts';
import { ApprovalRows } from './Approval.tsx';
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
  type ConcernItem,
} from './review.ts';
import { useReviewState } from './reviewState.ts';
import type { Rows } from './rows.ts';
import styles from './Concerns.module.css';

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

/** A concern as a row: a thread, or a point of a comment on the whole pull request. */
export function ConcernItemRow({
  item,
  ...rest
}: {
  item: ConcernItem;
  rows: Rows;
  onAct?: () => void;
  onOpenFile: OpenFile;
}) {
  if (item.thread) return <ConcernRow concern={item.concern} thread={item.thread} {...rest} />;
  const { onOpenFile: _, ...props } = rest;
  return <PointCard concern={item.concern} point={item.point} {...props} />;
}

/** What the approval waits on, and every concern of the owner, with whose turn it is. */
export function ConcernsPage({
  rows,
  onOpenFile,
  onWrite,
}: {
  rows: Rows;
  onOpenFile: OpenFile;
  /** Opens the review in progress. */
  onWrite: () => void;
}) {
  const { view } = useReviewState();
  return (
    <>
      <Advice view={view} onWrite={onWrite} />
      <ApprovalRows />
      <ConcernList rows={rows} onOpenFile={onOpenFile} />
    </>
  );
}

function ConcernList({ rows, onOpenFile }: { rows: Rows; onOpenFile: OpenFile }) {
  const { view } = useReviewState();
  const restartHint = useRestartHint();
  const [chosen, setChosen] = useState<ConcernGroup | 'all'>('all');
  // A concern keeps its place after the owner acted on it, until they choose a filter.
  const [acted, setActed] = useState<ReadonlyMap<string, ConcernGroup>>(new Map());
  const all = concernItems(view);
  const placeOf = ({ concern }: (typeof all)[number]) =>
    concern.group === 'needs_you' ? concern.group : (acted.get(concern.id) ?? concern.group);
  const shown = groups
    .filter((group) => chosen === 'all' || chosen === group)
    .flatMap((group) => all.filter((each) => placeOf(each) === group));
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
  return (
    <div className={conversation.conversation}>
      <div className={conversation.bar}>
        <div className={git.filters} role="radiogroup" aria-label="Show concerns">
          {(['all', ...groups] as const).map((id) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={chosen === id}
              onClick={() => {
                setChosen(id);
                setActed(new Map());
              }}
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
      {shown.length === 0 && <p className={styles.dim}>No concern is in this group.</p>}
      <ol className={conversation.list} aria-label="Your concerns">
        {shown.map((item) => (
          <li key={item.concern.id}>
            <ConcernItemRow
              item={item}
              rows={rows}
              onAct={() => setActed((now) => new Map(now).set(item.concern.id, item.concern.group))}
              onOpenFile={onOpenFile}
            />
          </li>
        ))}
      </ol>
    </div>
  );
}
