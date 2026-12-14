import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useAction } from './useAction.ts';

describe('useAction', () => {
  it('runs once when called twice before React renders', async () => {
    const perform = vi.fn(() => new Promise(() => {}));
    const { result } = renderHook(() => useAction());
    let second: Promise<boolean> | undefined;
    act(() => {
      void result.current.run(perform);
      second = result.current.run(perform);
    });
    expect(perform).toHaveBeenCalledTimes(1);
    await expect(second).resolves.toBe(false);
    expect(result.current.busy).toBe(true);
  });

  it('keeps the message of a failure', async () => {
    const { result } = renderHook(() => useAction());
    await act(async () => {
      await result.current.run(async () => {
        throw new Error('The daemon stopped');
      });
    });
    expect(result.current.error).toBe('The daemon stopped');
  });
});
