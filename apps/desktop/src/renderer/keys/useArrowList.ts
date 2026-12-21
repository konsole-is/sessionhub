import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { useRefElement } from './FocusZones.tsx';

export interface ArrowListOptions {
  /** A selector for the items of the list, such as `[data-git-row]`. */
  items: string;
  /** Vertical lists step with Up and Down, horizontal ones with Left and Right. */
  orientation?: 'vertical' | 'horizontal';
  /** Called with the item that a key moved the focus to. */
  onStep?: (item: HTMLElement) => void;
  /**
   * Items are rows that hold controls. The controls of every row but the Tab stop leave the Tab
   * order, so Tab goes from the stop into its own controls and then out of the list. A focus on
   * a control makes its row the stop. This holds also for controls that a row adds later.
   */
  rows?: boolean;
}

const controls = 'a[href], button, input, select, textarea, [tabindex]';
// Where a control that left the Tab order keeps the tabindex it had, empty for none.
const saved = 'data-arrow-tabindex';

function setInTabOrder(row: HTMLElement, inOrder: boolean) {
  for (const control of row.querySelectorAll<HTMLElement>(controls)) {
    if (inOrder && control.hasAttribute(saved)) {
      const before = control.getAttribute(saved)!;
      if (before === '') control.removeAttribute('tabindex');
      else control.setAttribute('tabindex', before);
      control.removeAttribute(saved);
    } else if (!inOrder && !control.hasAttribute(saved)) {
      control.setAttribute(saved, control.getAttribute('tabindex') ?? '');
      control.tabIndex = -1;
    }
  }
}

const current = '[aria-current="true"], [aria-current="page"], [aria-selected="true"]';

/**
 * Makes the items in the element of ref one list for the keyboard. The plain Down and Up
 * arrows (Right and Left in a horizontal list) focus the next and the previous item, and Home
 * and End the first and the last. Nothing wraps around. A key with a modifier is left alone.
 * The list is one Tab stop: the item that last had the focus while it is in the list, else
 * the item with `aria-current` or `aria-selected`, else the first item. Items inside `hidden`
 * and disabled items do not count.
 */
export function useArrowList(ref: RefObject<HTMLElement | null>, options: ArrowListOptions) {
  const optionsRef = useRef(options);
  // Before markStop below, which reads the selector of this render.
  useLayoutEffect(() => {
    optionsRef.current = options;
  });
  const last = useRef<HTMLElement | null>(null);

  const itemsOf = (element: HTMLElement) =>
    [...element.querySelectorAll<HTMLElement>(optionsRef.current.items)].filter(
      (item) => !item.closest('[hidden]') && !item.matches(':disabled'),
    );

  const markStop = () => {
    const element = ref.current;
    if (!element) return;
    const items = itemsOf(element);
    const stop =
      (last.current && items.includes(last.current) ? last.current : null) ??
      items.find((item) => item.matches(current)) ??
      items[0];
    for (const item of items) {
      item.tabIndex = item === stop ? 0 : -1;
      if (optionsRef.current.rows) setInTabOrder(item, item === stop);
    }
  };

  // After every render, because a render can add, remove or reset items.
  useLayoutEffect(markStop);

  const element = useRefElement(ref);
  const rows = !!options.rows;
  // A row can render controls of its own, such as links it loads, with no render of the list.
  useEffect(() => {
    if (!element) return;
    const observer = new MutationObserver(markStop);
    observer.observe(element, { childList: rows, subtree: true, attributeFilter: ['hidden'] });
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [element, rows]);

  useEffect(() => {
    if (!element) return;
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as Node;
      const item = itemsOf(element).find(
        (candidate) =>
          candidate === target || (!!optionsRef.current.rows && candidate.contains(target)),
      );
      if (!item) return;
      last.current = item;
      markStop();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.shiftKey || event.altKey || event.ctrlKey) return;
      if (event.metaKey) return;
      const items = itemsOf(element);
      const index = items.indexOf(event.target as HTMLElement);
      if (index === -1) return;
      const across = optionsRef.current.orientation === 'horizontal';
      const steps: Record<string, number> = {
        [across ? 'ArrowRight' : 'ArrowDown']: index + 1,
        [across ? 'ArrowLeft' : 'ArrowUp']: index - 1,
        Home: 0,
        End: items.length - 1,
      };
      if (!Object.hasOwn(steps, event.key)) return;
      const target = items[steps[event.key]!];
      event.preventDefault();
      if (!target || target === event.target) return;
      target.focus();
      optionsRef.current.onStep?.(target);
    };
    element.addEventListener('focusin', onFocusIn);
    element.addEventListener('keydown', onKeyDown);
    return () => {
      element.removeEventListener('focusin', onFocusIn);
      element.removeEventListener('keydown', onKeyDown);
    };
    // The items are read on each event, so the listeners stay for the life of the element.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [element]);
}
