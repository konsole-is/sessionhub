import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { defaultConfig } from '@sessionhub/protocol';
import * as gitModule from '../git/git.ts';
import { testRepo } from '../worktrees/test-repo.ts';
import { findRepositories, Launcher } from './launcher.ts';

/** Counts the git probes of folders with a .git file that run at the same time. */
const probes = vi.hoisted(() => ({ active: 0, most: 0 }));
vi.mock('../git/git.ts', async (importOriginal) => {
  const original = await importOriginal<typeof gitModule>();
  return {
    ...original,
    isSeparateMainCheckout: async (dir: string) => {
      probes.active++;
      probes.most = Math.max(probes.most, probes.active);
      try {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return await original.isSeparateMainCheckout(dir);
      } finally {
        probes.active--;
      }
    },
  };
});

function tree(): string {
  const root = mkdtempSync(join(tmpdir(), 'sessionhub-launcher-'));
  for (const dir of [
    'work/widgets-api/.git',
    'work/widgets-docs/.git',
    'work/widgets-api/nested/.git',
    'personal/notes',
    'node_modules/pkg/.git',
  ]) {
    mkdirSync(join(root, dir), { recursive: true });
  }
  return root;
}

describe('findRepositories', () => {
  it('finds repositories within the depth and does not enter one once found', async () => {
    const root = tree();
    expect((await findRepositories(root, 3)).sort()).toEqual([
      join(root, 'work/widgets-api'),
      join(root, 'work/widgets-docs'),
    ]);
  });

  it('stops at the depth limit', async () => {
    expect(await findRepositories(tree(), 1)).toEqual([]);
  });
});

