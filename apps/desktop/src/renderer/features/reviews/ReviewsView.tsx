import {
  use,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import type { ReviewEntry, ReviewView as View } from '@sessionhub/protocol';
import { useReview } from '../../api/queries.ts';
import { Icon } from '../../components/Icon.tsx';
import { useParts } from '../../keys/useParts.ts';
import { step } from '../git/git.ts';
import { NavigationLayout } from '../session/NavigationLayout.tsx';
import { InTour } from '../tour/in-tour.ts';
import { AutoreviewBar } from './AutoreviewBar.tsx';
import { useConcernFilter } from './concernFilter.ts';
import { ConcernsPage } from './ConcernsPage.tsx';
import { OtherComments } from './OtherComments.tsx';
import type { OpenFile } from './Place.tsx';
import { ReviewContext, type ReviewState } from './reviewState.ts';
import {
  concernItems,
  concernPoints,
  concernThreads,
  countOf,
  isUnsent,
  newFromOthers,
  newInConcern,
  newInItem,
  newInThread,
  otherItemId,
  otherItems,
  waitingSuggestions,
  waitingInConcerns,
} from './review.ts';
import { useRows } from './rows.ts';
import { SentReviews } from './SentReview.tsx';
import { useNewComments } from './useNewComments.ts';
import styles from './ReviewsView.module.css';
import concernStyles from './Concerns.module.css';

type Page = 'concerns' | 'sent' | 'others';

/** What another part of the app can open in the Reviews tab. */
export type ReviewsPage =
  | (ReviewEntry & {
      /** The id of the comment that the owner asked for. */
      comment?: string;
    })
  | { kind: 'concerns'; ids?: string[] };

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
function pageOf(view: View, entry: ReviewsPage): { page: Page; open: string[] } {
  if (entry.kind === 'concerns') return { page: 'concerns', open: entry.ids ?? [] };
  // An older daemon sends no concerns, so the threads of the owner show with the other ones.
  if (!view.concerns) return { page: 'others', open: [] };
  if (entry.kind === 'others') {
    // The host lists only the newest reviews, so an answer to an older one has no other entry.
    const asked = concernThreads(view).find(({ thread }) =>
      thread.comments.some(({ id }) => id === entry.comment),
    );
    return asked ? { page: 'concerns', open: [asked.concern.id] } : { page: 'others', open: [] };
  }
  const threads = concernThreads(view).filter(({ thread }) => thread.reviewId === entry.id);
  const fresh = threads.filter(({ thread }) => newInThread(view, thread).length > 0);
  const points = concernPoints(view).filter(({ point }) => point.commentId === entry.id);
  const due =
    fresh.length > 0
      ? fresh
      : [...points, ...threads].filter(({ concern }) => concern.group === 'needs_you');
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
  onWrite,
}: {
  sessionId: string;
  /** The name of the agent of the session, as the texts show it. */
  agent: string;
  /** False while the tab is hidden: the view then keeps its state. */
  visible?: boolean;
  /** An entry to open. A new object asks again. */
  asked?: ReviewsPage | null;
  /** Called once the entry `asked` shows. */
  onAskedShown?: (() => void) | undefined;
  onOpenFile: OpenFile;
  /** Opens the review in progress in Changes. */
  onWrite: () => void;
}) {
  const inTour = use(InTour);
  const { data: view, error, isStale, isFetching } = useReview(sessionId, visible);
  const prefix = useId();
  const [editing, setEditing] = useState<number | null>(null);
  const [page, setPage] = useState<Page | null>(null);
  // Each page that was open stays in the tab, so that it keeps its texts.
  const [opened, setOpened] = useState<Page[]>([]);
  const [handled, setHandled] = useState<ReviewsPage | null>(null);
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
  const filter = useConcernFilter(sessionId);
  const unseen =
    !view || !visible
      ? []
      : page === 'others'
        ? items
            .filter((item) => !rows.isFolded(otherItemId(item)))
            .flatMap((item) => newInItem(view, item))
        : page === 'concerns' || page === 'sent'
          ? concernItems(view)
              .filter(({ concern }) => rows.isOpen(concern.id))
              .filter(({ concern, thread, point }) =>
                page === 'concerns'
                  ? filter.shows(concern)
                  : rows.isOpen((thread ? thread.reviewId : point.commentId) ?? ''),
              )
              .flatMap((item) => newInConcern(view, item))
          : [];
  const fresh = useNewComments(sessionId, visible ? page : null, unseen, view?.newCommentVersions);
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
  const open = (now: View, entry: ReviewsPage) => {
    const target = pageOf(now, entry);
    show(target.page);
    rows.openAll(target.open);
    const isHidden = now.concerns?.some(
      (concern) => target.open.includes(concern.id) && !filter.shows(concern),
    );
    if (isHidden) filter.choose('all');
  };
  if (view && page === null) show('concerns');
  // Data from while the tab was hidden can lack what the entry shows.
  if (view && asked && asked !== handled && (!isStale || error) && !isFetching) {
    setHandled(asked);
    open(view, asked);
  }
  const render = (layout: ReactNode) => (
    <ReviewContext value={state}>
      <div ref={body} className={styles.reviews} data-tour={view ? 'session-reviews' : undefined}>
        {layout}
      </div>
    </ReviewContext>
  );
  if (!view || !state)
    return render(
      <NavigationLayout navigation={null}>
        <p className={styles.empty} role="status">
          {error?.message ?? 'Loading reviews…'}
        </p>
      </NavigationLayout>,
    );
  const started = isUnsent(view);
  const onTabKey = (event: KeyboardEvent, index: number) => {
    const next =
      step(event, index, tabs.length, 'ArrowUp', 'ArrowDown') ??
      step(event, index, tabs.length, 'ArrowLeft', 'ArrowRight');
    if (next === null) return;
    event.preventDefault();
    show(tabs[next]![0]);
    document.getElementById(`${prefix}-${tabs[next]![0]}`)?.focus();
  };
  const counts = {
    concerns: countOf(waitingInConcerns(view)),
    sent: { count: 0, label: '' },
    others: countOf({ comments: newFromOthers(view).length }),
  };
  return render(
    <NavigationLayout
      navigation={
        <div
          className={styles.tabs}
          role="tablist"
          aria-label="Reviews"
          aria-orientation="vertical"
          data-part
          data-part-start
        >
          {tabs.map(([id, label], index) => (
            <button
              key={id}
              id={`${prefix}-${id}`}
              type="button"
              role="tab"
              aria-selected={page === id}
              aria-controls={`${prefix}-${id}-panel`}
              tabIndex={page === id ? 0 : -1}
              onClick={() => show(id)}
              onKeyDown={(event) => onTabKey(event, index)}
            >
              {label}
              <Count {...counts[id]} />
            </button>
          ))}
        </div>
      }
    >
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
          <AutoreviewBar />
          <div className={styles.heading} data-part>
            <h2>{tabs.find(([id]) => id === page)?.[1]}</h2>
            {!inTour && (
              <button type="button" className={concernStyles.write} onClick={onWrite}>
                {!started && <Icon name="plus" size={13} />}
                {started ? 'Continue your review' : 'Write a review'}
                <Count {...countOf({ suggestions: waitingSuggestions(view) })} />
              </button>
            )}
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
                  <ConcernsPage
                    rows={rows}
                    filter={filter}
                    onOpenFile={onOpenFile}
                    onWrite={onWrite}
                  />
                ) : id === 'sent' ? (
                  <SentReviews rows={rows} onOpenFile={onOpenFile} />
                ) : (
                  <OtherComments
                    rows={rows}
                    onOpenFile={onOpenFile}
                    onOpenConcern={(concern) => open(view, { kind: 'concerns', ids: [concern] })}
                  />
                )}
              </div>
            ))}
        </div>
      </div>
    </NavigationLayout>,
  );
}
