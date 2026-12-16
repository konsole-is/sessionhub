import { describe, expect, it } from 'vitest';
import { SESSION_BRANCH_PREFIX, shortId } from './session-worktree-names.ts';

const id = '3f9a2c1d-7b4e-4c2a-9d1f-0a1b2c3d4e5f';

describe('shortId', () => {
  it('is the first 8 characters of the session id by default', () => {
    expect(shortId(id)).toBe('3f9a2c1d');
  });

  it('extends with the next characters of the id, without its dashes', () => {
    expect(shortId(id, 9)).toBe('3f9a2c1d7');
    expect(shortId(id, 12)).toBe('3f9a2c1d7b4e');
  });

  it('is the whole id without dashes when the length is longer than the id', () => {
    expect(shortId(id, 100)).toBe('3f9a2c1d7b4e4c2a9d1f0a1b2c3d4e5f');
  });
});

describe('SESSION_BRANCH_PREFIX', () => {
  it('is session/', () => {
    expect(SESSION_BRANCH_PREFIX).toBe('session/');
  });
});
