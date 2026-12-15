import { afterEach, describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { equalSizes, moveHandle, useSavedSizes } from './sizes.ts';

describe('equalSizes', () => {
  it('gives each pane the same part of the whole', () => {
    expect(equalSizes(4)).toEqual([0.25, 0.25, 0.25, 0.25]);
  });
});

describe('moveHandle', () => {
  it('moves size from one side of a handle to the other, and changes no other pane', () => {
    const moved = moveHandle([0.5, 0.25, 0.25], 1, 50, 1000, 100);
    expect(moved[0]).toBeCloseTo(0.5);
    expect(moved[1]).toBeCloseTo(0.3);
    expect(moved[2]).toBeCloseTo(0.2);
  });

  it('keeps both sides at the smallest size given or larger', () => {
    const total = 1000;
    const forward = moveHandle([0.5, 0.5], 0, 2000, total, 160);
    expect(forward[1]! * total).toBeCloseTo(160);
    const back = moveHandle([0.5, 0.5], 0, -2000, total, 80);
    expect(back[0]! * total).toBeCloseTo(80);
  });

  it('shares the two sides equally when they are too small for two smallest sizes', () => {
    const moved = moveHandle([0.8, 0.1, 0.1], 1, 50, 1000, 160);
    expect(moved[1]).toBeCloseTo(0.1);
    expect(moved[2]).toBeCloseTo(0.1);
  });
});

describe('useSavedSizes', () => {
  afterEach(() => localStorage.clear());

  it('keeps the sizes of each number of panes for the next start', () => {
    const first = renderHook(({ panes }) => useSavedSizes('test.sizes', panes, equalSizes(panes)), {
      initialProps: { panes: 3 },
    });
    act(() => first.result.current[1]([0.4, 0.4, 0.2]));
    first.rerender({ panes: 2 });
    expect(first.result.current[0]).toEqual([0.5, 0.5]);
    first.unmount();
    const next = renderHook(() => useSavedSizes('test.sizes', 3, equalSizes(3)));
    expect(next.result.current[0]).toEqual([0.4, 0.4, 0.2]);
  });

  it('keeps the sizes of each key apart', () => {
    const first = renderHook(() => useSavedSizes('test.one', 2, [0.6, 0.4]));
    act(() => first.result.current[1]([0.3, 0.7]));
    expect(renderHook(() => useSavedSizes('test.two', 2, [0.6, 0.4])).result.current[0]).toEqual([
      0.6, 0.4,
    ]);
  });

  it('uses the defaults when the saved sizes do not fit', () => {
    localStorage.setItem('test.sizes', JSON.stringify({ 3: [0.5, 'wide', 0.5] }));
    expect(
      renderHook(() => useSavedSizes('test.sizes', 3, equalSizes(3))).result.current[0],
    ).toEqual(equalSizes(3));
    localStorage.setItem('test.sizes', 'not json');
    expect(
      renderHook(() => useSavedSizes('test.sizes', 3, equalSizes(3))).result.current[0],
    ).toEqual(equalSizes(3));
  });
});
