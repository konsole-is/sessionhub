import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReviewEntry } from '@sessionhub/protocol';
import { useReview } from '../../api/queries.ts';
import { Badge } from '../../components/Badge.tsx';
import { plural, when } from '../../components/format.ts';
import { useStoredWidth, WidthResizer, type WidthBounds } from '../../components/WidthResizer.tsx';
import { useParts } from '../../keys/useParts.ts';
import { OtherComments } from './OtherComments.tsx';
import type { OpenFile } from './Place.tsx';
import { ReviewContext, type ReviewState } from './reviewState.ts';
import {
  entryKey,
  newIn,
  otherItems,
  overallOf,
  sendable,
  sentThreads,
  toDecide,
} from './review.ts';
import { SentReview, verdictLabels } from './SentReview.tsx';
import { useNewComments } from './useNewComments.ts';
import { SubmitBar } from './SubmitBar.tsx';
import { YourReview } from './YourReview.tsx';
import styles from './ReviewsView.module.css';

const LIST_WIDTH: WidthBounds = { min: 200, max: 480, default: 240 };

const YOURS: ReviewEntry = { kind: 'yours' };

const NewCount = ({ count }: { count: number }) =>
  count > 0 ? <Badge tone="attention">{count} new</Badge> : null;

/** The Reviews tab of a review session: a list of reviews, and the selected one as a page. */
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
  const { data: view, error } = useReview(sessionId, visible);
  const [width, setWidth] = useStoredWidth('sessionhub.reviewListWidth', LIST_WIDTH);
  const [editing, setEditing] = useState<number | null>(null);
  // Each entry that was open stays in the page, so that it keeps its texts.
  const [opened, setOpened] = useState<ReviewEntry[]>([YOURS]);
  const [entry, setEntry] = useState<ReviewEntry>(YOURS);
  const [handled, setHandled] = useState<ReviewEntry | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  useParts(body);
  const shown = entryKey(entry);
  useEffect(() => {
    if (pane.current) pane.current.scrollTop = 0;
  }, [shown]);
  const loaded = view !== undefined;
  useEffect(() => {
    if (asked && loaded && visible) onAskedShown?.();
  }, [asked, loaded, visible, onAskedShown]);
  const fresh = useNewComments(view, visible ? entry : null);
  const state: ReviewState | null = useMemo(
    () => (view ? { view, agent, editing, setEditing, fresh } : null),
    [view, agent, editing, fresh],
  );
  const open = (next: ReviewEntry) => {
    setEntry(next);
    setOpened((now) =>
      now.some((each) => entryKey(each) === entryKey(next)) ? now : [...now, next],
    );
  };
  if (asked && asked !== handled) {
    setHandled(asked);
    open(asked);
  }
  if (!view || !state) return error ? <p className={styles.empty}>{error.message}</p> : null;
  const waiting = toDecide(view).length;
  const empty = waiting === 0 && sendable(view).length === 0 && !overallOf(view);
  const past = [...(view.host?.sentReviews ?? [])].reverse();
  const others = otherItems(view).length;
  const link = (to: ReviewEntry) => ({
    type: 'button' as const,
    'aria-current': shown === entryKey(to),
    onClick: () => open(to),
  });
  return (
    <ReviewContext value={state}>
      <div className={styles.reviews} data-tour="session-reviews">
        <div
          ref={body}
          className={styles.split}
          style={{ gridTemplateColumns: `${width}px auto minmax(0, 1fr)` }}
        >
          <nav className={styles.index} aria-label="Reviews" data-part-column data-part>
            <button {...link(YOURS)}>
              <span className={styles.indexHead}>
                {empty && past.length > 0 ? 'New review' : 'Your review'}
                {waiting > 0 && <Badge tone="attention">{waiting} to decide</Badge>}
              </span>
              <span className={styles.dim}>
                {empty ? 'Nothing written yet' : 'Not submitted yet'}
              </span>
            </button>
            {past.length > 0 && <h3>Your past reviews</h3>}
            {past.map((review) => {
              const threads = sentThreads(view, review.id);
              const resolved = threads.filter((thread) => thread.resolved).length;
              return (
                <button key={review.id} {...link({ kind: 'sent', id: review.id })}>
                  <span className={styles.indexHead}>
                    {verdictLabels[review.state]}
                    <NewCount count={newIn(view, { kind: 'sent', id: review.id }).length} />
                  </span>
                  <span className={styles.dim}>
                    {when(review.submittedAt)}
                    {threads.length > 0 &&
                      ` · ${plural(threads.length, 'comment')}, ${resolved} resolved`}
                  </span>
                </button>
              );
            })}
            <h3>From everyone else</h3>
            <button {...link({ kind: 'others' })}>
              <span className={styles.indexHead}>
                Other comments
                <NewCount count={newIn(view, { kind: 'others' }).length} />
              </span>
              <span className={styles.dim}>
                {others === 0 ? 'Nothing yet' : plural(others, 'conversation')}
              </span>
            </button>
          </nav>
          <WidthResizer
            label="Review list width"
            width={width}
            bounds={LIST_WIDTH}
            onWidth={setWidth}
          />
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
            {opened.map((each) => (
              <div key={entryKey(each)} hidden={entryKey(each) !== shown}>
                {each.kind === 'yours' ? (
                  <YourReview onOpenFile={onOpenFile} />
                ) : each.kind === 'others' ? (
                  <OtherComments onOpenFile={onOpenFile} />
                ) : (
                  <SentReview id={each.id} onOpenFile={onOpenFile} />
                )}
              </div>
            ))}
          </div>
        </div>
        {entry.kind === 'yours' && (
          <SubmitBar
            view={view}
            onSent={(sent) => {
              open(sent);
              pane.current?.focus();
            }}
          />
        )}
      </div>
    </ReviewContext>
  );
}
