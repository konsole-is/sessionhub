import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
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
