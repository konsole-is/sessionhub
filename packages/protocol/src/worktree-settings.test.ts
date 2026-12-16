import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { configSchema } from './config.ts';
import { resolveWorktreeSettings, sessionWorktreePath } from './worktree-settings.ts';

describe('resolveWorktreeSettings', () => {
  it('defaults apply without a worktrees object', () => {
    expect(resolveWorktreeSettings(configSchema.parse({}), '/home/u/repo')).toEqual({
      startSessionsInWorktree: true,
      path: '{repoParent}/{repo}-{id}',
      copyFiles: ['.env', '.env.*'],
      overridden: false,
    });
  });

  it('a repository override wins over the global value', () => {
    const config = configSchema.parse({
      worktrees: { repositories: { '/home/u/notes': { startSessionsInWorktree: false } } },
    });
    expect(resolveWorktreeSettings(config, '/home/u/notes')).toMatchObject({
      startSessionsInWorktree: false,
      overridden: true,
    });
    expect(resolveWorktreeSettings(config, '/home/u/shop')).toMatchObject({
      startSessionsInWorktree: true,
      overridden: false,
    });
  });

  it('repository copyFiles add to the global list', () => {
    const config = configSchema.parse({
      worktrees: { repositories: { '/home/u/shop': { copyFiles: ['apps/*/.env.local'] } } },
    });
    expect(resolveWorktreeSettings(config, '/home/u/shop')).toEqual({
      startSessionsInWorktree: true,
      path: '{repoParent}/{repo}-{id}',
      copyFiles: ['.env', '.env.*', 'apps/*/.env.local'],
      overridden: true,
    });
  });

  it('keeps every pattern in order, also one that repeats a global pattern after a negation', () => {
    const config = configSchema.parse({
      worktrees: {
        copyFiles: ['.env', '!.env'],
        repositories: { '/home/u/shop': { copyFiles: ['.env'] } },
      },
    });
    expect(resolveWorktreeSettings(config, '/home/u/shop').copyFiles).toEqual([
      '.env',
      '!.env',
      '.env',
    ]);
  });

  it('a repository without an entry follows the global value after the owner turns it off', () => {
    const config = configSchema.parse({
      worktrees: {
        startSessionsInWorktree: false,
        repositories: { '/home/u/shop': { startSessionsInWorktree: true } },
      },
    });
    expect(resolveWorktreeSettings(config, '/home/u/notes').startSessionsInWorktree).toBe(false);
    expect(resolveWorktreeSettings(config, '/home/u/shop').startSessionsInWorktree).toBe(true);
  });

  it('applies the override of a repository reached through a symlink, given its real path', () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'sessionhub-settings-')));
    const repo = join(base, 'repo');
    mkdirSync(repo);
    symlinkSync(repo, join(base, 'link'));
    const config = configSchema.parse({
      worktrees: { repositories: { [repo]: { startSessionsInWorktree: false } } },
    });
    const settings = resolveWorktreeSettings(config, realpathSync(join(base, 'link')));
    expect(settings).toMatchObject({ startSessionsInWorktree: false, overridden: true });
  });

  it('keeps the global path template, which no repository overrides', () => {
    const config = configSchema.parse({ worktrees: { path: '/work/{repo}/{id}' } });
    expect(resolveWorktreeSettings(config, '/home/u/repo').path).toBe('/work/{repo}/{id}');
  });
});

describe('sessionWorktreePath', () => {
  it('fills the default template with the parent folder, the folder name and the id', () => {
    expect(
      sessionWorktreePath('{repoParent}/{repo}-{id}', '/home/u/Documents/sessionhub', '3f9a2c1d'),
    ).toBe('/home/u/Documents/sessionhub-3f9a2c1d');
  });

  it('fills each place where a template uses a placeholder', () => {
    expect(sessionWorktreePath('{repoParent}/{repo}/{repo}-{id}-{id}', '/w/shop', 'ab12')).toBe(
      '/w/shop/shop-ab12-ab12',
    );
  });

  it('gives back a template without placeholders unchanged', () => {
    expect(sessionWorktreePath('/tmp/worktrees/fixed', '/w/shop', 'ab12')).toBe(
      '/tmp/worktrees/fixed',
    );
  });

  it('keeps a ~ in the main checkout, which it does not expand', () => {
    expect(
      sessionWorktreePath('{repoParent}/{repo}-{id}', '~/Documents/sessionhub', '3f9a2c1d'),
    ).toBe('~/Documents/sessionhub-3f9a2c1d');
  });

  it('ignores a trailing slash on the main checkout', () => {
    expect(sessionWorktreePath('{repoParent}/{repo}-{id}', '/w/shop/', 'ab12')).toBe(
      '/w/shop-ab12',
    );
  });
});
