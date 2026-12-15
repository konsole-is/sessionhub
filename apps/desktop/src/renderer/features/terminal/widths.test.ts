import { afterEach, describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { MIN_PANE_WIDTH, defaultWidths, moveHandle, usePaneWidths } from './widths.ts';

const sum = (widths: number[]) => widths.reduce((total, width) => total + width, 0);

describe('defaultWidths', () => {
  it('gives the agent terminal most of the width, and the shell columns equal shares', () => {
    for (const panes of [2, 3, 4, 5]) {
      const widths = defaultWidths(panes);
      expect(widths).toHaveLength(panes);
      expect(sum(widths)).toBeCloseTo(1);
      const columns = widths.slice(1);
      expect(widths[0]).toBeGreaterThanOrEqual(Math.max(...columns));
      for (const column of columns) expect(column).toBeCloseTo(columns[0]!);
    }
  });
});

describe('moveHandle', () => {
  it('moves width from one side of a handle to the other, and changes no other pane', () => {
    const moved = moveHandle([0.5, 0.25, 0.25], 1, 50, 1000);
    expect(moved[0]).toBeCloseTo(0.5);
    expect(moved[1]).toBeCloseTo(0.3);
    expect(moved[2]).toBeCloseTo(0.2);
  });

  it('keeps both sides at the smallest width or wider', () => {
    const total = 1000;
    const right = moveHandle([0.5, 0.5], 0, 2000, total);
    expect(right[1]! * total).toBeCloseTo(MIN_PANE_WIDTH);
    const left = moveHandle([0.5, 0.5], 0, -2000, total);
    expect(left[0]! * total).toBeCloseTo(MIN_PANE_WIDTH);
  });

  it('shares the two sides equally when they are too narrow for two smallest widths', () => {
    const moved = moveHandle([0.8, 0.1, 0.1], 1, 50, 1000);
    expect(moved[1]).toBeCloseTo(0.1);
    expect(moved[2]).toBeCloseTo(0.1);
  });
});

describe('usePaneWidths', () => {
  afterEach(() => localStorage.clear());

  it('keeps the widths of each number of panes for the next start', () => {
    const first = renderHook(({ panes }) => usePaneWidths(panes), { initialProps: { panes: 3 } });
    act(() => first.result.current[1]([0.4, 0.4, 0.2]));
    first.rerender({ panes: 2 });
    expect(first.result.current[0]).toEqual(defaultWidths(2));
    first.unmount();
    const next = renderHook(() => usePaneWidths(3));
    expect(next.result.current[0]).toEqual([0.4, 0.4, 0.2]);
  });

  it('uses the defaults when the saved widths do not fit', () => {
    localStorage.setItem('sessionhub.terminalWidths', JSON.stringify({ 3: [0.5, 'wide', 0.5] }));
    expect(renderHook(() => usePaneWidths(3)).result.current[0]).toEqual(defaultWidths(3));
    localStorage.setItem('sessionhub.terminalWidths', 'not json');
    expect(renderHook(() => usePaneWidths(3)).result.current[0]).toEqual(defaultWidths(3));
  });
});
