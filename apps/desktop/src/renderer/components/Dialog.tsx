import { useEffect, useRef, type ReactNode } from 'react';
import styles from './Dialog.module.css';

interface DialogProps {
  label: string;
  onClose: () => void;
  width?: number;
  /** Puts the dialog near the top, for a launcher. */
  top?: boolean;
  children: ReactNode;
}

/** A modal dialog. Escape and a click outside close it. */
export function Dialog({ label, onClose, width = 560, top = false, children }: DialogProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const first = ref.current?.querySelector<HTMLElement>('input, textarea, button, [tabindex]');
    first?.focus();
    return () => previous?.focus();
  }, []);

  return (
    <div className={`${styles.backdrop} ${top ? styles.top : ''}`} onMouseDown={onClose}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        className={styles.dialog}
        style={{ width }}
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            onClose();
          }
        }}
      >
        {children}
      </div>
    </div>
  );
}
