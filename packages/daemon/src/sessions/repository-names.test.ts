import { describe, expect, it, vi } from 'vitest';
import { RepositoryNames } from './repository-names.ts';

describe('RepositoryNames', () => {
  it('looks a folder up once, and reports when the names are known', async () => {
    const lookup = vi.fn(async () => ({
      main: '/home/test/widgets-api',
      worktree: '/home/test/widgets-api/.claude/worktrees/fix-restore',
    }));
    const onFound = vi.fn();
    const names = new RepositoryNames(onFound, lookup);
    const cwd = '/home/test/widgets-api/.claude/worktrees/fix-restore';
    expect(names.get(cwd)).toBeUndefined();
    expect(names.get(cwd)).toBeUndefined();
    await vi.waitFor(() => expect(onFound).toHaveBeenCalledTimes(1));
    expect(names.get(cwd)).toEqual({ name: 'widgets-api', worktree: 'fix-restore' });
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('knows a folder outside a repository, also when the lookup fails', async () => {
    const onFound = vi.fn();
    const names = new RepositoryNames(onFound, async () => {
      throw new Error('git is missing');
    });
    names.get('/home/test/notes');
    await vi.waitFor(() => expect(onFound).toHaveBeenCalled());
    expect(names.get('/home/test/notes')).toBeNull();
  });

  it('gives the path of the main checkout, and names the folder when it is known', async () => {
    const lookup = vi.fn(async () => ({
      main: '/home/test/widgets-api',
      worktree: '/home/test/widgets-api-fix',
    }));
    const onFound = vi.fn();
    const names = new RepositoryNames(onFound, lookup);
    const cwd = '/home/test/widgets-api-fix';
    expect(names.mainCheckout(cwd)).toBeUndefined();
    expect(names.get(cwd)).toBeUndefined();
    await vi.waitFor(() => expect(onFound).toHaveBeenCalledWith(cwd));
    expect(names.mainCheckout(cwd)).toBe('/home/test/widgets-api');
    expect(lookup).toHaveBeenCalledTimes(1);
  });
});
