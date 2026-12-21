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
 * A button that opens a menu to filter a list by one value. The button shows the filter
 * label until a choice replaces it. Its accessible name keeps the label with the choice.
 * Opening the menu focuses the chosen entry. Up and Down move between entries. Home and End
 * go to the first and last entries. Enter picks. A pick and Escape return focus to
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
  const selection = chosen ? `${label}: ${chosen.label}` : undefined;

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
        aria-label={selection}
        title={selection}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen(!open)}
      >
        <span className={styles.buttonLabel}>{chosen?.label ?? label}</span>
        <svg className={styles.arrow} width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <path d="m3 4.5 3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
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
