import {
  useEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type Ref,
} from 'react';
import { IconButton } from './Button.tsx';
import { Icon } from './Icon.tsx';
import styles from './Dialog.module.css';

interface DialogProps {
  label: string;
  onClose: () => void;
  width?: number;
  /** Puts the dialog near the top, for a launcher. */
  top?: boolean;
  /** True while the dialog's request runs: Escape, the Close button and a click outside then do nothing, so its result stays visible. */
  busy?: boolean;
  /** False when something outside the dialog stays in use, such as the card of a tour. */
  modal?: boolean;
  /** The id of the element that describes the dialog to screen readers. */
  describedBy?: string;
  /** The name by which a stop of a tour finds the dialog. */
  'data-tour'?: string;
  children: ReactNode;
}

const focusable =
  'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** True while a modal dialog is open, which owns the keys that a page uses as shortcuts. */
export const dialogOpen = () => !!document.querySelector('[role="dialog"][aria-modal="true"]');

export function dialogOrInboxOpen() {
  return dialogOpen() || Boolean(document.querySelector('[data-inbox-open]'));
}

export function afterDialogs(action: () => void, blocked = dialogOrInboxOpen) {
  if (!blocked()) {
    action();
    return;
  }
  const observer = new MutationObserver(() => {
    if (blocked()) return;
    observer.disconnect();
    action();
  });
  observer.observe(document.body, { childList: true, subtree: true });
  return () => observer.disconnect();
}

/**
 * A modal dialog with a Close button. The Close button and a click outside call onClose.
 * Tab and Shift+Tab stay inside it while it is open.
 */
export function Dialog({
  label,
  onClose,
  width = 560,
  top = false,
  busy = false,
  modal = true,
  describedBy,
  'data-tour': tourName,
  children,
}: DialogProps) {
  const ref = useRef<HTMLDivElement>(null);
  const tryClose = () => {
    if (!busy) onClose();
  };
  const close = useRef(tryClose);
  useEffect(() => {
    close.current = tryClose;
  });

  useEffect(() => {
    const dialog = ref.current!;
    // Tab skips a control that a fieldset disables, and a radio button that is not chosen
    // when its group has a chosen one.
    const skipped = (control: HTMLElement) =>
      control.matches(':disabled') ||
      (control instanceof HTMLInputElement &&
        control.type === 'radio' &&
        !control.checked &&
        [...dialog.querySelectorAll<HTMLInputElement>('input[type="radio"]:checked')].some(
          (chosen) => chosen.name === control.name,
        ));
    const controls = () =>
      [...dialog.querySelectorAll<HTMLElement>(focusable)].filter((control) => !skipped(control));
    const previous = document.activeElement as HTMLElement | null;
    const first =
      controls().find((control) => control.hasAttribute('data-dialog-focus')) ??
      controls().find((control) => !control.hasAttribute('data-dialog-close'));
    (first ?? dialog).focus();

    const onKeyDown = (event: KeyboardEvent) => {
      // A control inside handled the key itself, such as the launcher's Tab for the agent, or an
      // input method uses it to compose text.
      if (event.defaultPrevented || event.isComposing) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const all = controls();
      const active = document.activeElement;
      const wrapTo =
        all.length === 0
          ? dialog
          : !dialog.contains(active)
            ? all[0]
            : event.shiftKey && (active === all[0] || active === dialog)
              ? all.at(-1)
              : !event.shiftKey && active === all.at(-1)
                ? all[0]
                : null;
      if (wrapTo) {
        event.preventDefault();
        wrapTo.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      previous?.focus();
    };
  }, []);

  return (
    <div className={`${styles.backdrop} ${top ? styles.top : ''}`} onMouseDown={tryClose}>
      <div
        ref={ref}
        data-section="dialogs"
        role="dialog"
        aria-modal={modal}
        aria-label={label}
        aria-describedby={describedBy}
        data-tour={tourName}
        tabIndex={-1}
        className={styles.dialog}
        style={{ width }}
        onMouseDown={(event) => event.stopPropagation()}
      >
        {children}
        <IconButton
          label="Close"
          data-dialog-close
          aria-disabled={busy}
          className={styles.close}
          onClick={tryClose}
        >
          <Icon name="close" size={14} />
        </IconButton>
      </div>
    </div>
  );
}

/**
 * Left and Right cycle through the enabled buttons in this row. Enter activates the
 * focused button. Fields and radio groups belong outside the row and keep their own keys.
 */
export function DialogActions({
  children,
  ref,
}: {
  children: ReactNode;
  ref?: Ref<HTMLDivElement>;
}) {
  const moveFocus = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    if (
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    )
      return;
    if (!(event.target instanceof HTMLButtonElement)) return;
    const buttons = [
      ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
        'button:enabled:not([aria-disabled="true"])',
      ),
    ];
    if (!buttons.length) return;
    const index = buttons.indexOf(event.target);
    const next =
      event.key === 'ArrowRight'
        ? (buttons[index + 1] ?? buttons[0])
        : (buttons[index - 1] ?? buttons.at(-1));
    event.preventDefault();
    event.stopPropagation();
    next?.focus();
  };
  return (
    <div ref={ref} className={styles.actions} onKeyDown={moveFocus}>
      {children}
    </div>
  );
}
