import { useState, type KeyboardEvent, type PointerEvent } from 'react';
import { ignoreFocusKey } from '../../keys/FocusZones.tsx';
import styles from './Terminal.module.css';

/**
 * The handle between two terminal panes. A vertical handle sits between two panes side by
 * side, and moves with a drag along x or with Left and Right while it has the focus. A
 * horizontal handle sits between two stacked panes, and moves with a drag along y or with Up
 * and Down. onMove gets how many pixels it moved since the drag or the key started, and the
 * sizes at that start. A double click or Enter calls onReset.
 */
export function PaneResizer({
  orientation,
  label,
  sizes,
  value,
  onMove,
  onReset,
  handle,
}: {
  orientation: 'vertical' | 'horizontal';
  label: string;
  /** The sizes of all panes along the handle's axis, as onMove receives them back. */
  sizes: number[];
  /** The size of the pane before the handle, in percent of the whole. */
  value: number;
  onMove: (start: number[], delta: number) => void;
  onReset: () => void;
  /** Names the handle for the shortcut that focuses it, as `data-pane-handle`. */
  handle: string;
}) {
  const vertical = orientation === 'vertical';
  const [drag, setDrag] = useState<{ at: number; sizes: number[] } | null>(null);
  const position = (event: PointerEvent) => (vertical ? event.clientX : event.clientY);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setDrag({ at: position(event), sizes });
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (drag) onMove(drag.sizes, position(event) - drag.at);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 64 : 16;
    if (event.key === (vertical ? 'ArrowLeft' : 'ArrowUp')) onMove(sizes, -step);
    else if (event.key === (vertical ? 'ArrowRight' : 'ArrowDown')) onMove(sizes, step);
    else if (event.key === 'Enter') onReset();
    else return;
    ignoreFocusKey(event.nativeEvent);
    event.preventDefault();
  };

  return (
    <div
      className={styles.resizer}
      role="separator"
      aria-orientation={orientation}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value)}
      tabIndex={0}
      data-pane-handle={handle}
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
