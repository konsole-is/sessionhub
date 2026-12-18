import { useRef } from 'react';
import { focusFirstInOrder, useFocusZone } from '../../keys/FocusZones.tsx';
import { pageZone } from '../../keys/focus-map.ts';
import { Button } from '../../components/Button.tsx';
import type { Start } from '../launcher/starts.ts';
import { tabs } from './SessionView.tsx';
import styles from './Session.module.css';

interface StartingViewProps {
  start: Start;
  onRetry: () => void;
  onDismiss: () => void;
}

// Line widths of the skeleton terminal, in percent, so it looks like text and not a grid.
const lineWidths = [62, 48, 71, 35, 56, 44, 67, 29];

/**
 * A session that the daemon prepares, such as while it creates the worktree: its name, and a
 * skeleton of the session view until the session opens. A failure shows here, with its retry.
 */
export function StartingView({ start, onRetry, onDismiss }: StartingViewProps) {
  const failed = start.error !== null;
  const page = useRef<HTMLElement>(null);
  // While it starts, the view has no control, so the view itself takes the focus.
  useFocusZone(pageZone, page, () => focusFirstInOrder(page.current) || page.current?.focus());
  return (
    <main ref={page} className={styles.view} aria-busy={!failed} tabIndex={-1}>
      <header className={styles.header}>
        <div className={styles.heading}>
          <h1 className={styles.title}>{start.name}</h1>
          <span className={styles.meta}>
            {failed ? 'Could not start' : 'Starting'} {start.agent ?? 'the agent'} · {start.cwd}
          </span>
        </div>
      </header>
      <div className={styles.tabs} aria-hidden="true">
        {tabs.map((tab) => (
          <span key={tab.id} className={styles.skeletonTab}>
            {tab.label}
          </span>
        ))}
      </div>
      <div className={styles.content}>
        {failed ? (
          <div className={styles.startFailed} role="alert">
            <p className={styles.startError}>{start.error}</p>
            <div className={styles.confirmActions}>
              {start.retry && (
                <Button variant="primary" onClick={onRetry}>
                  {start.retry.label}
                </Button>
              )}
              <Button onClick={onDismiss}>Close</Button>
            </div>
          </div>
        ) : (
          <div className={styles.skeleton} role="status">
            <span className={styles.skeletonCaption}>Preparing the session</span>
            {lineWidths.map((width, line) => (
              <span
                key={line}
                className={styles.skeletonLine}
                style={{ width: `${width}%` }}
                aria-hidden="true"
              />
            ))}
          </div>
        )}
      </div>
    </main>
  );
}
