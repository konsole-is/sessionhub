import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installBridge } from '../../test/bridge.ts';
import { useHasUnsaved, useUnpostedReply, useUnsavedField } from './unsaved.ts';

describe('a field with a text that is not saved', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const field = (unsaved: boolean) =>
    renderHook((now: boolean) => useUnsavedField('s1', now), { initialProps: unsaved });
  const install = () => {
    const { request } = installBridge({ 'reviews.setWriting': () => null });
    return () => request.mock.calls.map(([method, params]) => [method, params]);
  };
  const says = (writing: boolean) => [
    'reviews.setWriting',
    { sessionId: 's1', editor: expect.any(String), writing },
  ];

  it('tells the daemon, and says so again while it stays', () => {
    const told = install();
    const { rerender } = field(false);
    expect(told()).toEqual([]);
    rerender(true);
    expect(told()).toEqual([says(true)]);
    vi.advanceTimersByTime(60_000);
    const count = told().length;
    expect(count).toBeGreaterThan(1);
    expect(told().at(-1)).toEqual(says(true));
    rerender(false);
    expect(told().slice(count)).toEqual([says(false)]);
    vi.advanceTimersByTime(60_000);
    expect(told()).toHaveLength(count + 1);
  });

  it('tells it the end only after the last such field', () => {
    const told = install();
    const [first, second] = [field(true), field(true)];
    first.unmount();
    expect(told()).toEqual([says(true)]);
    second.unmount();
    expect(told()).toEqual([says(true), says(false)]);
  });

  it('tells it of a reply too, which does not hold Submit back', () => {
    const told = install();
    const reply = renderHook(() => useUnpostedReply('s1', true));
    const { result } = renderHook(() => useHasUnsaved('s1'));
    expect(result.current).toBe(false);
    const review = field(true);
    expect(result.current).toBe(true);
    review.unmount();
    expect(told()).toEqual([says(true)]);
    reply.unmount();
    expect(told()).toEqual([says(true), says(false)]);
  });
});
