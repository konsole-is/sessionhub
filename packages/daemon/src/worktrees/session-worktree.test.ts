import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { slashed, windowsLacks } from '../../../../test/platform.ts';
import type { RepositoryWorktreeSettings } from '@sessionhub/protocol';
import type { WorktreePreparer } from '../agents/worktree-preparers.ts';
import * as gitCommands from '../git/git.ts';
import { prepareIgnoredFiles } from './copy-ignored-files.ts';
import { worktreeMaker } from './git-worktrees.ts';
import { MARKER_FILE } from './hooks.ts';
import {
  captureCheckout,
  captureCheckoutForRemoval,
  createSessionWorktree,
  rollBackSessionWorktree,
  sessionMarker,
  sessionMarkerFile,
  writeSessionMarker,
} from './session-worktree.ts';
import { gitTestEnv, gitThatCannotListConfig, testRepo } from './test-repo.ts';

vi.mock(import('node:fs'), async (original) => ({ ...(await original()) }));

const sessionId = '3f9a2c1d-7b4e-4c2a-9d1f-0a1b2c3d4e5f';

const settings = (patch: Partial<RepositoryWorktreeSettings> = {}): RepositoryWorktreeSettings => ({
  startSessionsInWorktree: true,
  path: '{repoParent}/{repo}-{id}',
  copyFiles: ['.env', '.env.*'],
  overridden: false,
  ...patch,
});

type Repo = ReturnType<typeof testRepo>;

const create = (repo: Repo, patch: Partial<Parameters<typeof createSessionWorktree>[0]> = {}) =>
  createSessionWorktree({
    sessionId,
    startFolder: repo.dir,
    mainCheckout: repo.dir,
    settings: settings(),
    agent: 'fake',
    configDir: null,
    ...patch,
  });

/** Commits the files to the repository, also when git ignores them. */
function commit(repo: Repo, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(repo.dir, path)), { recursive: true });
    writeFileSync(join(repo.dir, path), content);
  }
  repo.git(repo.dir, 'add', '-f', ...Object.keys(files));
  repo.git(repo.dir, 'commit', '-q', '-m', 'files');
}

/**
 * Adds a bare repository as `origin` of the main checkout, whose main has one commit more
 * than the main checkout has fetched. Returns that commit.
 */
function addOrigin(repo: Repo): string {
  const origin = join(repo.home, 'origin.git');
  repo.git(repo.home, 'clone', '-q', '--bare', repo.dir, origin);
  repo.git(repo.dir, 'remote', 'add', 'origin', origin);
  repo.git(repo.dir, 'fetch', '-q', 'origin');
  repo.git(repo.dir, 'remote', 'set-head', 'origin', 'main');
  const other = join(repo.home, 'other');
  repo.git(repo.home, 'clone', '-q', origin, other);
  writeFileSync(join(other, 'later.txt'), 'later\n');
  repo.git(other, 'add', '.');
  repo.git(other, 'commit', '-q', '-m', 'later');
  repo.git(other, 'push', '-q', 'origin', 'main');
  return repo.git(other, 'rev-parse', 'HEAD');
}

const failsWith = (code: string) => expect.objectContaining({ code });

