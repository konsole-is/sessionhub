import { useMemo, useRef, useState } from 'react';
import { useReview } from '../../api/queries.ts';
import { Badge } from '../../components/Badge.tsx';
import { useStoredWidth, WidthResizer, type WidthBounds } from '../../components/WidthResizer.tsx';
import { useParts } from '../../keys/useParts.ts';
import { ReviewContext, type ReviewState } from './ReviewComments.tsx';
import { overallOf, sendable, toDecide } from './review.ts';
import { SubmitBar } from './SubmitBar.tsx';
import { YourReview, type OpenFile } from './YourReview.tsx';
import styles from './ReviewsView.module.css';

const LIST_WIDTH: WidthBounds = { min: 200, max: 480, default: 240 };

/** The Reviews tab of a review session: a list of reviews, and the selected one as a page. */
export function ReviewsView({
  sessionId,
  agent,
  visible = true,
  onOpenFile,
}: {
  sessionId: string;
  /** The name of the agent of the session, as the texts show it. */
  agent: string;
  /** False while the tab is hidden: the view then keeps its state. */
  visible?: boolean;
  onOpenFile: OpenFile;
}) {
  const { data: view, error } = useReview(sessionId, visible);
  const [width, setWidth] = useStoredWidth('sessionhub.reviewListWidth', LIST_WIDTH);
  const [editing, setEditing] = useState<number | null>(null);
  const body = useRef<HTMLDivElement>(null);
  useParts(body);
  const state: ReviewState | null = useMemo(
    () => (view ? { view, agent, editing, setEditing } : null),
    [view, agent, editing],
  );
  if (!view || !state) return error ? <p className={styles.empty}>{error.message}</p> : null;
  const waiting = toDecide(view).length;
  const empty = waiting === 0 && sendable(view).length === 0 && !overallOf(view);
  return (
    <ReviewContext value={state}>
      <div className={styles.reviews}>
        <div
          ref={body}
          className={styles.split}
          style={{ gridTemplateColumns: `${width}px auto minmax(0, 1fr)` }}
        >
          <nav className={styles.index} aria-label="Reviews" data-part-column data-part>
            <button type="button" aria-current="true">
              <span className={styles.indexHead}>
                Your review
                {waiting > 0 && <Badge tone="attention">{waiting} to decide</Badge>}
              </span>
              <span className={styles.dim}>
                {empty ? 'Nothing written yet' : 'Not submitted yet'}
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
            className={styles.pane}
            tabIndex={-1}
            data-main-scroller
            data-part-column
            data-part
            data-part-self
          >
            <YourReview onOpenFile={onOpenFile} />
          </div>
        </div>
        <SubmitBar view={view} />
      </div>
    </ReviewContext>
  );
}
