import { useRef, type ReactNode } from 'react';
import { useArrowList } from '../keys/useArrowList.ts';
import styles from './Chip.module.css';

/** A toggle used as a filter. */
export function Chip({
  pressed,
  onClick,
  children,
}: {
  pressed: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button type="button" aria-pressed={pressed} className={styles.chip} onClick={onClick}>
      {children}
    </button>
  );
}

/** A row of filters. The Left and Right arrows move between its chips. */
export function ChipRow({ children }: { children: ReactNode }) {
  const row = useRef<HTMLDivElement>(null);
  useArrowList(row, { items: 'button', orientation: 'horizontal' });
  return (
    <div ref={row} className={styles.row} role="group" aria-label="Filter">
      {children}
    </div>
  );
}
