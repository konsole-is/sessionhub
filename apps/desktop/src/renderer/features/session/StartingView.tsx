import { useEffect, useRef, useSyncExternalStore, type CSSProperties } from 'react';
import logo from '../../assets/logo.svg?raw';
import { focusFirstInOrder, useFocusZone } from '../../keys/FocusZones.tsx';
import { pageZone } from '../../keys/focus-map.ts';
import { Button } from '../../components/Button.tsx';
import type { Start } from '../launcher/starts.ts';
import { UsbLaunch } from './UsbLaunch.tsx';
import { MatrixRain } from './MatrixRain.tsx';
import { reviewTabs, tabs } from './SessionView.tsx';
import styles from './Session.module.css';
import mascot from './Octopus.module.css';

interface StartingViewProps {
  start: Start;
  animationsEnabled: boolean;
  readyId: string | null;
  onOpen: (sessionId: string) => void;
  onRetry: () => void;
  onDismiss: () => void;
}

const glyphs =
  '101ﾌ3E ｻ01ﾒ9ﾊ 10ﾖ0 ｶ70ｲﾆ0110 ﾛ8Aﾉ0 ｷ01ﾘ ﾓ015ﾁ 110ｺ0ｴ1 010ｱﾂ11 7Bｹ0ｾﾘ 101ﾎ0ﾊ01 ｽ101ﾈ0 ｳﾗ17D0ﾐ ｿ10ｼ8ﾂ1 01ｱ7Dﾉ0 100ｵ1ﾃ ﾅ9110ﾘ 6Fﾌ01ｶ8ﾐ0';
const streams = [42, 55, 34, 52, 39, 61, 43, 56, 68, 47, 59, 38, 63, 48, 54, 42, 33, 58, 46].map(
  (length, row) => glyphs.repeat(2).slice(row * 7, row * 7 + length),
);
const finaleMs = 950;
const artwork = { __html: logo };
const motionQuery = '(prefers-reduced-motion: reduce)';

function subscribeMotion(change: () => void) {
  const media = window.matchMedia?.(motionQuery);
  media?.addEventListener('change', change);
  return () => media?.removeEventListener('change', change);
}

/**
 * When the session appears in the list, play the finale before opening it.
 * Leaving this view cancels the handoff so it cannot change the next selection.
 */
export function StartingView({
  start,
  animationsEnabled,
  readyId,
  onOpen,
  onRetry,
  onDismiss,
}: StartingViewProps) {
  const failed = start.error !== null;
  const reduced = useSyncExternalStore(
    subscribeMotion,
    () => window.matchMedia?.(motionQuery).matches,
  );
  const animate = animationsEnabled && !reduced;
  const usb = animate && start.animation === 'usb';
  const finishing = animate && !!readyId;
  const page = useRef<HTMLElement>(null);
  // The launcher restores its previous control on close. Move focus before a fast handoff.
  useEffect(() => {
    page.current?.focus();
  }, []);
  useEffect(() => {
    if (!readyId || failed || usb) return;
    if (!animate) {
      onOpen(readyId);
      return;
    }
    const timer = window.setTimeout(() => onOpen(readyId), finaleMs);
    return () => window.clearTimeout(timer);
  }, [readyId, failed, usb, animate, onOpen]);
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
      <div className={styles.tabBar} aria-hidden="true">
        <div className={styles.tabs}>
          {(start.review ? reviewTabs : tabs).map((tab) => (
            <span key={tab.id} className={styles.skeletonTab}>
              {tab.label}
            </span>
          ))}
        </div>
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
        ) : usb ? (
          <UsbLaunch readyId={readyId} onOpen={onOpen} />
        ) : (
          <div
            className={styles.loading}
            role="status"
            data-ready={finishing}
            style={{ '--finale': `${finaleMs}ms` } as CSSProperties}
          >
            {animate && <MatrixRain />}
            {finishing && (
              <div className={mascot.sweep} aria-hidden="true">
                {streams.map((stream) => (
                  <span key={stream}>{stream}</span>
                ))}
              </div>
            )}
            <div
              role="img"
              aria-label="Sessionhub"
              className={animate ? mascot.octopus : mascot.still}
              dangerouslySetInnerHTML={artwork}
            />
            <div className={styles.caption}>
              {finishing ? 'Session ready' : 'Preparing the session'}
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
