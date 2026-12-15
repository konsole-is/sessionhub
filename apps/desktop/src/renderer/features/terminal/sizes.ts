import { useState } from 'react';

/** The smallest width, in pixels, that a drag or a key leaves to a terminal column. */
export const MIN_PANE_WIDTH = 160;

/** Remembers the widths of the terminal columns for the next start, by the number of columns. */
const WIDTHS_KEY = 'sessionhub.terminalWidths';

/**
 * The widths that the agent terminal and panes - 1 shell columns start with, as parts of the
 * whole that add up to 1. The agent terminal comes first.
 */
export function defaultWidths(panes: number): number[] {
  const agent = panes <= 2 ? 0.6 : panes === 3 ? 0.5 : 0.4;
  return [agent, ...Array.from({ length: panes - 1 }, () => (1 - agent) / (panes - 1))];
}

/** Equal widths for the number of panes given. */
export const equalWidths = (panes: number) => Array.from({ length: panes }, () => 1 / panes);

/**
 * The widths after the handle between the panes at index handle and handle + 1 moved by delta
 * pixels, in a row total pixels wide. Only those two panes change, and each stays at least
 * MIN_PANE_WIDTH wide. When together they are narrower than two such widths, they share
 * their width equally.
 */
export function moveHandle(
  widths: number[],
  handle: number,
  delta: number,
  total: number,
): number[] {
  const left = widths[handle]! * total;
  const pair = left + widths[handle + 1]! * total;
  const moved =
    pair < 2 * MIN_PANE_WIDTH
      ? pair / 2
      : Math.min(pair - MIN_PANE_WIDTH, Math.max(MIN_PANE_WIDTH, left + delta));
  const next = [...widths];
  next[handle] = moved / total;
  next[handle + 1] = (pair - moved) / total;
  return next;
}

function readSaved(): Record<string, unknown> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(WIDTHS_KEY) ?? '{}');
    return saved && typeof saved === 'object' ? (saved as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const fits = (widths: unknown, panes: number): widths is number[] =>
  Array.isArray(widths) &&
  widths.length === panes &&
  widths.every((width) => typeof width === 'number' && width > 0) &&
  Math.abs(widths.reduce((total: number, width: number) => total + width, 0) - 1) < 0.01;

/**
 * The widths of the agent terminal and the shell columns for the number of panes given, and
 * a setter that saves them. Each number of panes keeps its own widths: the saved ones, or the
 * defaults.
 */
export function usePaneWidths(panes: number): [number[], (widths: number[]) => void] {
  const [saved, setSaved] = useState(readSaved);
  const stored = saved[panes];
  const widths = fits(stored, panes) ? stored : defaultWidths(panes);
  const set = (next: number[]) => {
    const all = { ...readSaved(), [panes]: next };
    setSaved(all);
    localStorage.setItem(WIDTHS_KEY, JSON.stringify(all));
  };
  return [widths, set];
}
