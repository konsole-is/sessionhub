import type { RefObject } from 'react';
import type { Move } from './focus-map.ts';
import { useOwnMoves } from './FocusZones.tsx';

const focusable =
  'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';
const current =
  '[aria-current="true"], [aria-current="page"], [aria-selected="true"], [aria-checked="true"]';

const shown = (element: Element) => !element.closest('[hidden]');

/**
 * Puts the focus in a part. A part marked `data-part-self` takes it itself, such as a column
 * that scrolls. Any other part focuses its current item, the first element in it with
 * `aria-current`, `aria-selected` or `aria-checked`, else its first focusable control, else
 * the part itself when it has a `tabindex`. False when nothing in the part took the focus.
 */
export function focusPart(part: HTMLElement): boolean {
  const target =
    (part.hasAttribute('data-part-self') ? part : null) ??
    [...part.querySelectorAll<HTMLElement>(current)].find(shown) ??
    [...part.querySelectorAll<HTMLElement>(focusable)].find(shown) ??
    (part.hasAttribute('tabindex') ? part : null);
  target?.focus();
  return !!target && document.activeElement === target;
}

// The parts of a column: its `data-part` elements that hold no other part, in page order. A
// column can be a part itself.
function partsOf(column: HTMLElement): HTMLElement[] {
  return [column, ...column.querySelectorAll<HTMLElement>('[data-part]')].filter(
    (part) => part.matches('[data-part]') && shown(part) && !part.querySelector('[data-part]'),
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
 * parts of a column are its `data-part` elements, the column included, that hold no other part,
 * outside `hidden`.
 * Up and Down go to the part above or below in the column. Left and Right go to the column
 * beside, to its `data-part-start` part, else its first part. A move skips a part with
 * nothing to focus (see focusPart). A move from outside every part, or past the first or the
 * last part in its direction, goes on to the zones of the window.
 */
export function useParts(ref: RefObject<HTMLElement | null>) {
  useOwnMoves(ref, (move: Move, target: HTMLElement) => {
    const view = ref.current;
    if (!view) return false;
    const columns = columnsOf(view);
    const column = columns.find((item) => item.contains(target));
    if (!column) return false;
    const parts = partsOf(column);
    const index = parts.findIndex((part) => part.contains(target));
    if (index === -1) return false;
    if (move === 'up') return focusFirstOf(parts.slice(0, index).reverse());
    if (move === 'down') return focusFirstOf(parts.slice(index + 1));
    const next = columns[columns.indexOf(column) + (move === 'right' ? 1 : -1)];
    if (!next) return false;
    const nextParts = partsOf(next);
    const start = nextParts.find((part) => part.hasAttribute('data-part-start'));
    return focusFirstOf(start ? [start, ...nextParts.filter((part) => part !== start)] : nextParts);
  });
}
