import type { RefObject } from 'react';
import type { Move } from './focus-map.ts';
import { useOwnMoves } from './FocusZones.tsx';

// A control that a list takes out of the Tab order, with tabindex -1, does not count.
const focusable = ['button', 'input', 'select', 'textarea', '[href]', '[tabindex]']
  .map((selector) => `${selector}:not([tabindex="-1"]):not(:disabled)`)
  .join(', ');
const current =
  '[aria-current="true"], [aria-current="page"], [aria-selected="true"], [aria-checked="true"]';

const shown = (element: Element) => !element.closest('[hidden]');

// The elements of a part that match selector and lie in no part inside it.
const own = (part: HTMLElement, selector: string) =>
  [...part.querySelectorAll<HTMLElement>(selector)].filter(
    (element) => shown(element) && element.closest('[data-part]') === part,
  );

/**
 * Puts the focus in a part. A part marked `data-part-self` takes it itself, such as a column
 * that scrolls. Any other part focuses its current item, the first element in it with
 * `aria-current`, `aria-selected` or `aria-checked`, else its first focusable control, else
 * the part itself when it has a `tabindex`. Elements inside a part of the part do not count.
 * A candidate that does not take the focus is passed over for the next one. False when
 * nothing in the part took the focus.
 */
export function focusPart(part: HTMLElement): boolean {
  const candidates = [
    ...(part.hasAttribute('data-part-self') ? [part] : []),
    ...own(part, current),
    ...own(part, focusable),
    ...(part.hasAttribute('tabindex') ? [part] : []),
  ];
  return candidates.some((candidate) => {
    candidate.focus();
    return document.activeElement === candidate;
  });
}

// Whether a part that holds other parts still counts: when it has a current item or a control of
// its own, such as code with threads between its lines. A part that takes the focus itself
// stands in for its content only while that content has no parts.
const keptAround = (part: HTMLElement) =>
  !part.hasAttribute('data-part-self') &&
  (own(part, current).length > 0 || own(part, focusable).length > 0);

// The parts of a column, in page order: its `data-part` elements, the column included.
function partsOf(column: HTMLElement): HTMLElement[] {
  return [column, ...column.querySelectorAll<HTMLElement>('[data-part]')].filter(
    (part) =>
      part.matches('[data-part]') &&
      shown(part) &&
      (!part.querySelector('[data-part]') || keptAround(part)),
  );
}

function focusFirstOf(parts: HTMLElement[]): boolean {
  return parts.some((part) => focusPart(part));
}

const columnsOf = (view: HTMLElement) => {
  const marked = [...view.querySelectorAll<HTMLElement>('[data-part-column]')].filter(shown);
  return marked.length > 0 ? marked : [view];
};

/**
 * Focuses the first part of a view that takes the focus, in the order of its columns and
 * parts, as useParts reads them. False when none does.
 */
export function focusFirstPart(view: HTMLElement): boolean {
  return focusFirstOf(columnsOf(view).flatMap(partsOf));
}

/**
 * Lets Shift and an arrow move between the parts of a view, the element of ref. The columns
 * of the view are its `data-part-column` elements, or the view itself when it has none. The
 * parts of a column are its `data-part` elements, the column included, outside `hidden`. A part
 * that holds other parts counts only when it has a current item or a control outside them, and
 * is not marked `data-part-self`.
 * Up and Down go to the part above or below in the column. Left and Right go to the column
 * beside, to its `data-part-start` part, else its first part. A move skips a part with
 * nothing to focus (see focusPart). Up or Down from a column outside its parts, such as a
 * column that takes the focus itself and holds parts, goes to the part after or before the
 * focus. A move from outside every column, or past the first or the last part in its
 * direction, goes on to the zones of the window.
 */
export function useParts(ref: RefObject<HTMLElement | null>) {
  useOwnMoves(ref, (move: Move, target: HTMLElement) => {
    const view = ref.current;
    if (!view) return false;
    const columns = columnsOf(view);
    const column = columns.find((item) => item.contains(target));
    if (!column) return false;
    const parts = partsOf(column);
    // The innermost part that holds the focus: a part inside another comes after it.
    const index = parts.findLastIndex((part) => part.contains(target));
    const after = (part: HTMLElement) =>
      !!(target.compareDocumentPosition(part) & Node.DOCUMENT_POSITION_FOLLOWING);
    const before = index === -1 ? parts.filter((part) => !after(part)) : parts.slice(0, index);
    if (move === 'up') return focusFirstOf(before.reverse());
    if (move === 'down')
      return focusFirstOf(index === -1 ? parts.filter(after) : parts.slice(index + 1));
    const next = columns[columns.indexOf(column) + (move === 'right' ? 1 : -1)];
    if (!next) return false;
    const nextParts = partsOf(next);
    const start = nextParts.find((part) => part.hasAttribute('data-part-start'));
    return focusFirstOf(start ? [start, ...nextParts.filter((part) => part !== start)] : nextParts);
  });
}
