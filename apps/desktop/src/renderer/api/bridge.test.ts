import { afterEach, describe, expect, it } from 'vitest';
import { request } from './bridge.ts';

describe('request', () => {
  const original = window.sessionhub;
  afterEach(() => {
    window.sessionhub = original;
  });

  const rejectWith = (reason: unknown) => {
    window.sessionhub = {
      request: () => Promise.reject(reason),
    } as unknown as NonNullable<typeof window.sessionhub>;
  };

  it('turns the message and the code of a failed request into an error with that code', async () => {
    rejectWith({ message: 'could not create a worktree', code: 'worktree_failed' });
    await expect(request('config.get', {})).rejects.toMatchObject({
      message: 'could not create a worktree',
      code: 'worktree_failed',
    });
    await expect(request('config.get', {})).rejects.toBeInstanceOf(Error);
  });

  it('passes an error on as it is', async () => {
    const error = new Error('gone');
    rejectWith(error);
    await expect(request('config.get', {})).rejects.toBe(error);
  });
});
