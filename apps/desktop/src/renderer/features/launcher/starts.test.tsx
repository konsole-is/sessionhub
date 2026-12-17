import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { installBridge } from '../../test/bridge.ts';
import { session } from '../../test/fixtures.ts';
import { useStarts } from './starts.ts';

describe('useStarts', () => {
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
