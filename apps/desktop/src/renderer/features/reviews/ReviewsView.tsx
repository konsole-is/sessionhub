import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ReviewEntry, ReviewView as View } from '@sessionhub/protocol';
import { useReview } from '../../api/queries.ts';
import { Icon } from '../../components/Icon.tsx';
import { useParts } from '../../keys/useParts.ts';
import git from '../git/Git.module.css';
import { useConcernFilter } from './concernFilter.ts';
import { ConcernsPage } from './ConcernsPage.tsx';
import { OtherComments } from './OtherComments.tsx';
import type { OpenFile } from './Place.tsx';
import { ReviewContext, type ReviewState } from './reviewState.ts';
import {
  concernThreads,
  countOf,
  newFromOthers,
  newInItem,
  newInThread,
  otherItemId,
  otherItems,
  overallOf,
  sendable,
  toDecide,
  waitingInConcerns,
} from './review.ts';
import { useRows } from './rows.ts';
import { SentReviews } from './SentReview.tsx';
import { SubmitBar } from './SubmitBar.tsx';
import { useNewComments } from './useNewComments.ts';
import { YourReview } from './YourReview.tsx';
import styles from './ReviewsView.module.css';
import concernStyles from './Concerns.module.css';

type Page = 'concerns' | 'sent' | 'others' | 'yours';
const tabs = [
  ['concerns', 'Your concerns'],
  ['sent', 'Reviews you sent'],
  ['others', 'Everyone else'],
] as const;

export function Count({ count, label }: { count: number; label: string }) {
  if (count === 0) return null;
  return (
    <>
      {' '}
      <span className={concernStyles.count} role="img" aria-label={label}>
        {count}
      </span>
    </>
  );
}

/** The page that shows `entry`, and the rows to open there. */
function pageOf(view: View, entry: ReviewEntry): { page: Page; open: string[] } {
  if (entry.kind !== 'sent') return { page: entry.kind, open: [] };
  // An older daemon sends no concerns, so the threads of the owner show with the other ones.
  if (!view.concerns) return { page: 'others', open: [] };
  const threads = concernThreads(view).filter(({ thread }) => thread.reviewId === entry.id);
  const fresh = threads.filter(({ thread }) => newInThread(view, thread).length > 0);
  const due =
    fresh.length > 0 ? fresh : threads.filter(({ concern }) => concern.group === 'needs_you');
  return due.length > 0
    ? { page: 'concerns', open: due.map(({ concern }) => concern.id) }
    : { page: 'sent', open: [entry.id] };
}

