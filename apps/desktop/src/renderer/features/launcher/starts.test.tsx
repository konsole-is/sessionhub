import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { installBridge } from '../../test/bridge.ts';
import { session } from '../../test/fixtures.ts';
import { useStarts } from './starts.ts';

describe('useStarts', () => {
  it('chooses the USB animation for one percent of starts and keeps it through a retry', async () => {
    let attempts = 0;
    installBridge({
      'sessions.create': () => {
        if (++attempts === 1)
          throw Object.assign(new Error('worktree in use'), { code: 'worktree_in_use' });
        return session();
      },
    });
    const { result } = renderHook(() => useStarts());
    const roll = vi.spyOn(Math, 'random').mockReturnValue(0.00999);
    try {
      const request = { cwd: '/work/widgets-api', name: 'widgets-api' };
      await act(async () => {
        result.current.begin(request);
      });
      const first = result.current.list[0]!;
      expect(first.animation).toBe('usb');
      roll.mockReturnValue(0.01);
      await act(async () => {
        result.current.retry(first.key);
        result.current.begin(request);
      });
      expect(result.current.list.map((start) => start.animation)).toEqual(['usb', 'matrix']);
      expect(result.current.list[0]?.sessionId).toBe('s1');
    } finally {
      roll.mockRestore();
    }
  });

  it('sends the project of a start to sessions.create, and again on a retry', async () => {
    let calls = 0;
    const { request } = installBridge({
      'sessions.create': () => {
        calls += 1;
        if (calls === 1)
          throw Object.assign(new Error('the worktree is in use'), { code: 'worktree_in_use' });
        return session({ id: 's9', projectId: 'p1' });
      },
    });
    const { result } = renderHook(() => useStarts());
    let key = '';
    await act(async () => {
      key = result.current.begin({
        cwd: '/work/widgets-api',
        name: 'widgets-api',
        projectId: 'p1',
      });
    });
    expect(request).toHaveBeenCalledWith('sessions.create', {
      cwd: '/work/widgets-api',
      warnIfWorktreeInUse: true,
      projectId: 'p1',
    });
    await act(async () => result.current.retry(key));
    expect(request).toHaveBeenLastCalledWith('sessions.create', {
      cwd: '/work/widgets-api',
      projectId: 'p1',
    });
    expect(result.current.list[0]?.sessionId).toBe('s9');
  });
});