describe('Launcher', () => {
  it('lists pinned folders, even when they are not repositories, and matching repositories', async () => {
    const root = tree();
    const config = { ...defaultConfig(), roots: [root], pinned: [join(root, 'personal/notes')] };
    const launcher = new Launcher(() => config);
    expect((await launcher.search('wid')).map((entry) => entry.name)).toEqual([
      'widgets-api',
      'widgets-docs',
    ]);
    expect(await launcher.search('notes')).toMatchObject([
      { kind: 'pinned', path: join(root, 'personal/notes') },
    ]);
  });

  it('completes a typed path to its folders', async () => {
    const root = tree();
    const launcher = new Launcher(() => defaultConfig());
    expect(
      (await launcher.search(join(root, 'work/widgets-a'))).map((entry) => entry.name),
    ).toEqual(['widgets-api']);
    expect((await launcher.search(join(root, 'work') + '/')).map((entry) => entry.kind)).toEqual([
      'repo',
      'repo',
    ]);
  });

  it('shortens only paths inside the home folder to ~', async () => {
    const root = tree();
    for (const name of ['HOME', 'USERPROFILE']) vi.stubEnv(name, join(root, 'work/widgets'));
    try {
      const pinned = [join(root, 'work/widgets-docs'), join(root, 'work/widgets/notes')];
      const launcher = new Launcher(() => ({ ...defaultConfig(), pinned }));
      expect((await launcher.search('')).map((entry) => entry.detail)).toEqual([
        join(root, 'work/widgets-docs'),
        join('~/notes'),
      ]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('orders entries with the same score by path, pinned ones first', async () => {
    const root = tree();
    const pinned = [join(root, 'b/notes'), join(root, 'z/notes'), join(root, 'a/notes')];
    const launcher = new Launcher(() => ({ ...defaultConfig(), roots: [root], pinned }));
    expect((await launcher.search('notes')).map((entry) => entry.path)).toEqual([
      join(root, 'a/notes'),
      join(root, 'b/notes'),
      join(root, 'z/notes'),
    ]);
  });
});

describe('Launcher.repositories', () => {
  it('shortens the parent label under home and keeps the checkout path for settings', async () => {
    const home = tree();
    for (const name of ['HOME', 'USERPROFILE']) vi.stubEnv(name, home);
    try {
      const current = defaultConfig();
      const path = join(home, 'work', 'missing');
      const launcher = new Launcher(() => ({
        ...current,
        roots: [],
        worktrees: {
          ...current.worktrees,
          repositories: { [path]: { startSessionsInWorktree: false } },
        },
      }));
      expect(await launcher.settingsRepositories()).toEqual([
        { name: 'missing', path, found: false, parentLabel: join('~', 'work') },
      ]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('reports local only when Git confirms there are no remotes', async () => {
    const { home, dir } = testRepo();
    mkdirSync(join(home, 'broken', '.git'), { recursive: true });
    const launcher = new Launcher(() => ({ ...defaultConfig(), roots: [home] }));
    expect(await launcher.settingsRepositories()).toEqual([
      { name: 'broken', path: join(home, 'broken'), found: true, parentLabel: expect.any(String) },
      {
        name: 'widgets',
        path: dir,
        found: true,
        provider: 'local',
        parentLabel: expect.any(String),
      },
    ]);
  });

  it('limits concurrent Git calls across overlapping settings scans', async () => {
    const launcher = new Launcher(defaultConfig);
    vi.spyOn(launcher, 'repositories').mockResolvedValue(
      Array.from({ length: 20 }, (_, i) => ({ name: String(i), path: String(i), found: true })),
    );
    let active = 0;
    let peak = 0;
    const remote = vi.spyOn(gitModule, 'tryGit').mockImplementation(async () => {
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      return '';
    });
    try {
      await Promise.all([launcher.settingsRepositories(), launcher.settingsRepositories()]);
      expect(peak).toBeGreaterThan(0);
      expect(peak).toBeLessThanOrEqual(16);
      expect(remote).toHaveBeenCalledTimes(20);
      await launcher.settingsRepositories();
      expect(remote).toHaveBeenCalledTimes(40);
    } finally {
      remote.mockRestore();
    }
  });

  it.each([
    ['ssh://git@ssh.github.com:443/team/widgets.git', 'github'],
    ['ssh://git@altssh.gitlab.com:443/team/widgets.git', 'gitlab'],
    ['ssh://git@altssh.bitbucket.org:443/team/widgets.git', 'bitbucket'],
    ['ssh://git@github.com:22/team/widgets.git', 'github'],
    ['https://GitHub.com/team/widgets.git', 'github'],
    ['gitlab.com:team/widgets.git', 'gitlab'],
    ['https://gitlab.com/team/tools/widgets.git', 'gitlab'],
    ['git@gitlab.com:team/widgets.git', 'gitlab'],
    ['ssh://git@bitbucket.org/workspace/widgets.git', 'bitbucket'],
    ['https://bitbucket.org/workspace/widgets', 'bitbucket'],
    ['https://gitlab.com.example.com/team/widgets', 'other'],
  ])('identifies the provider of %s without contacting it', async (url, provider) => {
    const { home, dir, git } = testRepo();
    git(dir, 'remote', 'add', 'origin', url);
    const launcher = new Launcher(() => ({ ...defaultConfig(), roots: [home] }));
    expect((await launcher.settingsRepositories())[0]?.provider).toBe(provider);
  });

  it('recognizes a named GitHub remote and prefers origin without exposing URLs', async () => {
    const { home, dir, git } = testRepo();
    const launcher = new Launcher(() => ({ ...defaultConfig(), roots: [home] }));
    git(dir, 'remote', 'add', 'backup', 'git@github.com:org/widgets.git');
    expect((await launcher.settingsRepositories())[0]?.provider).toBe('github');
    git(dir, 'remote', 'add', 'origin', 'https://owner:secret@example.com/widgets.git');
    expect(await launcher.settingsRepositories()).toEqual([
      {
        name: 'widgets',
        path: dir,
        found: true,
        provider: 'other',
        parentLabel: expect.any(String),
      },
    ]);
  });

  it('repositories lists main checkouts and leaves out linked worktrees', async () => {
    const { home, dir, git } = testRepo();
    git(dir, 'worktree', 'add', '-q', '-b', 'side', join(home, 'widgets-side'));
    const launcher = new Launcher(() => ({ ...defaultConfig(), roots: [home] }));
    expect(await launcher.repositories()).toEqual([{ name: 'widgets', path: dir, found: true }]);
  });

  it('repositories gives the real path of a main checkout that the scan finds through a link', async () => {
    const { home, dir } = testRepo();
    const link = join(mkdtempSync(join(tmpdir(), 'sessionhub-launcher-')), 'linked');
    symlinkSync(home, link);
    const launcher = new Launcher(() => ({ ...defaultConfig(), roots: [link] }));
    expect(await launcher.repositories()).toEqual([{ name: 'widgets', path: dir, found: true }]);
  });

  it('repositories keeps an overridden repository the scan no longer finds', async () => {
    const { home, dir } = testRepo();
    const gone = join(home, 'notes');
    const config = defaultConfig();
    const worktrees = {
      ...config.worktrees,
      repositories: {
        [gone]: { startSessionsInWorktree: false },
        [dir]: { copyFiles: ['apps/*/.env.local'] },
      },
    };
    const launcher = new Launcher(() => ({ ...config, roots: [home], worktrees }));
    expect(await launcher.repositories()).toEqual([
      { name: 'notes', path: gone, found: false },
      { name: 'widgets', path: dir, found: true },
    ]);
  });

  it('repositories lists a main checkout whose git folder is elsewhere', async () => {
    const { home, git } = testRepo();
    const dir = join(home, 'shop');
    git(home, 'init', '-q', '-b', 'main', '--separate-git-dir', join(home, 'shop.git'), dir);
    const launcher = new Launcher(() => ({ ...defaultConfig(), roots: [home] }));
    expect((await launcher.repositories()).map((row) => row.path)).toEqual([
      dir,
      join(home, 'widgets'),
    ]);
  });

  it('repositories leaves out a submodule', async () => {
    const { home, dir, git } = testRepo();
    const root = join(home, 'inside');
    mkdirSync(root);
    git(dir, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', dir, 'vendor/self');
    // The scan skips a folder called vendor, so the link has another name.
    symlinkSync(join(dir, 'vendor'), join(root, 'deps'));
    const launcher = new Launcher(() => ({ ...defaultConfig(), roots: [root] }));
    expect((await launcher.search('self')).map((entry) => entry.path)).toEqual([
      join(root, 'deps/self'),
    ]);
    expect(await launcher.repositories()).toEqual([]);
  });

  it('repositories runs at most 16 git probes at a time', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sessionhub-launcher-'));
    for (let index = 0; index < 40; index++) {
      mkdirSync(join(root, `linked-${index}`));
      writeFileSync(join(root, `linked-${index}`, '.git'), 'gitdir: /nowhere\n');
    }
    probes.most = 0;
    const launcher = new Launcher(() => ({ ...defaultConfig(), roots: [root] }));
    expect(await launcher.repositories()).toEqual([]);
    expect(probes.most).toBeGreaterThan(1);
    expect(probes.most).toBeLessThanOrEqual(16);
  });
});