describe('createSessionWorktree', () => {
  it('recovers a locked registration when worktree add reports failure after creating it', async () => {
    const repo = testRepo();
    const git = gitCommands.git;
    const spy = vi.spyOn(gitCommands, 'git').mockImplementation(async (cwd, args, ...rest) => {
      const result = await git(cwd, args, ...rest);
      if (args[0] === 'worktree' && args[1] === 'add') throw new Error('registration timed out');
      return result;
    });
    try {
      await expect(create(repo)).rejects.toEqual(failsWith('worktree_failed'));
    } finally {
      spy.mockRestore();
    }
    expect(existsSync(join(repo.home, 'widgets-3f9a2c1d'))).toBe(false);
    expect(repo.git(repo.dir, 'worktree', 'list', '--porcelain')).toContain('prunable');
    expect(repo.git(repo.dir, 'branch', '--list', 'session/*', '--format=%(refname:short)')).toBe(
      'session/3f9a2c1d',
    );
  });

  it.each(['write failure', 'new lock', 'new owner'])(
    'releases only its registration lock after a marker failure (%s)',
    async (failure) => {
      const repo = testRepo();
      const fs = await import('node:fs');
      const path = join(repo.home, 'widgets-3f9a2c1d');
      const link = vi.spyOn(fs, 'linkSync').mockImplementationOnce((_, marker) => {
        const gitDir = dirname(String(marker));
        if (failure === 'new lock') writeFileSync(join(gitDir, 'locked'), 'another lock\n');
        if (failure === 'new owner') writeFileSync(marker, 'another owner\n');
        throw new Error('marker publication failed');
      });
      try {
        await expect(create(repo)).rejects.toEqual(failsWith('worktree_failed'));
      } finally {
        link.mockRestore();
      }
      const list = repo.git(repo.dir, 'worktree', 'list', '--porcelain');
      expect(list).not.toContain('locked sessionhub registration');
      if (failure === 'new lock') expect(list).toContain('locked another lock');
      if (failure === 'new owner') expect(await sessionMarker(path)).toBe('another owner');
      if (failure === 'write failure') expect(existsSync(path)).toBe(false);
    },
  );

  it('blocks a competing staged deletion while populating the checkout', async () => {
    const repo = testRepo();
    const git = gitCommands.git;
    let failure = '';
    const spy = vi.spyOn(gitCommands, 'git').mockImplementation(async (cwd, args, ...rest) => {
      if (args[0] === 'checkout-index') {
        failure = spawnSync('git', ['read-tree', '--empty'], {
          cwd,
          env: gitTestEnv,
          encoding: 'utf8',
        }).stderr;
      }
      return git(cwd, args, ...rest);
    });
    try {
      const { cwd } = await create(repo);
      expect(readFileSync(join(cwd, 'base.txt'), 'utf8')).toBe('base\n');
      expect(failure).toContain('index.lock');
      expect(repo.git(cwd, 'status', '--porcelain')).toBe('');
      repo.git(cwd, 'update-index', '--force-remove', 'base.txt');
    } finally {
      spy.mockRestore();
    }
  });

  it.each(['staged change', 'index lock'])(
    'preserves a competing %s during initial index creation',
    async (kind) => {
      const repo = testRepo();
      const git = gitCommands.git;
      let path = '';
      let lock = '';
      const spy = vi.spyOn(gitCommands, 'git').mockImplementation(async (cwd, args, ...rest) => {
        if (args[0] === 'read-tree') {
          path = cwd;
          lock = join(repo.git(path, 'rev-parse', '--absolute-git-dir'), 'index.lock');
          if (kind === 'index lock') writeFileSync(lock, 'other writer', { flag: 'wx' });
          else {
            const file = join(path, 'base.txt');
            writeFileSync(file, 'staged only\n');
            repo.git(path, 'add', 'base.txt');
            unlinkSync(file);
          }
        }
        return git(cwd, args, ...rest);
      });
      try {
        await expect(create(repo)).rejects.toMatchObject({ code: 'worktree_failed' });
      } finally {
        spy.mockRestore();
      }
      if (kind === 'index lock') expect(readFileSync(lock, 'utf8')).toBe('other writer');
      else {
        expect(repo.git(path, 'show', ':base.txt')).toBe('staged only');
        expect(existsSync(lock)).toBe(false);
      }
    },
  );

  it('resolves the branch of a reftable checkout and detects a later switch', async ({ skip }) => {
    const repo = testRepo();
    const dir = join(repo.home, 'tables');
    const help = spawnSync('git', ['init', '-h'], { encoding: 'utf8' });
    if (!(help.stdout + help.stderr).includes('--ref-format')) skip('Git lacks reftable support');
    repo.git(repo.home, 'init', '-q', '--ref-format=reftable', '-b', 'main', dir);
    const tables = { ...repo, dir };
    commit(tables, { 'file.txt': 'base\n' });
    const { checkout } = await create(tables);
    expect(checkout.unchanged()).toBe(true);
    expect(repo.git(checkout.path, 'symbolic-ref', 'HEAD')).toBe('refs/heads/' + checkout.branch);
    expect(readFileSync(join(checkout.path, 'file.txt'), 'utf8')).toBe('base\n');
    repo.git(checkout.path, 'switch', '-q', '-c', 'other');
    expect(checkout.unchanged()).toBe(false);
  });

  it.for(['packed', 'reftable'])(
    'rejects removal if a branch stored in %s refs advances without changing files',
    async (format, { skip }) => {
      const repo = testRepo();
      if (format === 'reftable') {
        const help = spawnSync('git', ['init', '-h'], { encoding: 'utf8' });
        if (!(help.stdout + help.stderr).includes('--ref-format'))
          skip('Git lacks reftable support');
        repo.dir = join(repo.home, 'tables');
        repo.git(repo.home, 'init', '-q', '--ref-format=reftable', '-b', 'main', repo.dir);
        commit(repo, { 'file.txt': 'base\n' });
      }
      const { checkout } = await create(repo);
      if (format === 'packed') repo.git(repo.dir, 'pack-refs', '--all');
      const removal = captureCheckoutForRemoval(checkout.path, checkout.branch);
      expect(removal.unchanged()).toBe(true);
      repo.git(checkout.path, 'commit', '-q', '--allow-empty', '-m', 'local work');
      expect(removal.unchanged()).toBe(false);
    },
  );

  it('refuses removal when the branch reference becomes unreadable', async () => {
    const repo = testRepo();
    const { checkout } = await create(repo);
    const removal = captureCheckoutForRemoval(checkout.path, checkout.branch);
    const ref = join(repo.dir, '.git', 'refs', 'heads', checkout.branch);
    unlinkSync(ref);
    mkdirSync(ref);
    expect(removal.unchanged()).toBe(false);
  });

  it('creates its marker when the filesystem cannot make hard links', async () => {
    const repo = testRepo();
    const fs = await import('node:fs');
    const spy = vi.spyOn(fs, 'linkSync').mockImplementation(() => {
      throw Object.assign(new Error('unsupported'), { code: 'ENOTSUP' });
    });
    try {
      const { checkout } = await create(repo);
      expect(await sessionMarker(checkout.path)).toBe(sessionId);
      const marker = (await sessionMarkerFile(checkout.path))!;
      expect(marker.replace(null, 'other')).toBe(false);
      expect(marker.read()).toBe(sessionId);
      expect(marker.replace(sessionId, 'next')).toBe(true);
      expect(await worktreeMaker(checkout.path)).toBe('next');
    } finally {
      spy.mockRestore();
    }
  });

  it('retries a failed marker publication without hard links', async () => {
    const repo = testRepo();
    const path = join(repo.home, 'manual');
    repo.git(repo.dir, 'worktree', 'add', '-q', '-b', 'manual', path);
    const file = join(repo.git(path, 'rev-parse', '--absolute-git-dir'), MARKER_FILE);
    const marker = (await sessionMarkerFile(path))!;
    const fs = await import('node:fs');
    const link = vi.spyOn(fs, 'linkSync').mockImplementation(() => {
      throw Object.assign(new Error('unsupported'), { code: 'ENOTSUP' });
    });
    const write = fs.writeFileSync;
    const failed = vi.spyOn(fs, 'writeFileSync').mockImplementation((target, ...rest) => {
      if (target !== file) return write(target, ...rest);
      write(target, 'partial');
      throw new Error('disk full');
    });
    const rename = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
      throw new Error('disk full');
    });
    try {
      expect(marker.replace(null, sessionId)).toBe(false);
      expect(existsSync(file)).toBe(false);
      failed.mockRestore();
      rename.mockRestore();
      expect(marker.replace(null, sessionId)).toBe(true);
      expect(marker.read()).toBe(sessionId);
    } finally {
      failed.mockRestore();
      rename.mockRestore();
      link.mockRestore();
    }
  });

  it('checks the owner again inside the deferred trust write', async () => {
    const repo = testRepo();
    const trust = vi.fn<WorktreePreparer['trust']>(async (_, path, _config, mayTrust) => {
      await writeSessionMarker(path, 'new-owner');
      expect(mayTrust?.()).toBe(false);
    });
    const worktree = await create(repo, { preparerFor: () => ({ trust, extraCopyFiles: [] }) });
    expect(await worktree.trust()).toBeNull();
    expect(trust).toHaveBeenCalledOnce();
  });

  it('preserves a file saved at a tracked path during registration', async () => {
    const repo = testRepo();
    const folder = join(repo.home, 'widgets-3f9a2c1d');
    const file = join(folder, 'base.txt');
    const git = gitCommands.git;
    const spy = vi.spyOn(gitCommands, 'git').mockImplementation(async (cwd, args, ...rest) => {
      const result = await git(cwd, args, ...rest);
      if (args[1] === 'add') writeFileSync(file, 'local notes\n');
      return result;
    });
    try {
      await expect(create(repo)).rejects.toEqual(failsWith('worktree_failed'));
      expect(readFileSync(file, 'utf8')).toBe('local notes\n');
      expect(repo.git(folder, 'branch', '--show-current')).toBe('session/3f9a2c1d');
    } finally {
      spy.mockRestore();
    }
  });

  it.each(['worktree', 'read-tree', 'checkout-index'])(
    'refuses a session branch that advances during %s',
    async (step) => {
      const repo = testRepo();
      const base = repo.git(repo.dir, 'rev-parse', 'HEAD');
      commit(repo, { 'base.txt': 'new tip\n' });
      const tip = repo.git(repo.dir, 'rev-parse', 'HEAD');
      const branch = 'refs/heads/session/3f9a2c1d';
      const folder = join(repo.home, 'widgets-3f9a2c1d');
      const git = gitCommands.git;
      const spy = vi.spyOn(gitCommands, 'git').mockImplementation(async (cwd, args, ...rest) => {
        const result = await git(cwd, args, ...rest);
        if (args[0] === step && (step !== 'worktree' || args[1] === 'add'))
          repo.git(repo.dir, 'update-ref', branch, tip, base);
        return result;
      });
      try {
        await expect(create(repo, { startAt: base })).rejects.toEqual(failsWith('worktree_failed'));
      } finally {
        spy.mockRestore();
      }
      expect(repo.git(repo.dir, 'rev-parse', branch)).toBe(tip);
      expect(repo.git(folder, 'rev-parse', 'HEAD')).toBe(tip);
      if (step !== 'checkout-index') {
        const gitDir = repo.git(folder, 'rev-parse', '--absolute-git-dir');
        expect(existsSync(join(gitDir, 'index'))).toBe(false);
        expect(existsSync(join(folder, 'base.txt'))).toBe(false);
      }
    },
  );

  it.each(['--sparse-index', '--no-sparse-index'])(
    'respects sparse checkout rules with %s',
    async (mode) => {
      const repo = testRepo();
      commit(repo, { 'inside/a.txt': 'included\n', 'outside/b.txt': 'excluded\n' });
      repo.git(repo.dir, 'sparse-checkout', 'set', '--cone', mode, 'inside');
      const { cwd } = await create(repo);
      expect(readFileSync(join(cwd, 'inside/a.txt'), 'utf8')).toBe('included\n');
      expect(existsSync(join(cwd, 'outside/b.txt'))).toBe(false);
      expect(repo.git(cwd, 'ls-files', '-t', '--', 'outside/b.txt')).toBe('S outside/b.txt');
      expect(repo.git(cwd, 'status', '--porcelain')).toBe('');
    },
  );

  it('creates <repo>-<id> on session/<id> from origin/<default branch>, without upstream', async () => {
    const repo = testRepo();
    const remoteTip = addOrigin(repo);
    const result = await create(repo);
    const folder = join(repo.home, 'widgets-3f9a2c1d');
    expect(result.created).toEqual({
      path: folder,
      branch: 'session/3f9a2c1d',
      baseCommit: remoteTip,
      baseRef: 'origin/main',
      mainCheckout: repo.dir,
    });
    expect(result.cwd).toBe(folder);
    expect(result.baseNote).toContain('origin/main');
    expect(repo.git(folder, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('session/3f9a2c1d');
    expect(repo.git(folder, 'rev-parse', 'HEAD')).toBe(remoteTip);
    expect(() =>
      execFileSync('git', ['rev-parse', '--abbrev-ref', '@{u}'], {
        cwd: folder,
        env: gitTestEnv,
        stdio: 'ignore',
      }),
    ).toThrow();
  });

  it('writes the session marker into the private git folder of the worktree', async () => {
    const repo = testRepo();
    await create(repo);
    expect(
      readFileSync(join(repo.dir, '.git/worktrees/widgets-3f9a2c1d', MARKER_FILE), 'utf8').trim(),
    ).toBe(sessionId);
  });

  it('falls back to the local default branch when the fetch fails', async () => {
    const repo = testRepo();
    repo.git(repo.dir, 'remote', 'add', 'origin', join(repo.home, 'nowhere.git'));
    const main = repo.git(repo.dir, 'rev-parse', 'main');
    repo.git(repo.dir, 'checkout', '-q', '-b', 'feature');
    commit(repo, { 'feature.txt': 'feature\n' });
    const result = await create(repo);
    expect(result.created.baseRef).toBe('main');
    expect(result.created.baseCommit).toBe(main);
    expect(result.baseNote).toMatch(/\bmain\b/);
  });

  it('starts at the given commit without a fetch, also one that no branch holds', async () => {
    const repo = testRepo();
    repo.git(repo.dir, 'remote', 'add', 'origin', join(repo.home, 'nowhere.git'));
    repo.git(repo.dir, 'checkout', '-q', '--detach');
    commit(repo, { 'review.txt': 'review\n' });
    const head = repo.git(repo.dir, 'rev-parse', 'HEAD');
    repo.git(repo.dir, 'checkout', '-q', 'main');
    const result = await create(repo, { startAt: head });
    expect(result.created).toMatchObject({
      branch: 'session/3f9a2c1d',
      baseCommit: head,
      baseRef: head,
    });
    expect(repo.git(result.created.path, 'rev-parse', 'HEAD')).toBe(head);
    expect(readFileSync(join(result.created.path, 'review.txt'), 'utf8')).toBe('review\n');
  });

  it('falls back to HEAD of the main checkout without origin and without main', async () => {
    const repo = testRepo();
    repo.git(repo.dir, 'branch', '-m', 'main', 'trunk');
    const head = repo.git(repo.dir, 'rev-parse', 'HEAD');
    const result = await create(repo);
    expect(result.created.baseRef).toBe('HEAD');
    expect(result.created.baseCommit).toBe(head);
    expect(result.baseNote).toContain('HEAD');
  });

  it('extends the id when the folder exists', async () => {
    const repo = testRepo();
    mkdirSync(join(repo.home, 'widgets-3f9a2c1d'));
    const result = await create(repo);
    expect(result.created.path).toBe(join(repo.home, 'widgets-3f9a2c1d7'));
    expect(result.created.branch).toBe('session/3f9a2c1d7');
  });

  it('extends the id when the branch exists', async () => {
    const repo = testRepo();
    repo.git(repo.dir, 'branch', 'session/3f9a2c1d');
    const result = await create(repo);
    expect(result.created.path).toBe(join(repo.home, 'widgets-3f9a2c1d7'));
    expect(result.created.branch).toBe('session/3f9a2c1d7');
  });

  it('gives two sessions started at once, with ids that share 8 characters, different worktrees', async () => {
    const repo = testRepo();
    const [first, second] = await Promise.all([
      create(repo, { sessionId: '3f9a2c1d-7b4e-4c2a-9d1f-0a1b2c3d4e5f' }),
      create(repo, { sessionId: '3f9a2c1d-8b4e-4c2a-9d1f-0a1b2c3d4e5f' }),
    ]);
    expect(first.created.path).not.toBe(second.created.path);
    expect(first.created.branch).not.toBe(second.created.branch);
    expect(existsSync(first.created.path)).toBe(true);
    expect(existsSync(second.created.path)).toBe(true);
  });

  it('gives two repositories whose templates name one folder different worktrees', async () => {
    const one = testRepo('one');
    const two = testRepo('two');
    const shared = join(one.home, 'shared');
    mkdirSync(shared);
    const sameFolder = settings({ path: `${shared}/session-{id}` });
    const [first, second] = await Promise.all([
      create(one, { mainCheckout: one.dir, startFolder: one.dir, settings: sameFolder }),
      create(two, {
        sessionId: '3f9a2c1d-8b4e-4c2a-9d1f-0a1b2c3d4e5f',
        mainCheckout: two.dir,
        startFolder: two.dir,
        settings: sameFolder,
      }),
    ]);
    expect(first.created.path).not.toBe(second.created.path);
    expect(one.git(first.created.path, 'rev-parse', '--show-toplevel')).toBe(
      slashed(first.created.path),
    );
    expect(two.git(second.created.path, 'rev-parse', '--show-toplevel')).toBe(
      slashed(second.created.path),
    );
  });

  it('copies the ignored files that match the patterns and keeps their mode', async () => {
    const repo = testRepo();
    commit(repo, {
      '.gitignore': '.env*\n*.log\napps/*/.env.local\n',
      'apps/web/index.ts': 'export {};\n',
    });
    writeFileSync(join(repo.dir, '.env'), 'SECRET=1\n');
    chmodSync(join(repo.dir, '.env'), 0o600);
    writeFileSync(join(repo.dir, 'apps/web/.env.local'), 'LOCAL=1\n');
    writeFileSync(join(repo.dir, 'debug.log'), 'log\n');
    writeFileSync(join(repo.dir, 'notes.txt'), 'not ignored\n');
    const result = await create(repo, {
      settings: settings({ copyFiles: ['.env', '.env.*', 'apps/*/.env.local'] }),
    });
    const folder = result.created.path;
    expect([...result.copied].sort()).toEqual(['.env', 'apps/web/.env.local']);
    expect(readFileSync(join(folder, '.env'), 'utf8')).toBe('SECRET=1\n');
    if (!windowsLacks('file modes'))
      expect(statSync(join(folder, '.env')).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(folder, 'apps/web/.env.local'), 'utf8')).toBe('LOCAL=1\n');
    expect(existsSync(join(folder, 'debug.log'))).toBe(false);
    expect(existsSync(join(folder, 'notes.txt'))).toBe(false);
  });

  it('copies a file of an ignored folder that a pattern names, with its folder', async () => {
    const repo = testRepo();
    commit(repo, { '.gitignore': 'config/\n' });
    mkdirSync(join(repo.dir, 'config'));
    writeFileSync(join(repo.dir, 'config/.env'), 'A=1\n');
    writeFileSync(join(repo.dir, 'config/other'), 'B=1\n');
    const result = await create(repo, { settings: settings({ copyFiles: ['config/.env'] }) });
    expect(result.copied).toEqual(['config/.env']);
    expect(readFileSync(join(result.created.path, 'config/.env'), 'utf8')).toBe('A=1\n');
  });

  it('does not look into an ignored folder for a pattern without a slash', async () => {
    const repo = testRepo();
    commit(repo, { '.gitignore': 'node_modules/\n.env\n' });
    mkdirSync(join(repo.dir, 'node_modules/pkg'), { recursive: true });
    writeFileSync(join(repo.dir, 'node_modules/pkg/.env'), 'A=1\n');
    writeFileSync(join(repo.dir, '.env'), 'B=1\n');
    const result = await create(repo);
    expect(result.copied).toEqual(['.env']);
  });

  it('lets the last matching pattern decide, a negation included', async () => {
    const repo = testRepo();
    commit(repo, { '.gitignore': '.env*\n' });
    writeFileSync(join(repo.dir, '.env.development'), 'D=1\n');
    writeFileSync(join(repo.dir, '.env.production'), 'P=1\n');
    const negated = await create(repo, {
      settings: settings({ copyFiles: ['.env.*', '!.env.production'] }),
    });
    expect(negated.copied).toEqual(['.env.development']);
    const reincluded = await create(repo, {
      sessionId: '4f9a2c1d-7b4e-4c2a-9d1f-0a1b2c3d4e5f',
      settings: settings({ copyFiles: ['!.env.production', '.env.*'] }),
    });
    expect([...reincluded.copied].sort()).toEqual(['.env.development', '.env.production']);
  });

  it('never overwrites a file that exists in the worktree', async () => {
    const repo = testRepo();
    commit(repo, { '.gitignore': '.env*\n', '.env.defaults': 'committed\n' });
    // The file stays in HEAD, the base, but is untracked and ignored in the main checkout.
    repo.git(repo.dir, 'rm', '-q', '--cached', '.env.defaults');
    writeFileSync(join(repo.dir, '.env.defaults'), 'local\n');
    const result = await create(repo);
    expect(result.copied).toEqual([]);
    expect(readFileSync(join(result.created.path, '.env.defaults'), 'utf8')).toBe('committed\n');
  });

  it('copies a symlinked .env as a symlink with the same target', async () => {
    const repo = testRepo();
    commit(repo, { '.gitignore': '.env\n' });
    mkdirSync(join(repo.home, 'secrets'));
    writeFileSync(join(repo.home, 'secrets/.env'), 'S=1\n');
    symlinkSync('../secrets/.env', join(repo.dir, '.env'));
    const result = await create(repo);
    const copy = join(result.created.path, '.env');
    expect(lstatSync(copy).isSymbolicLink()).toBe(true);
    expect(readlinkSync(copy)).toBe(join('../secrets/.env'));
  });

  it('starts in the same subfolder of the worktree', async () => {
    const repo = testRepo();
    commit(repo, { 'apps/web/index.ts': 'export {};\n' });
    const result = await create(repo, { startFolder: join(repo.dir, 'apps/web') });
    expect(result.cwd).toBe(join(result.created.path, 'apps/web'));
  });

  it('starts at the root of the worktree when the subfolder does not exist on the base', async () => {
    const repo = testRepo();
    mkdirSync(join(repo.dir, 'scratch'));
    const result = await create(repo, { startFolder: join(repo.dir, 'scratch') });
    expect(result.cwd).toBe(result.created.path);
  });

  it('works in a repository whose path holds spaces and non-ASCII characters', async () => {
    const repo = testRepo('my repo ö');
    commit(repo, { '.gitignore': '.env\n' });
    writeFileSync(join(repo.dir, '.env'), 'A=1\n');
    const result = await create(repo);
    expect(result.created.path).toBe(join(repo.home, 'my repo ö-3f9a2c1d'));
    expect(result.copied).toEqual(['.env']);
    expect(repo.git(result.created.path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(
      'session/3f9a2c1d',
    );
  });

  it('refuses with worktree_failed and leaves nothing behind in a repository without commits', async () => {
    const repo = testRepo();
    const empty = join(repo.home, 'empty');
    repo.git(repo.home, 'init', '-q', '-b', 'main', empty);
    await expect(create(repo, { startFolder: empty, mainCheckout: empty })).rejects.toEqual(
      failsWith('worktree_failed'),
    );
    expect(existsSync(join(repo.home, 'empty-3f9a2c1d'))).toBe(false);
    expect(repo.git(empty, 'branch', '--list', 'session/*')).toBe('');
  });

  it('refuses with worktree_failed for a folder template that is not absolute', async () => {
    const repo = testRepo();
    await expect(
      create(repo, { settings: settings({ path: 'worktrees/{repo}-{id}' }) }),
    ).rejects.toEqual(failsWith('worktree_failed'));
  });

  it('copies extra files immediately and defers trust until admission', async () => {
    const repo = testRepo();
    commit(repo, { '.gitignore': '.tool/\n' });
    mkdirSync(join(repo.dir, '.tool'));
    writeFileSync(join(repo.dir, '.tool/settings.local.json'), '{}\n');
    writeFileSync(join(repo.dir, '.tool/cache.bin'), 'x');
    const calls: unknown[][] = [];
    const preparer: WorktreePreparer = {
      extraCopyFiles: ['.tool/settings.local.json'],
      trust: async (...args) => void calls.push(args),
    };
    const result = await create(repo, {
      agent: 'tool',
      configDir: '/config/tool',
      preparerFor: (agent) => (agent === 'tool' ? preparer : null),
    });
    expect(result.copied).toEqual(['.tool/settings.local.json']);
    expect(calls).toEqual([]);
    const afterWait = async () => true;
    expect(await result.trust(undefined, afterWait)).toBeNull();
    expect(calls).toEqual([
      [repo.dir, result.created.path, '/config/tool', expect.any(Function), afterWait],
    ]);
  });

  it('lets no preparer trust a worktree for untrusted code', async () => {
    const repo = testRepo();
    const calls: unknown[][] = [];
    const preparer: WorktreePreparer = {
      extraCopyFiles: [],
      trust: async (...args) => void calls.push(args),
    };
    const result = await create(repo, { untrustedCode: true, preparerFor: () => preparer });
    expect(await result.trust()).toBeNull();
    expect(calls).toEqual([]);
    expect(result.created.untrustedCode).toBe(true);
    expect((await create(testRepo())).created.untrustedCode).toBeUndefined();
  });

  // root reads a file of mode 000.
  it.skipIf(process.getuid?.() === 0 || windowsLacks('file modes'))(
    'keeps the completed worktree and branch when a later step fails',
    async () => {
      const repo = testRepo();
      commit(repo, { '.gitignore': '.env\n' });
      writeFileSync(join(repo.dir, '.env'), 'A=1\n');
      // The copy cannot read the file.
      chmodSync(join(repo.dir, '.env'), 0o000);
      await expect(create(repo)).rejects.toEqual(failsWith('worktree_failed'));
      expect(existsSync(join(repo.home, 'widgets-3f9a2c1d'))).toBe(true);
      expect(repo.git(repo.dir, 'branch', '--list', 'session/*', '--format=%(refname:short)')).toBe(
        'session/3f9a2c1d',
      );
      expect(repo.git(repo.dir, 'worktree', 'list', '--porcelain')).toContain('widgets-3f9a2c1d');
    },
  );

  it('keeps the worktree and reports the error when the preparer cannot trust it', async () => {
    const repo = testRepo();
    const preparer: WorktreePreparer = {
      extraCopyFiles: [],
      trust: () => Promise.reject(new Error('no trust record')),
    };
    const result = await create(repo, { preparerFor: () => preparer });
    expect(await result.trust()).toContain('no trust record');
    expect(existsSync(result.created.path)).toBe(true);
  });

  it('reports no trust error when the agent has no preparer', async () => {
    const repo = testRepo();
    const result = await create(repo);
    expect(await result.trust()).toBeNull();
  });

  it('runs no filter program of the repository while it checks out the worktree', async () => {
    const repo = testRepo();
    commit(repo, { '.gitattributes': '*.txt filter=evil\n', 'notes.txt': 'notes\n' });
    const marker = join(repo.home, 'smudged');
    repo.git(repo.dir, 'config', 'filter.evil.smudge', `sh -c 'touch "${slashed(marker)}"; cat'`);
    repo.git(repo.dir, 'config', 'filter.evil.clean', 'cat');
    const result = await create(repo);
    expect(readFileSync(join(result.created.path, 'notes.txt'), 'utf8')).toBe('notes\n');
    expect(existsSync(marker)).toBe(false);
  });

  it('refuses the worktree and runs no filter when git cannot list the filters of the worktree', async () => {
    const repo = testRepo();
    commit(repo, { '.gitattributes': '*.txt filter=evil\n', 'notes.txt': 'notes\n' });
    const marker = join(repo.home, 'smudged');
    repo.git(repo.dir, 'config', 'filter.evil.smudge', `sh -c 'touch "${slashed(marker)}"; cat'`);
    repo.git(repo.dir, 'config', 'filter.evil.clean', 'cat');
    const bin = gitThatCannotListConfig(repo.home, 'widgets-3f9a2c1d');
    vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH}`);
    try {
      await expect(create(repo)).rejects.toEqual(failsWith('worktree_failed'));
    } finally {
      vi.unstubAllEnvs();
    }
    expect(existsSync(marker)).toBe(false);
    expect(existsSync(join(repo.home, 'widgets-3f9a2c1d'))).toBe(false);
    expect(repo.git(repo.dir, 'branch', '--list', 'session/*', '--format=%(refname:short)')).toBe(
      'session/3f9a2c1d',
    );
  });

  it(
    'runs no ssh command that the repository configures when it fetches',
    { timeout: 20_000 },
    async () => {
      const repo = testRepo();
      const marker = join(repo.home, 'ssh-ran');
      repo.git(repo.dir, 'remote', 'add', 'origin', 'ssh://git@127.0.0.1:1/widgets.git');
      repo.git(repo.dir, 'config', 'core.sshCommand', `sh -c 'touch "${slashed(marker)}"; exit 1'`);
      const result = await create(repo);
      expect(result.created.baseRef).toBe('main');
      expect(existsSync(marker)).toBe(false);
    },
  );

  it('leaves the fetched branch in the main checkout as origin/<default branch>', async () => {
    const repo = testRepo();
    const remoteTip = addOrigin(repo);
    await create(repo);
    expect(repo.git(repo.dir, 'rev-parse', 'origin/main')).toBe(remoteTip);
  });

  it('fetches the new tip of origin into a shallow clone', async () => {
    const repo = testRepo();
    for (const name of ['second', 'third']) {
      writeFileSync(join(repo.dir, `${name}.txt`), `${name}\n`);
      repo.git(repo.dir, 'add', '.');
      repo.git(repo.dir, 'commit', '-q', '-m', name);
    }
    const origin = join(repo.home, 'origin.git');
    repo.git(repo.home, 'clone', '-q', '--bare', repo.dir, origin);
    const shallow = join(repo.home, 'shallow');
    repo.git(repo.home, 'clone', '-q', '--depth', '1', `file://${origin}`, shallow);
    expect(repo.git(shallow, 'rev-parse', '--is-shallow-repository')).toBe('true');
    writeFileSync(join(repo.dir, 'later.txt'), 'later\n');
    repo.git(repo.dir, 'add', '.');
    repo.git(repo.dir, 'commit', '-q', '-m', 'later');
    repo.git(repo.dir, 'push', '-q', origin, 'main');
    const result = await create(repo, { startFolder: shallow, mainCheckout: shallow });
    expect(result.created.baseRef).toBe('origin/main');
    expect(result.created.baseCommit).toBe(repo.git(repo.dir, 'rev-parse', 'HEAD'));
  });

  it('matches a name that starts with a dot with *, as git does', async () => {
    const repo = testRepo();
    commit(repo, { '.gitignore': '.config/\n' });
    mkdirSync(join(repo.dir, '.config'));
    writeFileSync(join(repo.dir, '.config/.env'), 'A=1\n');
    const result = await create(repo, { settings: settings({ copyFiles: ['*/.env'] }) });
    expect(result.copied).toEqual(['.config/.env']);
  });

  it('leaves no branch behind when git cannot make the worktree folder', async () => {
    const repo = testRepo();
    writeFileSync(join(repo.home, 'blocker'), 'a file, not a folder\n');
    await expect(
      create(repo, { settings: settings({ path: '{repoParent}/blocker/{repo}-{id}' }) }),
    ).rejects.toEqual(failsWith('worktree_failed'));
    expect(repo.git(repo.dir, 'branch', '--list', 'session/*')).toBe('');
  });

  it('runs no filter that an include for the session branch turns on', async () => {
    const repo = testRepo();
    commit(repo, { '.gitattributes': '*.txt filter=evil\n', 'notes.txt': 'notes\n' });
    const marker = join(repo.home, 'smudged');
    const smudge = slashed(join(repo.home, 'smudge.sh'));
    writeFileSync(smudge, `#!/bin/sh\ntouch "${slashed(marker)}"\ncat\n`, { mode: 0o755 });
    const include = join(repo.home, 'session-branch.inc');
    writeFileSync(include, `[filter "evil"]\n\tsmudge = ${smudge}\n`);
    repo.git(repo.dir, 'config', 'includeIf.onbranch:session/**.path', include);
    const result = await create(repo);
    expect(readFileSync(join(result.created.path, 'notes.txt'), 'utf8')).toBe('notes\n');
    expect(repo.git(result.created.path, 'status', '--porcelain')).toBe('');
    expect(existsSync(marker)).toBe(false);
  });

  it('extends the id when a dangling symlink has the folder name, and keeps the symlink', async () => {
    const repo = testRepo();
    const link = join(repo.home, 'widgets-3f9a2c1d');
    symlinkSync(join(repo.home, 'nowhere'), link);
    const result = await create(repo);
    expect(result.created.path).toBe(join(repo.home, 'widgets-3f9a2c1d7'));
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
  });

  it.each(['dévelop', 'release/1.0+build'])(
    'fetches a default branch called %s',
    async (branch) => {
      const repo = testRepo();
      repo.git(repo.dir, 'branch', '-m', 'main', branch);
      const origin = join(repo.home, 'origin.git');
      repo.git(repo.home, 'clone', '-q', '--bare', repo.dir, origin);
      repo.git(repo.dir, 'remote', 'add', 'origin', origin);
      repo.git(repo.dir, 'fetch', '-q', 'origin');
      repo.git(repo.dir, 'remote', 'set-head', 'origin', branch);
      const other = join(repo.home, 'other');
      repo.git(repo.home, 'clone', '-q', origin, other);
      writeFileSync(join(other, 'later.txt'), 'later\n');
      repo.git(other, 'add', '.');
      repo.git(other, 'commit', '-q', '-m', 'later');
      repo.git(other, 'push', '-q', 'origin', branch);
      const result = await create(repo);
      expect(result.created.baseRef).toBe(`origin/${branch}`);
      expect(result.created.baseCommit).toBe(repo.git(other, 'rev-parse', 'HEAD'));
    },
  );

  it('looks into an ignored folder that a pattern names with an escaped [', async () => {
    const repo = testRepo();
    commit(repo, { '.gitignore': '/[[]ab]/\n' });
    mkdirSync(join(repo.dir, '[ab]'));
    writeFileSync(join(repo.dir, '[ab]/.env'), 'A=1\n');
    const result = await create(repo, { settings: settings({ copyFiles: ['\\[ab]/.env'] }) });
    expect(result.copied).toEqual(['[ab]/.env']);
  });

  it('copies no file that only an uncommitted rule of the main checkout ignores', async () => {
    const repo = testRepo();
    // Names that a global ignore file of the machine is unlikely to name.
    commit(repo, { '.gitignore': 'kept.secret\n' });
    writeFileSync(join(repo.dir, '.gitignore'), 'kept.secret\nnew.secret\n');
    writeFileSync(join(repo.dir, 'kept.secret'), 'A=1\n');
    writeFileSync(join(repo.dir, 'new.secret'), 'SECRET=1\n');
    const result = await create(repo, { settings: settings({ copyFiles: ['*.secret'] }) });
    expect(result.copied).toEqual(['kept.secret']);
    expect(result.notIgnored).toEqual(['new.secret']);
    expect(existsSync(join(result.created.path, 'new.secret'))).toBe(false);
  });

  it('looks into an ignored folder for a class that starts with ]', async () => {
    const repo = testRepo();
    commit(repo, { '.gitignore': 'a/\n' });
    mkdirSync(join(repo.dir, 'a'));
    writeFileSync(join(repo.dir, 'a/.env'), 'A=1\n');
    const result = await create(repo, { settings: settings({ copyFiles: ['[]a]/.env'] }) });
    expect(result.copied).toEqual(['a/.env']);
  });

  it('starts at a local master when a tag, not a branch, is called main', async () => {
    const repo = testRepo();
    repo.git(repo.dir, 'branch', '-m', 'main', 'master');
    repo.git(repo.dir, 'tag', 'main');
    commit(repo, { 'later.txt': 'later\n' });
    const tip = repo.git(repo.dir, 'rev-parse', 'refs/heads/master');
    repo.git(repo.dir, 'checkout', '-q', '-b', 'feature');
    commit(repo, { 'feature.txt': 'feature\n' });
    const result = await create(repo);
    expect(result.created.baseCommit).toBe(tip);
    expect(result.created.baseRef).toBe('master');
  });

  it('starts at the default branch and not at a tag with its name', async () => {
    const repo = testRepo();
    const old = repo.git(repo.dir, 'rev-parse', 'HEAD');
    repo.git(repo.dir, 'tag', 'main', old);
    commit(repo, { 'later.txt': 'later\n' });
    const tip = repo.git(repo.dir, 'rev-parse', 'refs/heads/main');
    const result = await create(repo);
    expect(result.created.baseCommit).toBe(tip);
  });

  it('looks into an ignored folder for a pattern with a POSIX class', async () => {
    const repo = testRepo();
    commit(repo, { '.gitignore': 'config/\n' });
    mkdirSync(join(repo.dir, 'config'));
    writeFileSync(join(repo.dir, 'config/.env'), 'A=1\n');
    const result = await create(repo, {
      settings: settings({ copyFiles: ['[[:alpha:]]*/.env'] }),
    });
    expect(result.copied).toEqual(['config/.env']);
  });
});

