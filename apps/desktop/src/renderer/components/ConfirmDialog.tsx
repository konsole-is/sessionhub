import { useId, type KeyboardEvent, type ReactNode } from 'react';
import { Button } from './Button.tsx';
import { Dialog, DialogActions } from './Dialog.tsx';
import { ErrorText } from './ErrorText.tsx';
import { Icon, type IconName } from './Icon.tsx';
import styles from './ConfirmDialog.module.css';

interface ConfirmDialogProps<T extends string> {
  title: string;
  icon: IconName;
  confirm: string;
  variant: 'primary' | 'danger';
  busy: boolean;
  disabled?: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: () => void;
  options?: {
    legend: string;
    items: readonly (readonly [T, string])[];
    value: T;
    onChange: (value: T) => void;
  };
  children?: ReactNode;
}

/** Cancel starts focused, even when the description contains other controls. */
export function ConfirmDialog<T extends string>({
  title,
  icon,
  confirm,
  variant,
  busy,
  disabled,
  error,
  onClose,
  onConfirm,
  options,
  children,
}: ConfirmDialogProps<T>) {
  const description = useId();
  const blocked = busy || disabled;
  const group = useId();
  const moveOption = (event: KeyboardEvent) => {
    if (!options || busy || event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const { items, value, onChange } = options;
    const index = items.findIndex(([key]) => key === value);
    const step = event.key === 'ArrowDown' ? 1 : -1;
    const next = items[(index + step + items.length) % items.length];
    if (!next) return;
    event.preventDefault();
    event.stopPropagation();
    onChange(next[0]);
  };
  return (
    <Dialog
      label={title}
      describedBy={children ? description : undefined}
      onClose={onClose}
      busy={busy}
      width={460}
    >
      <div className={styles.body}>
        <span className={`${styles.icon} ${styles[variant]}`}>
          <Icon name={icon} size={20} />
        </span>
        <div className={styles.content}>
          <h2>{title}</h2>
          {children && (
            <div id={description} className={styles.description}>
              {children}
            </div>
          )}
          {options && (
            <fieldset className={styles.options} disabled={busy}>
              <legend>{options.legend}</legend>
              {options.items.map(([value, label]) => (
                <label key={value}>
                  <input
                    type="radio"
                    name={group}
                    checked={options.value === value}
                    onChange={() => options.onChange(value)}
                  />
                  {label}
                </label>
              ))}
              <span role="status" className={styles.srOnly}>
                Selected {options.items.find(([value]) => value === options.value)?.[1]}
              </span>
            </fieldset>
          )}
          <ErrorText error={error} />
        </div>
      </div>
      <footer className={styles.footer} onKeyDown={moveOption}>
        <span className={styles.hint} aria-hidden="true">
          {options ? (
            <>
              <span>
                <kbd>↑↓</kbd> Option
              </span>
              <span>
                <kbd>←→</kbd> Action
              </span>
            </>
          ) : (
            <span>
              <kbd>←</kbd>
              <kbd>→</kbd> Choose
            </span>
          )}
          <span>
            <kbd>↵</kbd> Select
          </span>
        </span>
        <DialogActions>
          <Button data-dialog-focus aria-disabled={busy} onClick={() => !busy && onClose()}>
            Cancel
          </Button>
          <Button
            variant={variant}
            className={styles[variant]}
            aria-disabled={blocked}
            onClick={() => !blocked && onConfirm()}
          >
            {confirm}
          </Button>
        </DialogActions>
      </footer>
    </Dialog>
  );
}
