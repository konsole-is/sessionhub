import { useState, type KeyboardEvent, type PointerEvent } from 'react';
import styles from './Sidebar.module.css';

export const SIDEBAR_WIDTH = { min: 200, max: 520, default: 280 };

/** Remembers the width of the sidebar for the next start. */
const WIDTH_KEY = 'sessionhub.sidebarWidth';

/** Keeps a width between SIDEBAR_WIDTH.min and SIDEBAR_WIDTH.max. */
export function clampWidth(width: number): number {
  return Math.round(Math.min(SIDEBAR_WIDTH.max, Math.max(SIDEBAR_WIDTH.min, width)));
}

/** The width of the sidebar and a setter that saves it; the saved width, or the default. */
export function useSidebarWidth(): [number, (width: number) => void] {
  const [width, setWidth] = useState(() => {
    const saved = Number(localStorage.getItem(WIDTH_KEY));
    return saved ? clampWidth(saved) : SIDEBAR_WIDTH.default;
  });
  const set = (next: number) => {
    const clamped = clampWidth(next);
    setWidth(clamped);
    localStorage.setItem(WIDTH_KEY, String(clamped));
  };
  return [width, set];
}

/**
 * The handle on the right edge of the sidebar. Drag it, or use the arrow keys when it has
 * focus, to change the width. A double click sets the default width again.
 */
export function SidebarResizer({
  width,
  onWidth,
}: {
  width: number;
  onWidth: (width: number) => void;
}) {
  const [drag, setDrag] = useState<{ x: number; width: number } | null>(null);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setDrag({ x: event.clientX, width });
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (drag) onWidth(drag.width + event.clientX - drag.x);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 64 : 16;
    if (event.key === 'ArrowLeft') onWidth(width - step);
    else if (event.key === 'ArrowRight') onWidth(width + step);
    else return;
    event.preventDefault();
  };

  return (
    <div
      className={styles.resizer}
      role="separator"
      aria-orientation="vertical"
      aria-label="Sidebar width"
      aria-valuemin={SIDEBAR_WIDTH.min}
      aria-valuemax={SIDEBAR_WIDTH.max}
      aria-valuenow={width}
      tabIndex={0}
      data-dragging={drag ? '' : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={() => setDrag(null)}
      onPointerCancel={() => setDrag(null)}
      onDoubleClick={() => onWidth(SIDEBAR_WIDTH.default)}
      onKeyDown={onKeyDown}
    />
  );
}