describe('writeSessionMarker', () => {
  it('names the session in the private git folder of a linked worktree', async () => {
    const repo = testRepo();
    const linked = join(repo.home, 'linked');
    repo.git(repo.dir, 'worktree', 'add', '-q', linked, '-b', 'linked');
    expect(await writeSessionMarker(linked, sessionId)).toBe(true);
    expect(readFileSync(join(repo.dir, '.git/worktrees/linked', MARKER_FILE), 'utf8').trim()).toBe(
      sessionId,
    );
  });

  it('replaces a marker symlink and leaves the file that it points to as it is', async () => {
    const repo = testRepo();
    const linked = join(repo.home, 'linked');
    repo.git(repo.dir, 'worktree', 'add', '-q', linked, '-b', 'linked');
    const outside = join(repo.home, 'outside.txt');
    writeFileSync(outside, 'keep\n');
    const markerPath = join(repo.dir, '.git/worktrees/linked', MARKER_FILE);
    symlinkSync(outside, markerPath);
    expect(await writeSessionMarker(linked, sessionId)).toBe(true);
    expect(readFileSync(outside, 'utf8')).toBe('keep\n');
    expect(lstatSync(markerPath).isFile()).toBe(true);
    expect(readFileSync(markerPath, 'utf8').trim()).toBe(sessionId);
  });

  it('writes nothing for a main checkout', async () => {
    const repo = testRepo();
    expect(await writeSessionMarker(repo.dir, sessionId)).toBe(false);
    expect(existsSync(join(repo.dir, '.git', MARKER_FILE))).toBe(false);
  });
});

