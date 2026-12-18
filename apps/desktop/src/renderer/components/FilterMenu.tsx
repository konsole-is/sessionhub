import { useEffect, useId, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react';
import styles from './FilterMenu.module.css';

export interface FilterOption {
  /** The value of the entry. Null for the entry that filters nothing. */
  id: string | null;
  label: string;
  /** How many items the entry shows. */
  count: number;
}

/**
 * A button that opens a menu to filter a list by one value. The button shows `label`, and
 * the chosen entry after it while `value` is not null. Opening the menu puts the focus on
 * the chosen entry. In the menu, Up and Down move, Home and End go to the first and the
 * last entry, and Enter picks. A pick and Escape close the menu and give the focus back to
 * the button. A click outside, and a focus that moves out, close it. In a view with parts,
 * the menu is a part of its own.
 */
export function FilterMenu({
  label,
  title,
  options,
  value,
  onChange,
}: {
  label: string;
  /** The line at the top of the menu, such as "Filter by session". */
  title: string;
  options: FilterOption[];
  value: string | null;
  onChange: (id: string | null) => void;
}) {
  const menuId = useId();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const entries = () => [
    ...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? []),
  ];
  const chosen = options.find((option) => option.id === value && value !== null);

  useEffect(() => {
    if (!open) return;
    const list = entries();
    (list.find((entry) => entry.getAttribute('aria-checked') === 'true') ?? list[0])?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!open) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const list = entries();
    const index = list.indexOf(document.activeElement as HTMLElement);
    const last = list.length - 1;
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? last
          : event.key === 'ArrowDown'
            ? index === last
              ? 0
              : index + 1
            : index <= 0
              ? last
              : index - 1;
    list[next]?.focus();
  };
  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (open && !root.current?.contains(event.relatedTarget as Node | null)) setOpen(false);
  };

  return (
    <div ref={root} className={styles.root} onBlur={onBlur} onKeyDown={onKeyDown} data-part>
      <button
        ref={button}
        type="button"
        className={styles.button}
        data-set={chosen ? true : undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen(!open)}
      >
        <span className={styles.buttonLabel}>{chosen ? `${label}: ${chosen.label}` : label}</span>{' '}
        <span className={styles.arrow} aria-hidden="true">
          ▾
        </span>
      </button>
      {open && (
        <div ref={menu} id={menuId} role="menu" aria-label={title} className={styles.menu}>
          <span className={styles.title} aria-hidden="true">
            {title}
          </span>
          {options.map((option) => (
            <button
              key={option.id ?? ''}
              type="button"
              role="menuitemradio"
              aria-checked={option.id === value}
              tabIndex={-1}
              className={styles.option}
              onClick={() => {
                close();
                onChange(option.id);
              }}
            >
              <span className={styles.check} aria-hidden="true">
                {option.id === value && '✓'}
              </span>
              <span className={styles.optionLabel}>{option.label}</span>
              <span className={styles.count}>{option.count}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