/** The Reviews tab of a review session: the concerns of the owner, and every review. */
export function ReviewsView({
  sessionId,
  agent,
  visible = true,
  asked = null,
  onAskedShown,
  onOpenFile,
}: {
  sessionId: string;
  /** The name of the agent of the session, as the texts show it. */
  agent: string;
  /** False while the tab is hidden: the view then keeps its state. */
  visible?: boolean;
  /** An entry to open. A new object asks again. */
  asked?: ReviewEntry | null;
  /** Called once the entry `asked` shows. */
  onAskedShown?: (() => void) | undefined;
  onOpenFile: OpenFile;
}) {
  const { data: view, error, isStale, isFetching } = useReview(sessionId, visible);
  const prefix = useId();
  const [editing, setEditing] = useState<number | null>(null);
  const [page, setPage] = useState<Page | null>(null);
  // Each page that was open stays in the tab, so that it keeps its texts.
  const [opened, setOpened] = useState<Page[]>([]);
  const [handled, setHandled] = useState<ReviewEntry | null>(null);
  const [awaited, setAwaited] = useState<string | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  useParts(body);
  useEffect(() => {
    if (pane.current) pane.current.scrollTop = 0;
  }, [page]);
  useEffect(() => {
    if (handled && visible) onAskedShown?.();
  }, [handled, visible, onAskedShown]);

  const items = view ? otherItems(view) : [];
  const freshRows = new Set<string>();
  const rows = useRows((id) => freshRows.has(id));
  const filter = useConcernFilter();
  const unseen =
    !view || !visible
      ? []
      : page === 'others'
        ? items
            .filter((item) => !rows.isFolded(otherItemId(item)))
            .flatMap((item) => newInItem(view, item))
        : page === 'concerns' || page === 'sent'
          ? concernThreads(view)
              .filter(({ thread }) => rows.isOpen(thread.id))
              .filter(({ concern, thread }) =>
                page === 'concerns' ? filter.shows(concern) : rows.isOpen(thread.reviewId ?? ''),
              )
              .flatMap(({ thread }) => newInThread(view, thread))
          : [];
  const fresh = useNewComments(sessionId, visible ? page : null, unseen);
  // What someone else wrote since the last visit starts open.
  for (const item of items) {
    const id = otherItemId(item);
    const ids = item.kind === 'thread' ? item.thread.comments.map((comment) => comment.id) : [id];
    if (ids.some((each) => fresh.has(each))) freshRows.add(id);
  }

  const state: ReviewState | null = useMemo(
    () => (view ? { view, agent, editing, setEditing, fresh } : null),
    [view, agent, editing, fresh],
  );
  const show = (next: Page) => {
    setPage(next);
    setOpened((now) => (now.includes(next) ? now : [...now, next]));
  };
  const open = (now: View, entry: ReviewEntry) => {
    const target = pageOf(now, entry);
    show(target.page);
    rows.openAll(target.open);
    const isHidden = now.concerns?.some(
      (concern) => target.open.includes(concern.id) && !filter.shows(concern),
    );
    if (isHidden) filter.choose('all');
  };
  if (view && page === null)
    show(concernThreads(view).length > 0 || view.host?.sentReviews.length ? 'concerns' : 'yours');
  // Data from while the tab was hidden can lack what the entry shows.
  if (view && asked && asked !== handled && (!isStale || error) && !isFetching) {
    setHandled(asked);
    open(view, asked);
  }
  if (!view || !state) return error ? <p className={styles.empty}>{error.message}</p> : null;
  const waiting = toDecide(view).length;
  const started = waiting > 0 || sendable(view).length > 0 || overallOf(view) !== null;
  const counts = {
    concerns: countOf(waitingInConcerns(view)),
    sent: { count: 0, label: '' },
    others: countOf({ comments: newFromOthers(view).length }),
  };
  return (
    <ReviewContext value={state}>
      <div ref={body} className={styles.reviews} data-tour="session-reviews">
        <div
          ref={pane}
          className={styles.pane}
          data-tour="reviews-entry"
          tabIndex={-1}
          data-main-scroller
          data-part-column
          data-part
          data-part-self
        >
          <div className={concernStyles.pane}>
            <div className={concernStyles.tabRow} data-part>
              <div className={git.itemTabs} role="tablist" aria-label="Reviews">
                {tabs.map(([id, label]) => (
                  <button
                    key={id}
                    id={`${prefix}-${id}`}
                    type="button"
                    role="tab"
                    aria-selected={page === id}
                    aria-controls={`${prefix}-${id}-panel`}
                    onClick={() => show(id)}
                  >
                    {label}
                    <Count {...counts[id]} />
                  </button>
                ))}
              </div>
              <button
                type="button"
                className={concernStyles.write}
                aria-current={page === 'yours'}
                onClick={() => show('yours')}
              >
                {!started && <Icon name="plus" size={13} />}
                {started ? 'Continue your review' : 'Write a review'}
                <Count {...countOf({ suggestions: waiting })} />
              </button>
            </div>
            {tabs
              .filter(([id]) => opened.includes(id))
              .map(([id]) => (
                <div
                  key={id}
                  id={`${prefix}-${id}-panel`}
                  role="tabpanel"
                  aria-labelledby={`${prefix}-${id}`}
                  className={concernStyles.panel}
                  hidden={page !== id}
                >
                  {id === 'concerns' ? (
                    <ConcernsPage rows={rows} filter={filter} onOpenFile={onOpenFile} />
                  ) : id === 'sent' ? (
                    <SentReviews rows={rows} awaited={awaited} onOpenFile={onOpenFile} />
                  ) : (
                    <OtherComments rows={rows} onOpenFile={onOpenFile} />
                  )}
                </div>
              ))}
          </div>
          {opened.includes('yours') && (
            <div hidden={page !== 'yours'}>
              <YourReview onOpenFile={onOpenFile} />
            </div>
          )}
        </div>
        {page === 'yours' && (
          <SubmitBar
            view={view}
            onSent={(sent) => {
              if (sent.kind === 'sent') setAwaited(sent.id);
              show(sent.kind);
              if (sent.kind === 'sent') rows.setOpen(sent.id, true);
              pane.current?.focus();
            }}
          />
        )}
      </div>
    </ReviewContext>
  );
}