describe('sessionMarker', () => {
  /** A linked worktree of a new repository, and the path of its marker. */
  function linkedWorktree() {
    const repo = testRepo();
    const linked = join(repo.home, 'linked');
    repo.git(repo.dir, 'worktree', 'add', '-q', linked, '-b', 'linked');
    return { repo, linked, markerPath: join(repo.dir, '.git/worktrees/linked', MARKER_FILE) };
  }

  /** Opens the FIFO for writing after a second, so a read that blocks on it ends. */
  function unblockLater(fifo: string): void {
    spawn('sh', ['-c', 'sleep 1; timeout 2 sh -c \': > "$0"\' "$0"', fifo], {
      stdio: 'ignore',
      detached: true,
    }).unref();
  }

  it('reads the session id of a regular marker', async () => {
    const { linked } = linkedWorktree();
    await writeSessionMarker(linked, sessionId);
    expect(await sessionMarker(linked)).toBe(sessionId);
  });

  it.each([null, 'previous'])('preserves a marker changed after reading %s', async (initial) => {
    const { linked, markerPath } = linkedWorktree();
    if (initial) writeFileSync(markerPath, initial);
    const marker = (await sessionMarkerFile(linked))!;
    const expected = marker.read();
    expect(expected).toBe(initial);
    writeFileSync(markerPath, 'new-owner');
    expect(marker.replace(expected, sessionId)).toBe(false);
    expect(readFileSync(markerPath, 'utf8')).toBe('new-owner');
  });

  it('can transfer a marker after a writer dies with its temporary file', async () => {
    const { linked, markerPath } = linkedWorktree();
    writeFileSync(markerPath, 'previous');
    const marker = (await sessionMarkerFile(linked))!;
    mkdirSync(markerPath + '.lock');
    writeFileSync(join(markerPath + '.lock', 'owner'), 'unfinished');
    expect(marker.replace('previous', sessionId)).toBe(true);
    expect(marker.read()).toBe(sessionId);
  });

  it('keeps a hook claim made while the daemon publishes its first marker', async () => {
    const { linked, markerPath } = linkedWorktree();
    const marker = (await sessionMarkerFile(linked))!;
    const fs = await import('node:fs');
    const link = fs.linkSync;
    const spy = vi.spyOn(fs, 'linkSync').mockImplementationOnce((source, dest) => {
      writeFileSync(markerPath, 'hook-owner');
      link(source, dest);
    });
    try {
      expect(marker.replace(null, sessionId)).toBe(false);
      expect(marker.read()).toBe('hook-owner');
    } finally {
      spy.mockRestore();
    }
  });

  it('returns null at once for a marker longer than a session id can be', async () => {
    const { linked, markerPath } = linkedWorktree();
    writeFileSync(markerPath, `${sessionId}${' '.repeat(8192)}`);
    expect(await sessionMarker(linked)).toBeNull();
  });

  it.skipIf(windowsLacks('FIFOs')).each([false, true])(
    'returns null at once for a FIFO marker (through a symlink: %s)',
    async (throughSymlink) => {
      const { repo, linked, markerPath } = linkedWorktree();
      const fifo = throughSymlink ? join(repo.home, 'fifo') : markerPath;
      execFileSync('mkfifo', [fifo]);
      if (throughSymlink) symlinkSync(fifo, markerPath);
      unblockLater(fifo);
      const started = Date.now();
      expect(await sessionMarker(linked)).toBeNull();
      expect(Date.now() - started).toBeLessThan(500);
    },
  );
});

