import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { keys } from '../../api/queries.ts';
import { installBridge } from '../../test/bridge.ts';
import { session } from '../../test/fixtures.ts';
import { useStarts } from './starts.ts';

const setup = () => {
  const client = new QueryClient();
  const { result } = renderHook(useStarts, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  return { client, result };
};

describe('useStarts', () => {
  const review = {
    cwd: '/work/api',
    name: '#9 Fix the cache',
    review: { slug: 'acme/api', number: 9 },
  };

  it('returns to a pending review when the same pull request is picked again', async () => {
    const { request } = installBridge({ 'reviews.start': () => new Promise(() => {}) });
    const { result } = setup();
    await act(async () => {
      const first = result.current.begin(review);
      expect(result.current.begin(review)).toBe(first);
    });
    expect(request).toHaveBeenCalledTimes(1);
    expect(result.current.list).toHaveLength(1);
  });

  it('starts again with the current checkout when a failed review is picked again', async () => {
    const start = vi
      .fn<() => Promise<ReturnType<typeof session>>>()
      .mockRejectedValueOnce(new Error('Missing clone'))
      .mockResolvedValueOnce(session());
    const { request } = installBridge({ 'reviews.start': start });
    const { result } = setup();
    await act(async () => {
      result.current.begin(review);
    });
    expect(result.current.list[0]?.error).toBe('Missing clone');
    await act(async () => {
      result.current.begin({ ...review, cwd: '/new/api' });
    });
    expect(request).toHaveBeenLastCalledWith('reviews.start', { repo: '/new/api', number: 9 });
    expect(result.current.list).toHaveLength(1);
    expect(result.current.list[0]?.sessionId).toBe('s1');
  });

  it('says that the agent can approve without the review of the owner', async () => {
    const { request } = installBridge({ 'reviews.start': () => session() });
    const { result } = setup();
    await act(async () => {
      result.current.begin({
        ...review,
        review: { ...review.review, approveWithoutReview: true },
      });
    });
    expect(request).toHaveBeenLastCalledWith('reviews.start', {
      repo: '/work/api',
      number: 9,
      approveWithoutReview: true,
    });
  });

  it('says that the agent runs the review', async () => {
    const { request } = installBridge({ 'reviews.start': () => session() });
    const { result } = setup();
    await act(async () => {
      result.current.begin({ ...review, review: { ...review.review, autoreview: true } });
    });
    expect(request).toHaveBeenLastCalledWith('reviews.start', {
      repo: '/work/api',
      number: 9,
      autoreview: true,
    });
  });

  it('refreshes an unknown session list without replacing it with just the review', async () => {
    installBridge({ 'reviews.start': () => session({ id: 'r1' }) });
    const { client, result } = setup();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    await act(async () => {
      result.current.begin(review);
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: keys.sessions });
    expect(client.getQueryData(keys.sessions)).toBeUndefined();
  });

  it('keeps one row when the daemon returns a review that is already listed', async () => {
    const existing = session({ id: 'r1' });
    installBridge({ 'reviews.start': () => existing });
    const { client, result } = setup();
    client.setQueryData(keys.sessions, [existing]);
    await act(async () => {
      result.current.begin(review);
    });
    expect(client.getQueryData(keys.sessions)).toEqual([existing]);
    expect(result.current.list[0]?.sessionId).toBe('r1');
  });

  it('retries Gemini server startup in the selected checkout', async () => {
    let calls = 0;
    const { request } = installBridge({
      'sessions.create': () => {
        if (++calls === 1)
          throw Object.assign(new Error('Antigravity failed'), { code: 'gemini_server_failed' });
        return session();
      },
    });
    const { result } = setup();
    await act(async () => {
      result.current.begin({ cwd: '/work', name: 'work', agent: 'gemini', inMainCheckout: true });
    });
    const start = result.current.list[0]!;
    expect(start.retry?.label).toBe('Retry');
    await act(async () => result.current.retry(start.key));
    expect(request).toHaveBeenLastCalledWith('sessions.create', {
      startId: expect.any(String),
      cwd: '/work',
      agent: 'gemini',
      inMainCheckout: true,
      warnIfWorktreeInUse: true,
    });
    expect(result.current.list[0]?.sessionId).toBe('s1');
  });

  it('keeps the steps and the skipped wait of a start through its retries', async () => {
    const failures = [
      ['step_waits', 'Start anyway'],
      ['worktree_in_use', 'Start anyway'],
      ['worktree_failed', 'Start in the main checkout'],
    ] as const;
    let calls = 0;
    const { request } = installBridge({
      'sessions.create': () => {
        const failure = failures[calls++];
        if (failure) throw Object.assign(new Error('no start'), { code: failure[0] });
        return session();
      },
    });
    const { result } = setup();
    await act(async () => {
      result.current.begin({ cwd: '/work', name: 'Docs', projectId: 'p1', stepIds: ['docs'] });
    });
    const { key } = result.current.list[0]!;
    const steps = { cwd: '/work', projectId: 'p1', stepIds: ['docs'], startId: key };
    expect(request).toHaveBeenLastCalledWith('sessions.create', {
      ...steps,
      warnIfWorktreeInUse: true,
    });
    const sent = [
      { ...steps, ignoreWaits: true, warnIfWorktreeInUse: true },
      { ...steps, ignoreWaits: true },
      { ...steps, ignoreWaits: true, inMainCheckout: true },
    ];
    for (const [index, [, label]] of failures.entries()) {
      const start = result.current.list[0]!;
      expect(start.retry?.label).toBe(label);
      await act(async () => result.current.retry(start.key));
      expect(request).toHaveBeenLastCalledWith('sessions.create', sent[index]);
    }
    expect(result.current.list[0]?.sessionId).toBe('s1');
  });

  it('restarts an outdated server, and asks again before it interrupts conversations', async () => {
    const codes = ['gemini_server_version', 'gemini_server_busy', 'gemini_server_failed'];
    const { request } = installBridge({
      'sessions.create': () => {
        const code = codes.shift();
        if (code) throw Object.assign(new Error(code), { code });
        return session();
      },
    });
    const { result } = setup();
    await act(async () => {
      result.current.begin({ cwd: '/work', name: 'work', agent: 'gemini', inMainCheckout: true });
    });
    const { key } = result.current.list[0]!;
    for (const [label, restartServer] of [
      ['Restart server', 'idle'],
      ['Restart anyway', 'force'],
      ['Retry', 'idle'],
    ]) {
      expect(result.current.list[0]?.retry?.label).toBe(label);
      await act(async () => result.current.retry(key));
      expect(request).toHaveBeenLastCalledWith('sessions.create', {
        startId: key,
        cwd: '/work',
        agent: 'gemini',
        inMainCheckout: true,
        warnIfWorktreeInUse: true,
        restartServer,
      });
    }
    expect(result.current.list[0]?.sessionId).toBe('s1');
  });

  it('sends the same start again after a launch that failed', async () => {
    const create = vi
      .fn<() => ReturnType<typeof session>>()
      .mockImplementationOnce(() => {
        throw Object.assign(new Error('cannot open a terminal'), { code: 'launch_failed' });
      })
      .mockReturnValueOnce(session());
    const { request } = installBridge({ 'sessions.create': create });
    const { result } = setup();
    await act(async () => {
      result.current.begin({ cwd: '/work', name: 'work', inMainCheckout: true, projectId: 'p1' });
    });
    expect(result.current.list[0]).toMatchObject({
      error: 'cannot open a terminal',
      retry: { label: 'Retry' },
    });
    await act(async () => result.current.retry(result.current.list[0]!.key));
    const [first, second] = request.mock.calls.filter(([method]) => method === 'sessions.create');
    expect(second).toEqual(first);
    expect(result.current.list).toMatchObject([{ sessionId: 's1', error: null }]);
  });

  it('chooses the USB animation for one percent of starts and keeps it through a retry', async () => {
    let attempts = 0;
    installBridge({
      'sessions.create': () => {
        if (++attempts === 1)
          throw Object.assign(new Error('worktree in use'), { code: 'worktree_in_use' });
        return session();
      },
    });
    const { result } = setup();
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
    const { result } = setup();
    let key = '';
    await act(async () => {
      key = result.current.begin({
        cwd: '/work/widgets-api',
        name: 'widgets-api',
        projectId: 'p1',
      });
    });
    expect(request).toHaveBeenCalledWith('sessions.create', {
      startId: expect.any(String),
      cwd: '/work/widgets-api',
      warnIfWorktreeInUse: true,
      projectId: 'p1',
    });
    await act(async () => result.current.retry(key));
    expect(request).toHaveBeenLastCalledWith('sessions.create', {
      startId: expect.any(String),
      cwd: '/work/widgets-api',
      projectId: 'p1',
    });
    expect(result.current.list[0]?.sessionId).toBe('s9');
  });
});
