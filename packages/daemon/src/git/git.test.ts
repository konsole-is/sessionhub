import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  currentBranch,
  fetchBranch,
  filesOnRef,
  generatedByAttributes,
  githubSlug,
  resolveBase,
} from './git.ts';

function repo(): { dir: string; git: (...args: string[]) => string } {
  const dir = mkdtempSync(join(tmpdir(), 'sessionhub-git-'));
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  writeFileSync(join(dir, 'base.txt'), 'base\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  return { dir, git };
}

function commit(git: (...args: string[]) => string, dir: string, file: string, text: string) {
  writeFileSync(join(dir, file), text);
  git('add', '.');
  git('commit', '-q', '-m', file);
}

describe('resolveBase', () => {
  it('starts a stacked branch at the branch that its pull request merges into', async () => {
    const { dir, git } = repo();
    git('switch', '-q', '-c', 'feat/a');
    commit(git, dir, 'a.txt', 'a\n');
    const tipOfA = git('rev-parse', 'HEAD');
    git('switch', '-q', '-c', 'feat/b');
    commit(git, dir, 'b.txt', 'b\n');
    expect(await resolveBase(dir, 'feat/a')).toEqual({ commit: tipOfA, ref: 'feat/a' });
  });

  it('falls back to the default branch when the base branch does not exist here', async () => {
    const { dir, git } = repo();
    const init = git('rev-parse', 'HEAD');
    git('switch', '-q', '-c', 'feat/b');
    commit(git, dir, 'b.txt', 'b\n');
    expect(await resolveBase(dir, 'feat/gone')).toEqual({ commit: init, ref: 'main' });
    expect(await resolveBase(dir)).toEqual({ commit: init, ref: 'main' });
  });
});

describe('filesOnRef', () => {
  it('finds the files that a squash merge already put on the base branch', async () => {
    const { dir, git } = repo();
    git('switch', '-q', '-c', 'feat/b');
    commit(git, dir, 'a.txt', 'from the merged pull request\n');
    commit(git, dir, 'b.txt', 'this pull request\n');
    git('rm', '-q', 'base.txt');
    git('commit', '-q', '-m', 'remove base');
    git('switch', '-q', 'main');
    commit(git, dir, 'a.txt', 'from the merged pull request\n');
    git('switch', '-q', 'feat/b');
    const landed = await filesOnRef(dir, 'main', [
      { path: 'a.txt', status: 'added' },
      { path: 'b.txt', status: 'added' },
      { path: 'base.txt', status: 'deleted' },
    ]);
    expect([...landed]).toEqual(['a.txt']);
  });

  it('counts a deletion as landed when the base branch deleted the file too', async () => {
    const { dir, git } = repo();
    git('switch', '-q', '-c', 'feat/b');
    git('rm', '-q', 'base.txt');
    git('commit', '-q', '-m', 'remove');
    git('switch', '-q', 'main');
    git('rm', '-q', 'base.txt');
    git('commit', '-q', '-m', 'remove');
    git('switch', '-q', 'feat/b');
    expect([...(await filesOnRef(dir, 'main', [{ path: 'base.txt', status: 'deleted' }]))]).toEqual(
      ['base.txt'],
    );
  });

  it('compares uncommitted changes too', async () => {
    const { dir, git } = repo();
    git('switch', '-q', '-c', 'feat/b');
    writeFileSync(join(dir, 'base.txt'), 'edited\n');
    expect([
      ...(await filesOnRef(dir, 'main', [{ path: 'base.txt', status: 'modified' }])),
    ]).toEqual([]);
  });

  it('skips a changed symlink to a folder and a submodule instead of failing', async () => {
    const { dir, git } = repo();
    const sub = repo();
    git('switch', '-q', '-c', 'feat/b');
    mkdirSync(join(dir, 'target'));
    writeFileSync(join(dir, 'target/f.txt'), 'f\n');
    symlinkSync('target', join(dir, 'link'));
    git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', sub.dir, 'sub');
    commit(git, dir, 'a.txt', 'a\n');
    expect([
      ...(await filesOnRef(dir, 'main', [
        { path: 'link', status: 'added' },
        { path: 'sub', status: 'added' },
        { path: 'a.txt', status: 'added' },
      ])),
    ]).toEqual([]);
  });

  it('compares a symlink by the path it points to, not by the file there', async () => {
    const { dir, git } = repo();
    writeFileSync(join(dir, 'one.txt'), 'same\n');
    writeFileSync(join(dir, 'two.txt'), 'same\n');
    symlinkSync('one.txt', join(dir, 'link'));
    git('add', '.');
    git('commit', '-q', '-m', 'link');
    git('switch', '-q', '-c', 'feat/b');
    rmSync(join(dir, 'link'));
    symlinkSync('two.txt', join(dir, 'link'));
    expect([...(await filesOnRef(dir, 'main', [{ path: 'link', status: 'modified' }]))]).toEqual(
      [],
    );
    rmSync(join(dir, 'link'));
    symlinkSync('one.txt', join(dir, 'link'));
    expect([...(await filesOnRef(dir, 'main', [{ path: 'link', status: 'modified' }]))]).toEqual([
      'link',
    ]);
  });
});

describe('filesOnRef with unusual names', () => {
  it('finds landed files whose names git would quote or that hold a newline, tab or glob', async () => {
    const { dir, git } = repo();
    const names = ['"quoted".txt', 'new\nline.txt', 'tab\there.txt', '*.txt', ' lead.txt'];
    git('switch', '-q', '-c', 'feat/b');
    for (const name of names) writeFileSync(join(dir, name), `${name}\n`);
    git('add', '.');
    git('commit', '-q', '-m', 'names');
    git('switch', '-q', 'main');
    for (const name of names.slice(0, 4)) writeFileSync(join(dir, name), `${name}\n`);
    git('add', '.');
    git('commit', '-q', '-m', 'same names on main');
    git('switch', '-q', 'feat/b');
    const landed = await filesOnRef(
      dir,
      'main',
      names.map((path) => ({ path, status: 'added' })),
    );
    expect([...landed].sort()).toEqual(names.slice(0, 4).sort());
  });

  it('counts nothing as landed when git cannot read the ref', async () => {
    const { dir } = repo();
    expect([
      ...(await filesOnRef(dir, 'no-such-ref', [{ path: 'gone.txt', status: 'deleted' }])),
    ]).toEqual([]);
  });
});

describe('generatedByAttributes', () => {
  it('reads the attributes of more paths than one command line holds', async () => {
    const { dir } = repo();
    writeFileSync(join(dir, '.gitattributes'), 'gen/** linguist-generated\n');
    const paths = Array.from({ length: 50_000 }, (_, index) => `gen/${'x'.repeat(40)}${index}.ts`);
    const generated = await generatedByAttributes(dir, [...paths, 'src/a.ts']);
    expect(generated.size).toBe(50_000);
    expect(generated.has('src/a.ts')).toBe(false);
  });

  it('gives no paths when git exits before it reads a large input', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-norepo-'));
    const paths = Array.from({ length: 200_000 }, (_, index) => `some/long/path/file${index}.ts`);
    await expect(generatedByAttributes(dir, paths)).resolves.toEqual(new Set());
  });
});