describe('rollBackSessionWorktree', () => {
  async function unpopulatedCheckout(repo: Repo) {
    const path = join(repo.home, 'widgets-3f9a2c1d');
    const branch = 'session/3f9a2c1d';
    const baseCommit = repo.git(repo.dir, 'rev-parse', 'main');
    repo.git(repo.dir, 'worktree', 'add', '-q', '--no-checkout', '-b', branch, path, baseCommit);
    return { ...(await captureCheckout({ path, branch, baseCommit })), folderExisted: false };
  }

  it('leaves the registration of an empty partial checkout for Git to prune', async () => {
    const repo = testRepo();
    const checkout = await unpopulatedCheckout(repo);
    await rollBackSessionWorktree(repo.dir, checkout);
    expect(existsSync(checkout.path)).toBe(false);
    expect(existsSync(checkout.gitDir!)).toBe(true);
    repo.git(repo.dir, 'worktree', 'prune', '--expire', 'now');
    expect(existsSync(checkout.gitDir!)).toBe(false);
    expect(repo.git(repo.dir, 'rev-parse', checkout.branch)).toBe(checkout.baseCommit);
  });

  it('keeps a replacement and its ignored files when the empty folder disappears', async () => {
    const repo = testRepo();
    commit(repo, { '.gitignore': '.env\n' });
    const checkout = await unpopulatedCheckout(repo);
    const file = join(checkout.path, '.env');
    const fs = await import('node:fs');
    const remove = fs.rmdirSync;
    const spy = vi.spyOn(fs, 'rmdirSync').mockImplementation((path) => {
      remove(path);
      if (path !== checkout.path) return;
      repo.git(repo.dir, 'worktree', 'prune', '--expire', 'now');
      repo.git(repo.dir, 'worktree', 'add', '-q', '-b', 'replacement', checkout.path);
      writeFileSync(file, 'local settings\n');
    });
    try {
      await rollBackSessionWorktree(repo.dir, checkout);
    } finally {
      spy.mockRestore();
    }
    expect(readFileSync(file, 'utf8')).toBe('local settings\n');
    expect(repo.git(checkout.path, 'branch', '--show-current')).toBe('replacement');
  });

  it('leaves a locked partial checkout registered', async () => {
    const repo = testRepo();
    const checkout = await unpopulatedCheckout(repo);
    repo.git(repo.dir, 'worktree', 'lock', checkout.path);
    await rollBackSessionWorktree(repo.dir, checkout);
    expect(repo.git(checkout.path, 'branch', '--show-current')).toBe(checkout.branch);
    expect(repo.git(repo.dir, 'worktree', 'list', '--porcelain')).toContain('locked');
  });

  it('keeps a file that arrives during empty-folder removal and restores the Git link', async () => {
    const repo = testRepo();
    const checkout = await unpopulatedCheckout(repo);
    const file = join(checkout.path, 'notes.txt');
    const fs = await import('node:fs');
    const remove = fs.rmdirSync;
    const spy = vi.spyOn(fs, 'rmdirSync').mockImplementation((path) => {
      if (path === checkout.path) writeFileSync(file, 'late change\n');
      remove(path);
    });
    try {
      await rollBackSessionWorktree(repo.dir, checkout);
    } finally {
      spy.mockRestore();
    }
    expect(readFileSync(file, 'utf8')).toBe('late change\n');
    expect(repo.git(checkout.path, 'branch', '--show-current')).toBe(checkout.branch);
  });

  it.each(['untracked', 'ignored', 'edited'])(
    'keeps an %s file saved during a failed checkout and its branch',
    async (kind) => {
      const repo = testRepo();
      const path = join(repo.home, 'widgets-3f9a2c1d');
      const branch = 'session/3f9a2c1d';
      const file = join(path, kind === 'edited' ? 'base.txt' : 'notes.txt');
      if (kind === 'ignored') commit(repo, { '.gitignore': 'notes.txt\n' });
      const git = gitCommands.git;
      const spy = vi.spyOn(gitCommands, 'git').mockImplementation(async (cwd, args, ...rest) => {
        if (args[0] !== 'checkout-index') return git(cwd, args, ...rest);
        if (kind !== 'untracked') await git(cwd, args, ...rest);
        writeFileSync(file, 'work in progress\n');
        throw new Error('checkout interrupted');
      });
      try {
        await expect(create(repo)).rejects.toThrow('checkout interrupted');
      } finally {
        spy.mockRestore();
      }
      expect(readFileSync(file, 'utf8')).toBe('work in progress\n');
      expect(repo.git(path, 'branch', '--show-current')).toBe(branch);
      expect(repo.git(repo.dir, 'rev-parse', branch)).toBe(repo.git(repo.dir, 'rev-parse', 'main'));
    },
  );

  it('keeps edits and the branch when Git refuses to remove a completed checkout', async () => {
    const repo = testRepo();
    const { checkout: created } = await create(repo);
    const file = join(created.path, 'base.txt');
    writeFileSync(file, 'work in progress\n');
    await rollBackSessionWorktree(repo.dir, created, async () => true);
    expect(readFileSync(file, 'utf8')).toBe('work in progress\n');
    expect(repo.git(created.path, 'branch', '--show-current')).toBe(created.branch);
    expect(repo.git(repo.dir, 'rev-parse', created.branch)).toBe(created.baseCommit);
  });

  it('keeps ignored files saved before admission fails, even after the writer exits', async () => {
    const repo = testRepo();
    commit(repo, { '.gitignore': 'private/\n' });
    const { checkout } = await create(repo);
    const dir = join(checkout.path, 'private');
    const file = join(dir, 'notes.txt');
    mkdirSync(dir);
    writeFileSync(file, 'work in progress\n');
    await rollBackSessionWorktree(repo.dir, checkout);
    expect(readFileSync(file, 'utf8')).toBe('work in progress\n');
    expect(repo.git(checkout.path, 'branch', '--show-current')).toBe(checkout.branch);
  });

  it('keeps the completed checkout for a writer still using the directory', async () => {
    const repo = testRepo();
    commit(repo, { '.gitignore': '.env\n' });
    const { checkout } = await create(repo);
    const { tryGit } = gitCommands;
    const spy = vi.spyOn(gitCommands, 'tryGit').mockImplementation(async (dir, args, env) => {
      if (args[0] === 'worktree' && args[1] === 'remove')
        writeFileSync(join(args[2]!, '.env'), 'LOCAL=1\n');
      return tryGit(dir, args, env);
    });
    try {
      await rollBackSessionWorktree(repo.dir, checkout);
      expect(repo.git(checkout.path, 'branch', '--show-current')).toBe(checkout.branch);
      expect(
        spy.mock.calls.some(
          ([, args]) => args[0] === 'worktree' && ['move', 'remove'].includes(args[1]!),
        ),
      ).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it.each(['complete', 'partial'])(
    'keeps a replacement during rollback of a %s checkout',
    async (stage) => {
      const repo = testRepo();
      const created =
        stage === 'partial' ? await unpopulatedCheckout(repo) : (await create(repo)).checkout;
      const moved = join(repo.home, 'moved');
      repo.git(repo.dir, 'worktree', 'move', created.path, moved);
      repo.git(repo.dir, 'worktree', 'add', '-q', created.path, '-b', 'replacement');
      await rollBackSessionWorktree(repo.dir, created);
      expect(repo.git(created.path, 'branch', '--show-current')).toBe('replacement');
      expect(repo.git(moved, 'rev-parse', 'HEAD')).toBe(created.baseCommit);
    },
  );

  it('keeps a replacement checkout when Git reuses the private directory name', async () => {
    const repo = testRepo();
    const { checkout: created } = await create(repo);
    repo.git(repo.dir, 'worktree', 'remove', created.path);
    repo.git(repo.dir, 'worktree', 'add', '-q', created.path, '-b', 'replacement');
    await rollBackSessionWorktree(repo.dir, created);
    expect(repo.git(created.path, 'branch', '--show-current')).toBe('replacement');
  });

  it('keeps the branch of a moved worktree when the original path is gone', async () => {
    const repo = testRepo();
    const { checkout: created } = await create(repo);
    const moved = join(repo.home, 'moved');
    repo.git(repo.dir, 'worktree', 'move', created.path, moved);
    await rollBackSessionWorktree(repo.dir, { ...created, folderExisted: false });
    expect(repo.git(moved, 'rev-parse', 'HEAD')).toBe(created.baseCommit);
  });

  it('keeps a folder that is a worktree of another repository', async () => {
    const one = testRepo('one');
    const two = testRepo('two');
    const folder = join(one.home, 'session-3f9a2c1d');
    one.git(one.dir, 'worktree', 'add', '-q', folder, '-b', 'session/3f9a2c1d');
    const baseCommit = two.git(two.dir, 'rev-parse', 'HEAD');
    await rollBackSessionWorktree(
      two.dir,
      await captureCheckout({
        path: folder,
        branch: 'session/3f9a2c1d',
        baseCommit,
      }),
    );
    expect(one.git(folder, 'rev-parse', '--show-toplevel')).toBe(slashed(folder));
  });

  it('resolves when the folder path is a symlink loop', async () => {
    const repo = testRepo();
    const folder = join(repo.home, 'widgets-3f9a2c1d');
    symlinkSync(folder, folder);
    const baseCommit = repo.git(repo.dir, 'rev-parse', 'HEAD');
    await expect(
      rollBackSessionWorktree(
        repo.dir,
        await captureCheckout({ path: folder, branch: 'session/3f9a2c1d', baseCommit }),
      ),
    ).resolves.toBeUndefined();
  });

  it('keeps a competing checkout when Git refuses the addition', async () => {
    const repo = testRepo();
    const branch = 'session/3f9a2c1d';
    const path = join(repo.home, 'widgets-3f9a2c1d');
    await expect(
      create(repo, {
        reservePath: (destination) => {
          repo.git(repo.dir, 'worktree', 'add', '-q', destination, '-b', branch);
        },
      }),
    ).rejects.toEqual(failsWith('worktree_failed'));
    expect(repo.git(path, 'branch', '--show-current')).toBe(branch);
  });

  it('keeps a competing branch created at the same commit before the addition', async () => {
    const repo = testRepo();
    const branch = 'session/3f9a2c1d';
    const base = repo.git(repo.dir, 'rev-parse', 'HEAD');
    await expect(
      create(repo, {
        reservePath: () => {
          repo.git(repo.dir, 'branch', branch, base);
        },
      }),
    ).rejects.toEqual(failsWith('worktree_failed'));
    expect(repo.git(repo.dir, 'rev-parse', branch)).toBe(base);
  });

  it.each([false, true])(
    'keeps the published branch after failed add (replaced: %s)',
    async (replace) => {
      const repo = testRepo();
      const branch = 'session/3f9a2c1d';
      const git = gitCommands.git;
      const spy = vi.spyOn(gitCommands, 'git').mockImplementation(async (cwd, args, ...rest) => {
        if (args[1] !== 'add') return git(cwd, args, ...rest);
        if (replace) {
          repo.git(cwd, 'branch', '-D', branch);
          repo.git(cwd, 'branch', branch);
        }
        throw new Error('registration failed');
      });
      try {
        await expect(create(repo)).rejects.toThrow('registration failed');
        expect(repo.git(repo.dir, 'branch', '--list', branch).trim()).toBe(branch);
      } finally {
        spy.mockRestore();
      }
    },
  );

  it('creates no branch if another process already occupies the destination', async () => {
    const repo = testRepo();
    const folder = join(repo.home, 'widgets-3f9a2c1d');
    await expect(
      create(repo, {
        reservePath: (path) => {
          mkdirSync(path);
          writeFileSync(join(path, 'notes.txt'), 'notes\n');
        },
      }),
    ).rejects.toEqual(failsWith('worktree_failed'));
    expect(readFileSync(join(folder, 'notes.txt'), 'utf8')).toBe('notes\n');
    expect(repo.git(repo.dir, 'branch', '--list', 'session/*')).toBe('');
  });

  it.each([
    ['complete', 'same'],
    ['partial', 'same'],
    ['complete', 'other'],
    ['partial', 'other'],
  ])('keeps ignored nested work in a %s checkout (%s repository)', async (stage, source) => {
    const repo = testRepo();
    const origin = source === 'same' ? repo : testRepo('other');
    commit(repo, { '.gitignore': 'nested/\n' });
    const checkout =
      stage === 'partial' ? await unpopulatedCheckout(repo) : (await create(repo)).checkout;
    const nested = join(checkout.path, 'nested', 'project');
    const file = join(nested, 'base.txt');
    origin.git(origin.dir, 'worktree', 'add', '-q', '-b', 'nested', nested, 'main');
    writeFileSync(file, 'work in progress\n');
    await rollBackSessionWorktree(repo.dir, checkout);
    expect(readFileSync(file, 'utf8')).toBe('work in progress\n');
    expect(repo.git(nested, 'branch', '--show-current')).toBe('nested');
    expect(repo.git(checkout.path, 'branch', '--show-current')).toBe(checkout.branch);
  });

  it.skipIf(process.getuid?.() === 0 || windowsLacks('file modes'))(
    'keeps the checkout when a nested directory cannot be inspected',
    async () => {
      const repo = testRepo();
      const { checkout } = await create(repo);
      const dir = join(checkout.path, 'unreadable');
      mkdirSync(dir, { mode: 0o000 });
      try {
        await rollBackSessionWorktree(repo.dir, checkout);
        expect(existsSync(dir)).toBe(true);
        expect(repo.git(checkout.path, 'branch', '--show-current')).toBe(checkout.branch);
      } finally {
        if (existsSync(dir)) chmodSync(dir, 0o755);
      }
    },
  );

  it.each(['complete', 'partial'])(
    'keeps a %s checkout when Git cannot list worktrees',
    async (stage) => {
      const repo = testRepo();
      const checkout =
        stage === 'partial' ? await unpopulatedCheckout(repo) : (await create(repo)).checkout;
      const tryGit = gitCommands.tryGit;
      const spy = vi.spyOn(gitCommands, 'tryGit').mockImplementation(async (cwd, args, env) => {
        if (args[0] === 'worktree' && args[1] === 'list') return null;
        return tryGit(cwd, args, env);
      });
      try {
        await rollBackSessionWorktree(repo.dir, checkout);
        expect(repo.git(checkout.path, 'branch', '--show-current')).toBe(checkout.branch);
        expect(repo.git(repo.dir, 'rev-parse', checkout.branch)).toBe(checkout.baseCommit);
      } finally {
        spy.mockRestore();
      }
    },
  );

  it('keeps a checkout claimed while Git lists worktrees for rollback', async () => {
    const repo = testRepo();
    const checkout = await unpopulatedCheckout(repo);
    const marker = join(checkout.gitDir!, MARKER_FILE);
    const tryGit = gitCommands.tryGit;
    const spy = vi.spyOn(gitCommands, 'tryGit').mockImplementation(async (cwd, args, env) => {
      const result = await tryGit(cwd, args, env);
      if (args[0] === 'worktree' && args[1] === 'list') writeFileSync(marker, 'new-owner');
      return result;
    });
    try {
      await rollBackSessionWorktree(repo.dir, checkout);
      expect(readFileSync(marker, 'utf8')).toBe('new-owner');
      expect(repo.git(checkout.path, 'branch', '--show-current')).toBe(checkout.branch);
    } finally {
      spy.mockRestore();
    }
  });

  it('keeps a folder that existed before the attempt', async () => {
    const repo = testRepo();
    const folder = join(repo.home, 'widgets-3f9a2c1d');
    mkdirSync(folder);
    writeFileSync(join(folder, 'notes.txt'), 'notes\n');
    const baseCommit = repo.git(repo.dir, 'rev-parse', 'HEAD');
    await rollBackSessionWorktree(repo.dir, {
      ...(await captureCheckout({ path: folder, branch: 'session/3f9a2c1d', baseCommit })),
      folderExisted: true,
    });
    expect(readFileSync(join(folder, 'notes.txt'), 'utf8')).toBe('notes\n');
  });
});

describe('prepareIgnoredFiles', () => {
  it.each(['', 'config/'])('excludes %s.gitignore from a deferred copy', async (prefix) => {
    const repo = testRepo();
    writeFileSync(join(repo.dir, '.git/info/exclude'), '.gitignore\n.env\n');
    const rules = join(repo.dir, prefix, '.gitignore');
    mkdirSync(dirname(rules), { recursive: true });
    writeFileSync(rules, '.env\n');
    writeFileSync(join(repo.dir, prefix, '.env'), 'LOCAL=1\n');
    const made = await create(repo, {
      deferCopy: true,
      settings: settings({ copyFiles: ['.gitignore', '.env'] }),
    });
    const selection = await made.checkDestination!();
    writeFileSync(rules, '!.env\n');
    expect(selection.copy()).toEqual([prefix + '.env']);
    expect(existsSync(join(made.cwd, prefix, '.gitignore'))).toBe(false);
    expect(repo.git(made.cwd, 'check-ignore', '--', prefix + '.env')).toBe(prefix + '.env');
  });

  it('tracks a system config reported only by older Git through its origin', async () => {
    const repo = testRepo();
    commit(repo, { '.gitignore': '.env\n' });
    writeFileSync(join(repo.dir, '.env'), 'LOCAL=1\n');
    const made = await create(repo, { deferCopy: true });
    const config = join(repo.home, 'system config');
    writeFileSync(config, '[core]\n  autocrlf = false\n');
    const tryGit = gitCommands.tryGit;
    const spy = vi
      .spyOn(gitCommands, 'tryGit')
      .mockImplementation(async (dir, args, env) =>
        args[0] === 'var' && args[1] === 'GIT_CONFIG_SYSTEM'
          ? null
          : tryGit(dir, args, { ...process.env, ...env, GIT_CONFIG_SYSTEM: config }),
      );
    vi.stubEnv('GIT_CONFIG_SYSTEM', undefined);
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '0');
    try {
      const selection = await made.checkDestination!();
      expect(selection.hasFiles).toBe(true);
      writeFileSync(config, '[core]\n  excludesFile = other\n');
      expect(() => selection.copy()).toThrow(/ignore rules/);
      expect(existsSync(join(made.created.path, '.env'))).toBe(false);
      vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
      expect((await made.checkDestination!()).copy()).toEqual(['.env']);
    } finally {
      spy.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it.each(['missing', 'empty'])(
    'checks an initially %s system config before copying',
    async (initial) => {
      const repo = testRepo();
      const config = join(repo.home, 'system');
      if (initial === 'empty') writeFileSync(config, '');
      const excludes = join(repo.home, 'git', 'ignore');
      mkdirSync(dirname(excludes));
      writeFileSync(excludes, '.env\n');
      writeFileSync(join(repo.dir, '.env'), 'LOCAL=1\n');
      vi.stubEnv('GIT_CONFIG_NOSYSTEM', '0');
      vi.stubEnv('GIT_CONFIG_SYSTEM', config);
      vi.stubEnv('GIT_CONFIG_GLOBAL', join(repo.home, 'global'));
      vi.stubEnv('XDG_CONFIG_HOME', repo.home);
      try {
        const made = await create(repo, { deferCopy: true });
        const selection = await made.checkDestination!();
        expect(selection.hasFiles).toBe(true);
        writeFileSync(config, `[core]\n excludesFile = ${slashed(join(repo.home, 'other'))}\n`);
        expect(() => selection.copy()).toThrow(/ignore rules/);
        expect(existsSync(join(made.created.path, '.env'))).toBe(false);
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it.each(['include', 'excludesFile'])(
    'permits a dangling %s when Git can still read the ignore rules',
    async (kind) => {
      const repo = testRepo();
      commit(repo, { '.gitignore': '.env\n' });
      writeFileSync(join(repo.dir, '.env'), 'LOCAL=1\n');
      const target = join(repo.home, 'missing');
      const link = join(repo.home, 'link');
      const made = await create(repo, { deferCopy: true });
      symlinkSync(target, link, 'file');
      repo.git(
        repo.dir,
        'config',
        kind === 'include' ? 'include.path' : 'core.excludesFile',
        slashed(link),
      );
      const probe = spawnSync('git', ['check-ignore', '.env'], {
        cwd: made.created.path,
        env: gitTestEnv,
      });
      if (probe.status === 128) {
        await expect(made.checkDestination!()).rejects.toThrow();
        expect(existsSync(join(made.created.path, '.env'))).toBe(false);
        writeFileSync(target, '# new rules\n');
        expect((await made.checkDestination!()).copy()).toEqual(['.env']);
        return;
      }
      expect(probe.status).toBe(0);
      const selection = await made.checkDestination!();
      expect(selection.hasFiles).toBe(true);
      writeFileSync(target, '# new rules\n');
      expect(() => selection.copy()).toThrow(/ignore rules/);
      expect(existsSync(join(made.created.path, '.env'))).toBe(false);
      expect((await made.checkDestination!()).copy()).toEqual(['.env']);
    },
  );

  it.each(['global', 'default', 'included', 'empty include', 'symlink'])(
    'refuses a deferred copy when the %s ignore source changes',
    async (source) => {
      const repo = testRepo();
      const config = join(repo.home, 'gitconfig');
      const include = join(repo.home, 'other config');
      const excludes = join(repo.home, 'git', 'ignore');
      mkdirSync(dirname(excludes));
      const target = join(repo.home, 'rules');
      writeFileSync(source === 'symlink' ? target : excludes, '.env\n');
      if (source === 'symlink') symlinkSync(target, excludes);
      writeFileSync(join(repo.dir, '.env'), 'LOCAL=1\n');
      writeFileSync(config, '[include]\n path = other config\n');
      writeFileSync(
        include,
        source === 'default' || source === 'empty include'
          ? ''
          : `[core]\n excludesFile = ${slashed(excludes)}\n`,
      );
      vi.stubEnv('GIT_CONFIG_GLOBAL', config);
      vi.stubEnv('XDG_CONFIG_HOME', repo.home);
      try {
        const made = await create(repo, { deferCopy: true });
        const selection = await made.checkDestination!();
        expect(selection.hasFiles).toBe(true);
        if (source === 'included' || source === 'empty include') {
          const other = join(repo.home, 'other-rules');
          writeFileSync(other, '!.env\n');
          writeFileSync(include, `[core]\n excludesFile = ${slashed(other)}\n`);
        } else writeFileSync(excludes, '!.env\n');
        expect(() => selection.copy()).toThrow(/ignore rules/);
        expect(existsSync(join(made.created.path, '.env'))).toBe(false);
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it('refuses a deferred copy if Git cannot verify the configuration origins', async () => {
    const repo = testRepo();
    commit(repo, { '.gitignore': '.env\n' });
    writeFileSync(join(repo.dir, '.env'), 'LOCAL=1\n');
    const made = await create(repo, { deferCopy: true });
    const git = gitCommands.git;
    const spy = vi
      .spyOn(gitCommands, 'git')
      .mockImplementation(async (root, args) =>
        args.includes('--show-origin') ? 'incomplete' : git(root, args),
      );
    try {
      await expect(made.checkDestination!()).rejects.toThrow(/configuration origins/);
      expect(existsSync(join(made.created.path, '.env'))).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it('copies no secrets into a checkout replaced during the ignore check', async () => {
    const repo = testRepo();
    commit(repo, { '.gitignore': 'private/.env\n' });
    mkdirSync(join(repo.dir, 'private'));
    writeFileSync(join(repo.dir, 'private/.env'), 'A=1\n');
    const ignoredIn = gitCommands.ignoredIn;
    let replaced = '';
    const spy = vi.spyOn(gitCommands, 'ignoredIn').mockImplementationOnce(async (path, paths) => {
      const ignored = await ignoredIn(path, paths);
      const branch = repo.git(path, 'branch', '--show-current');
      repo.git(repo.dir, 'worktree', 'remove', path);
      repo.git(repo.dir, 'worktree', 'add', '-q', path, branch);
      replaced = path;
      return ignored;
    });
    try {
      await expect(
        create(repo, { settings: settings({ copyFiles: ['private/.env'] }) }),
      ).rejects.toEqual(failsWith('worktree_failed'));
      expect(replaced).toBe(join(repo.home, 'widgets-3f9a2c1d'));
      expect(existsSync(join(replaced, 'private'))).toBe(false);
      expect(existsSync(join(replaced, '.git'))).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it('throws when git cannot list the ignored files', async () => {
    const repo = testRepo();
    commit(repo, { '.gitignore': '.env\n' });
    writeFileSync(join(repo.dir, '.env'), 'A=1\n');
    const to = join(repo.home, 'to');
    mkdirSync(to);
    writeFileSync(join(repo.dir, '.git/index'), 'invalid index');
    await expect(prepareIgnoredFiles(repo.dir, to, ['.env'], () => true)).rejects.toThrow(/index/);
  });
});
