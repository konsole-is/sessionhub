import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
