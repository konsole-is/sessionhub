import { useState, type KeyboardEvent, type PointerEvent } from 'react';
import styles from './Terminal.module.css';

/**
 * The handle between two terminal columns. Drag it, or use Left and Right when it has the
 * focus, to move it: onMove gets how many pixels it moved since the drag or the key started,
 * and the widths at that start. A double click calls onReset.
 */
export function ColumnResizer({
  label,
  widths,
  value,
  onMove,
  onReset,
}: {
  label: string;
  /** The widths of all columns, as onMove receives them back. */
  widths: number[];
  /** The width of the column on its left, in percent of the row. */
  value: number;
  onMove: (start: number[], delta: number) => void;
  onReset: () => void;
}) {
  const [drag, setDrag] = useState<{ x: number; widths: number[] } | null>(null);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setDrag({ x: event.clientX, widths });
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (drag) onMove(drag.widths, event.clientX - drag.x);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 64 : 16;
    if (event.key === 'ArrowLeft') onMove(widths, -step);
    else if (event.key === 'ArrowRight') onMove(widths, step);
    else return;
    event.preventDefault();
  };

  return (
    <div
      className={styles.resizer}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value)}
      tabIndex={0}
      data-dragging={drag ? '' : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={() => setDrag(null)}
      onPointerCancel={() => setDrag(null)}
      onDoubleClick={onReset}
      onKeyDown={onKeyDown}
    />
  );
}
