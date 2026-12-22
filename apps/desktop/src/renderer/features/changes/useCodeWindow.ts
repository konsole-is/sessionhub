import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

// Text outside the window still wraps in the code column. Measure its actual
// position so wrapped lines and open replies above the viewport count too.
export const BLOCK = 64;
const MARGIN = 400;
const initial = { first: 0, last: BLOCK * 2 - 1, anchor: -1, focus: -1 };

function rowAt(rows: NodeListOf<HTMLElement>, y: number) {
  let start = 0;
  let end = rows.length;
  while (start < end) {
    const mid = (start + end) >>> 1;
    if (rows[mid]!.getBoundingClientRect().top <= y) start = mid + 1;
    else end = mid;
  }
  return Number(rows[Math.max(0, start - 1)]?.dataset.row ?? 0);
}

interface Endpoint {
  row: number;
  node: Node;
  offset: number;
  column?: number;
}

// Browser Find can select part of a plain text block. It loses the match
// when that block becomes individual lines with syntax spans.
function endpoint(table: HTMLTableElement, node: Node, offset: number): Endpoint {
  if (!table.contains(node)) return { row: -1, node, offset };
  const tr = (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>(
    'tr[data-row]',
  );
  const row = Number(tr?.dataset.row ?? -1);
  const cell = tr?.lastElementChild;
  if (!cell?.contains(node)) return { row, node, offset };
  const before = document.createRange();
  before.setStart(cell, 0);
  before.setEnd(node, offset);
  const prefix = before.toString();
  if (!tr?.hasAttribute('data-text-block')) return { row, node, offset, column: prefix.length };
  return {
    row: row + prefix.split('\n').length - 1,
    node,
    offset,
    column: prefix.length - prefix.lastIndexOf('\n') - 1,
  };
}

function resolve(table: HTMLTableElement, point: Endpoint): [Node, number] | null {
  if (point.node.isConnected) return [point.node, point.offset];
  if (point.column === undefined) return null;
  let offset = point.column;
  const cell = table.querySelector(`tr[data-row="${point.row}"] td:last-child`);
  if (!cell) return null;
  const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const width = node.textContent?.length ?? 0;
    if (offset <= width) return [node, offset];
    offset -= width;
  }
  return null;
}

/** The rows that need controls, including the ends of a native text selection. */
export function useCodeWindow(
  table: RefObject<HTMLTableElement | null>,
  size: number,
  visible: boolean,
) {
  const [range, setRange] = useState(initial);
  const match = useRef<[Endpoint, Endpoint] | null>(null);
  useLayoutEffect(() => {
    const saved = match.current;
    match.current = null;
    if (!saved || !visible || !table.current || saved.every((point) => point.node.isConnected))
      return;
    const anchor = resolve(table.current, saved[0]);
    const focus = resolve(table.current, saved[1]);
    if (anchor && focus) document.getSelection()?.setBaseAndExtent(...anchor, ...focus);
  });
  const position = useRef<number | null>(null);
  const windowed = size > BLOCK * 4;
  useLayoutEffect(() => {
    const element = table.current;
    const scroller = element?.closest<HTMLElement>('[data-main-scroller]');
    if (!element || !scroller || !visible) return;
    if (position.current !== null) scroller.scrollTop = position.current;
    const update = () => {
      if (scroller.closest('[hidden]')) return;
      position.current = scroller.scrollTop;
      if (!windowed) return;
      const bounds = scroller.getBoundingClientRect();
      if (!bounds.height) return;
      const rows = element.querySelectorAll<HTMLElement>('tr[data-row]');
      const first = Math.floor(rowAt(rows, bounds.top - MARGIN) / BLOCK) * BLOCK;
      const last = Math.floor(rowAt(rows, bounds.bottom + MARGIN) / BLOCK) * BLOCK + BLOCK - 1;
      const selection = document.getSelection();
      match.current =
        selection?.anchorNode &&
        selection.focusNode &&
        !selection.isCollapsed &&
        (element.contains(selection.anchorNode) || element.contains(selection.focusNode))
          ? [
              endpoint(element, selection.anchorNode, selection.anchorOffset),
              endpoint(element, selection.focusNode, selection.focusOffset),
            ]
          : null;
      const anchor = match.current?.[0].row ?? -1;
      const focus = match.current?.[1].row ?? -1;
      setRange((old) =>
        old.first === first && old.last === last && old.anchor === anchor && old.focus === focus
          ? old
          : { first, last, anchor, focus },
      );
    };
    scroller.addEventListener('scroll', update);
    if (windowed) document.addEventListener('selectionchange', update);
    const observer =
      windowed && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    observer?.observe(scroller);
    observer?.observe(element);
    return () => {
      observer?.disconnect();
      scroller.removeEventListener('scroll', update);
      document.removeEventListener('selectionchange', update);
    };
  }, [table, visible, windowed]);
  return windowed ? range : { ...initial, last: size - 1 };
}
