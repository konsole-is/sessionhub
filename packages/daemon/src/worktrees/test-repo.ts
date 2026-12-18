import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { slashed } from '../../../../test/platform.ts';

/**
 * The environment of git in the worktree tests: no global or system configuration, and none
 * of the variables of a sessionhub agent terminal, whose hooks would mark the test worktrees.
 */
export const gitTestEnv = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.startsWith('SESSIONHUB_') && !key.startsWith('GIT_CONFIG_'),
    ),
  ),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};

/**
 * A repository with one commit on main, in a folder called name in a new temporary folder,
 * and a git runner for it.
 */
export function testRepo(name = 'widgets') {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'sessionhub-worktrees-')));
  const dir = join(home, name);
  execFileSync('git', ['init', '-q', '-b', 'main', dir], { env: gitTestEnv });
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, env: gitTestEnv, encoding: 'utf8' }).trim();
  writeFileSync(join(dir, 'base.txt'), 'base\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'init');
  return { home, dir, git };
}

/**
 * A repository as testRepo makes it, with a bare `origin` that holds the pull request 1 of
 * a fork: `refs/pull/1/head` names its head, and no branch of origin holds it. Main of origin
 * has one more commit after the pull request started. Against the merge base, the pull
 * request changes changed.txt, adds added.txt, renames old-name.txt to new-name.txt, deletes
 * gone.txt and adds the binary file image.bin. `pushHead` pushes a new commit to the pull
 * request and returns it.
 */
export function testRepoWithPullRequest(name = 'widgets') {
  const repo = testRepo(name);
  const { home, dir, git } = repo;
  const write = (folder: string, file: string, text: string | Buffer) =>
    writeFileSync(join(folder, file), text);
  write(dir, 'changed.txt', 'one\ntwo\nthree\n');
  write(dir, 'old-name.txt', 'a file that only moves\n'.repeat(10));
  write(dir, 'gone.txt', 'deleted by the pull request\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'files');
  const origin = join(home, 'origin.git');
  git(home, 'clone', '-q', '--bare', dir, origin);
  git(dir, 'remote', 'add', 'origin', origin);
  git(dir, 'fetch', '-q', 'origin');
  const mergeBase = git(dir, 'rev-parse', 'HEAD');
  const fork = join(home, 'fork');
  git(home, 'clone', '-q', origin, fork);
  write(fork, 'changed.txt', 'one\nTWO\nthree\n');
  write(fork, 'added.txt', 'new\n');
  git(fork, 'mv', 'old-name.txt', 'new-name.txt');
  git(fork, 'rm', '-q', 'gone.txt');
  write(fork, 'image.bin', Buffer.from([0, 1, 2, 3, 0, 255]));
  git(fork, 'add', '.');
  git(fork, 'commit', '-q', '-m', 'the pull request');
  git(fork, 'push', '-q', 'origin', 'HEAD:refs/pull/1/head');
  const head = git(fork, 'rev-parse', 'HEAD');
  const other = join(home, 'other');
  git(home, 'clone', '-q', origin, other);
  write(other, 'later.txt', 'later\n');
  git(other, 'add', '.');
  git(other, 'commit', '-q', '-m', 'later on main');
  git(other, 'push', '-q', 'origin', 'main');
  const baseTip = git(other, 'rev-parse', 'HEAD');
  let pushes = 0;
  const pushHead = () => {
    write(fork, 'added.txt', `new ${++pushes}\n`);
    git(fork, 'commit', '-q', '-am', `push ${pushes}`);
    git(fork, 'push', '-q', '-f', 'origin', 'HEAD:refs/pull/1/head');
    return git(fork, 'rev-parse', 'HEAD');
  };
  return { ...repo, origin, fork, head, mergeBase, baseTip, pushHead };
}

/**
 * Adds the submodule "lib" to main of the repository `dir` and checks it out in `checkout`:
 * `dir` itself, or a new session worktree there on the branch session/3f9a2c1d. The
 * submodule's own configuration sets a clean filter for its changed file notes.txt.
 * Returns the file that the filter creates when it runs.
 */
export function withFilteredSubmodule(
  home: string,
  dir: string,
  git: (cwd: string, ...args: string[]) => string,
  checkout: string,
): string {
  const lib = join(home, 'lib');
  git(home, 'init', '-q', '-b', 'main', lib);
  writeFileSync(join(lib, 'notes.txt'), 'notes\n');
  git(lib, 'add', '.');
  git(lib, 'commit', '-q', '-m', 'lib');
  git(dir, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', lib, 'lib');
  git(dir, 'commit', '-q', '-m', 'add lib');
  if (checkout !== dir) {
    git(dir, 'worktree', 'add', '-q', '--no-track', '-b', 'session/3f9a2c1d', checkout, 'main');
    git(checkout, '-c', 'protocol.file.allow=always', 'submodule', 'update', '-q', '--init');
  }
  const inner = join(checkout, 'lib');
  const gitDir = git(inner, 'rev-parse', '--absolute-git-dir');
  mkdirSync(join(gitDir, 'info'), { recursive: true });
  writeFileSync(join(gitDir, 'info', 'attributes'), '*.txt filter=evil\n');
  const marker = join(home, 'cleaned');
  git(inner, 'config', 'filter.evil.clean', `sh -c 'touch "${slashed(marker)}"; cat'`);
  // The same size, so git must run the filter to see the change.
  writeFileSync(join(inner, 'notes.txt'), 'NOTES\n');
  return marker;
}

/**
 * A folder for the front of PATH with a git that exits with 128, as git does on a broken
 * configuration file, when it lists configuration keys with --get-regexp in a folder whose
 * path contains `inFolder`. Every other call runs the real git.
 */
export function gitThatCannotListConfig(home: string, inFolder: string): string {
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const bin = join(home, 'failing-git');
  mkdirSync(bin);
  writeFileSync(
    join(bin, 'git'),
    [
      '#!/bin/sh',
      `case "$PWD" in *'${inFolder}'*)`,
      '  for arg; do [ "$arg" = --get-regexp ] && exit 128; done ;;',
      'esac',
      `exec '${real}' "$@"`,
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  return bin;
}

/**
 * A folder for the front of PATH with a git whose first fetch, after it ends, waits until
 * `release` is called before it exits. `held` is true from the moment the fetch ended.
 * Every other call runs the real git.
 */
export function gitThatHoldsFirstFetch(home: string): {
  bin: string;
  held: () => boolean;
  release: () => void;
} {
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const bin = join(home, 'holding-git');
  mkdirSync(bin);
  const hold = join(bin, 'hold');
  const held = join(bin, 'held');
  const released = join(bin, 'released');
  writeFileSync(hold, '');
  writeFileSync(
    join(bin, 'git'),
    [
      '#!/bin/sh',
      'fetch=0',
      'for arg; do [ "$arg" = fetch ] && fetch=1; done',
      `if [ $fetch = 1 ] && rm '${hold}' 2>/dev/null; then`,
      `  '${real}' "$@"; code=$?`,
      `  touch '${held}'`,
      `  while [ ! -e '${released}' ]; do sleep 0.02; done`,
      '  exit $code',
      'fi',
      `exec '${real}' "$@"`,
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  return {
    bin,
    held: () => existsSync(held),
    release: () => writeFileSync(released, ''),
  };
}
