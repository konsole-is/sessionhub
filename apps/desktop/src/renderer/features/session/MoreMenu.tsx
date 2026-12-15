import { useEffect, useId, useRef, type KeyboardEvent } from 'react';
import { Button } from '../../components/Button.tsx';
import styles from './Session.module.css';

export interface MenuItem {
  id: string;
  label: string;
  /** The label of the item's shortcut, or empty when it has none. */
  keys: string;
  onSelect: () => void;
  disabled?: boolean;
  /** Draws a line above the item, to set it apart from the items before it. */
  dividerBefore?: boolean;
}

/**
 * A More button with a menu of the less used actions. Opening the menu puts the focus on its
 * first item. In the menu, Up and Down move, Enter runs an item and closes the menu, and
 * Escape closes it and gives the focus back to the More button. A click outside closes it.
 */
export function MoreMenu({
  items,
  open,
  onOpenChange,
}: {
  items: MenuItem[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const menuId = useId();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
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
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const list = enabled();
      const index = list.indexOf(document.activeElement as HTMLElement);
      const step = event.key === 'ArrowDown' ? 1 : -1;
      list[(index + step + list.length) % list.length]?.focus();
    } else if (event.key === 'Tab') {
      onOpenChange(false);
    }
  };

  return (
    <div ref={root} className={styles.more}>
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
                onClick={() => {
                  if (item.disabled) return;
                  close();
                  item.onSelect();
                }}
              >
                <span>{item.label}</span>
                {item.keys && <span className={styles.menuKeys}>{item.keys}</span>}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
