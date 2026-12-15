import { useState } from 'react';

/** Equal sizes for the number of panes given, as parts of the whole that add up to 1. */
export const equalSizes = (panes: number) => Array.from({ length: panes }, () => 1 / panes);

/**
 * The sizes after the handle between the panes at index handle and handle + 1 moved by delta
 * pixels, along a side total pixels long. Only those two panes change, and each stays at least
 * min pixels. When together they are smaller than two such sizes, they share their size
 * equally.
 */
export function moveHandle(
  sizes: number[],
  handle: number,
  delta: number,
  total: number,
  min: number,
): number[] {
  const before = sizes[handle]! * total;
  const pair = before + sizes[handle + 1]! * total;
  const moved = pair < 2 * min ? pair / 2 : Math.min(pair - min, Math.max(min, before + delta));
  const next = [...sizes];
  next[handle] = moved / total;
  next[handle + 1] = (pair - moved) / total;
  return next;
}

function readSaved(key: string): Record<string, unknown> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? '{}');
    return saved && typeof saved === 'object' ? (saved as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const fits = (sizes: unknown, panes: number): sizes is number[] =>
  Array.isArray(sizes) &&
  sizes.length === panes &&
  sizes.every((size) => typeof size === 'number' && size > 0) &&
  Math.abs(sizes.reduce((total: number, size: number) => total + size, 0) - 1) < 0.01;

/**
 * The sizes of a number of panes, kept in localStorage under the key given for the next
 * start, and a setter that saves them. Each number of panes keeps its own sizes: the saved
 * ones, or the defaults given when none saved fit.
 */
export function useSavedSizes(
  key: string,
  panes: number,
  defaults: number[],
): [number[], (sizes: number[]) => void] {
  const [saved, setSaved] = useState(() => readSaved(key));
  const stored = saved[panes];
  const sizes = fits(stored, panes) ? stored : defaults;
  const set = (next: number[]) => {
    const all = { ...readSaved(key), [panes]: next };
    setSaved(all);
    localStorage.setItem(key, JSON.stringify(all));
  };
  return [sizes, set];
}
