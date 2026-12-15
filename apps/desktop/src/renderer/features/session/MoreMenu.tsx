import {
  useEffect,
  useId,
  useRef,
  type FocusEvent,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import { Button } from '../../components/Button.tsx';
import { keyLabel, matchesKey } from '../../keys/shortcuts-map.ts';
import { platform } from '../../platform.ts';
import styles from './Session.module.css';

export interface MenuItem {
  id: string;
  label: string;
  /** The label of the item's shortcut, or empty when it has none. */
  keys: string;
  /** The single key of the item, in the text form of `config.shortcuts`, such as `R`. */
  letter?: string;
  onSelect: () => void;
  disabled?: boolean;
  /** Draws a line above the item, to set it apart from the items before it. */
  dividerBefore?: boolean;
}

/**
 * A More button with a menu of the less used actions. Opening the menu puts the focus on its
 * first item. In the menu, Up and Down move, Home and End go to the first and the last item,
 * Enter or the letter of an item runs the item and closes the menu, and Escape closes it and
 * gives the focus back to the More button. A click outside, and a focus that moves out of both
 * the More button and the menu, close it.
 */
export function MoreMenu({
  items,
  open,
  onOpenChange,
  buttonRef,
}: {
  items: MenuItem[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Gets the More button, so the owner of the menu can give it the focus. */
  buttonRef?: RefObject<HTMLButtonElement | null>;
}) {
  const menuId = useId();
  const root = useRef<HTMLDivElement>(null);
  const ownButton = useRef<HTMLButtonElement>(null);
  const button = buttonRef ?? ownButton;
  const menu = useRef<HTMLDivElement>(null);
  const enabled = () => [
    ...(menu.current?.querySelectorAll<HTMLElement>(
      '[role="menuitem"]:not([aria-disabled="true"])',
    ) ?? []),
  ];

  useEffect(() => {
    if (!open) return;
    enabled()[0]?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) onOpenChange(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open, onOpenChange]);

  const close = () => {
    onOpenChange(false);
    button.current?.focus();
  };

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const list = enabled();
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
    } else {
      const item = items.find(({ letter }) => letter && matchesKey(letter, event, platform));
      if (!item) return;
      event.preventDefault();
      event.stopPropagation();
      run(item);
    }
  };

  const run = (item: MenuItem) => {
    if (item.disabled) return;
    close();
    item.onSelect();
  };

  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (open && !root.current?.contains(event.relatedTarget as Node | null)) onOpenChange(false);
  };

  return (
    <div ref={root} className={styles.more} onBlur={onBlur}>
      <Button
        ref={button}
        variant="ghost"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => onOpenChange(!open)}
      >
        More
      </Button>
      {open && (
        <div
          ref={menu}
          id={menuId}
          role="menu"
          aria-label="More actions"
          className={styles.menu}
          onKeyDown={onMenuKeyDown}
        >
          {items.map((item) => (
            <div key={item.id} role="none">
              {item.dividerBefore && <hr className={styles.menuDivider} />}
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                className={styles.menuItem}
                aria-disabled={item.disabled || undefined}
                onClick={() => run(item)}
              >
                <span>{item.label}</span>
                {(item.letter || item.keys) && (
                  <span className={styles.menuKeys}>
                    {item.letter && (
                      <kbd className={styles.menuLetter}>{keyLabel(item.letter, platform)}</kbd>
                    )}
                    {item.keys}
                  </span>
                )}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
