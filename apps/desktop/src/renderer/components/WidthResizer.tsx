import { useState, type KeyboardEvent, type PointerEvent } from 'react';
import { ignoreFocusKey } from '../keys/FocusZones.tsx';
import styles from './WidthResizer.module.css';

/** The smallest, the largest and the starting width of a column, in pixels. */
export interface WidthBounds {
  min: number;
  max: number;
  default: number;
}

/** Keeps a width between the smallest and the largest width of its bounds. */
export function clampWidth(width: number, bounds: WidthBounds): number {
  return Math.round(Math.min(bounds.max, Math.max(bounds.min, width)));
}

/**
 * The width of a column and a setter that saves it under the key in local storage; the saved
 * width, or the default.
 */
export function useStoredWidth(
  key: string,
  bounds: WidthBounds,
): [number, (width: number) => void] {
  const [width, setWidth] = useState(() => {
    const saved = Number(localStorage.getItem(key));
    return saved ? clampWidth(saved, bounds) : bounds.default;
  });
  const set = (next: number) => {
    const clamped = clampWidth(next, bounds);
    setWidth(clamped);
    localStorage.setItem(key, String(clamped));
  };
  return [width, set];
}

/**
 * The handle on the right edge of a column. Drag it, or use the arrow keys when it has focus,
 * to change the width. A double click or Enter sets the default width again. It sits on the
 * border of the column, so the border is the place to grab.
 */
export function WidthResizer({
  label,
  width,
  bounds,
  onWidth,
}: {
  label: string;
  width: number;
  bounds: WidthBounds;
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
    else if (event.key === 'Enter') onWidth(bounds.default);
    else return;
    ignoreFocusKey(event.nativeEvent);
    event.preventDefault();
  };

  return (
    <div
      className={styles.resizer}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={bounds.min}
      aria-valuemax={bounds.max}
      aria-valuenow={width}
      tabIndex={0}
      data-dragging={drag ? '' : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={() => setDrag(null)}
      onPointerCancel={() => setDrag(null)}
      onDoubleClick={() => onWidth(bounds.default)}
      onKeyDown={onKeyDown}
    />
  );
}