describe('githubSlug', () => {
  it('reads owner/repo from SSH and HTTPS remotes of github.com only', () => {
    expect(githubSlug('git@github.com:Acme/Widgets.git')).toBe('acme/widgets');
    expect(githubSlug('https://github.com/acme/widgets')).toBe('acme/widgets');
    expect(githubSlug('ssh://git@github.com/acme/widgets.git')).toBe('acme/widgets');
    expect(githubSlug('https://evilgithub.com/acme/widgets.git')).toBeNull();
    expect(githubSlug('git@notgithub.com:acme/widgets.git')).toBeNull();
  });
});

describe('fetchBranch', () => {
  it('updates origin/<branch> from the remote', async () => {
    const remote = repo();
    const { dir, git } = repo();
    git('remote', 'add', 'origin', remote.dir);
    commit(remote.git, remote.dir, 'new.txt', 'new\n');
    expect(await fetchBranch(dir, 'main')).toBe(true);
    expect(git('rev-parse', 'origin/main')).toBe(remote.git('rev-parse', 'HEAD'));
  });

  it('refuses a branch name that could change the refspec, and reports a failed fetch', async () => {
    const { dir } = repo();
    expect(await fetchBranch(dir, 'main:refs/heads/x')).toBe(false);
    expect(await fetchBranch(dir, 'main')).toBe(false);
    rmSync(dir, { recursive: true });
  });

  it('leaves the ssh command of the user in charge', async () => {
    const { dir, git } = repo();
    const marker = join(dir, 'ssh-ran');
    const ssh = join(dir, 'fake-ssh.sh');
    writeFileSync(ssh, `#!/bin/sh\ntouch '${marker}'\nexit 1\n`);
    chmodSync(ssh, 0o755);
    git('remote', 'add', 'origin', 'ssh://git@example.invalid/acme/widgets.git');
    git('config', 'core.sshCommand', ssh);
    const saved = process.env.GIT_SSH_COMMAND;
    delete process.env.GIT_SSH_COMMAND;
    try {
      expect(await fetchBranch(dir, 'main')).toBe(false);
    } finally {
      if (saved !== undefined) process.env.GIT_SSH_COMMAND = saved;
    }
    expect(existsSync(marker)).toBe(true);
  });
});

describe('currentBranch', () => {
  it('names the branch of HEAD', async () => {
    const { dir, git } = repo();
    git('switch', '-q', '-c', 'feat/x');
    expect(await currentBranch(dir)).toBe('feat/x');
  });
});
