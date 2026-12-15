import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GIT_HOOK_NAMES, hookEnv, installGitHooks, MARKER_FILE } from './hooks.ts';

/** The environment of a git command in a test: no global or system configuration. */
function baseEnv(extra: Record<string, string> = {}): Record<string, string> {
  return {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: tmpdir(),
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
    ...extra,
  };
}

/** A repository with one commit, and a hooks folder of sessionhub. */
function setup() {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'sessionhub-hooks-')));
  const dir = join(top, 'repo');
  const hooks = join(top, 'state', 'git-hooks');
  mkdirSync(dir);
  installGitHooks(hooks);
  const plain = (...args: string[]) =>
    execFileSync('git', args, { cwd: dir, env: baseEnv(), encoding: 'utf8' }).trim();
  plain('init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'a.txt'), 'a\n');
  plain('add', '.');
  plain('commit', '-q', '-m', 'init');
  /** Runs git as an agent terminal of session s-1 would, and returns its result. */
  const agent = (args: string[], extra: Record<string, string> = {}, cwd = dir) =>
    spawnSync('git', args, {
      cwd,
      env: hookEnv(baseEnv({ SESSIONHUB_SESSION: 's-1', ...extra }), hooks),
      encoding: 'utf8',
    });
  return { top, dir, hooks, plain, agent };
}

function hook(dir: string, name: string, body: string) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(dir, name), 0o755);
}

describe('hookEnv', () => {
  it('adds core.hooksPath as the next configuration entry of the environment', () => {
    expect(hookEnv({ PATH: '/bin' }, '/state/git-hooks')).toEqual({
      PATH: '/bin',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'core.hooksPath',
      GIT_CONFIG_VALUE_0: '/state/git-hooks',
    });
  });

  it('keeps the entries that the environment already has', () => {
    const env = hookEnv(
      { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.name', GIT_CONFIG_VALUE_0: 'Kept' },
      '/h',
    );
    expect(env).toMatchObject({
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: 'user.name',
      GIT_CONFIG_KEY_1: 'core.hooksPath',
      GIT_CONFIG_VALUE_1: '/h',
    });
  });
});

describe('installGitHooks', () => {
  it('writes an executable script for each hook name, and can run again', () => {
    const { hooks } = setup();
    installGitHooks(hooks);
    for (const name of GIT_HOOK_NAMES) {
      expect(statSync(join(hooks, name)).mode & 0o111).not.toBe(0);
    }
    expect(GIT_HOOK_NAMES).toContain('post-checkout');
    expect(GIT_HOOK_NAMES).not.toContain('push-to-checkout');
  });
});

describe('the marker of a new worktree', () => {
  it('names the session that made the worktree, in its private git folder', () => {
    const { top, dir, agent } = setup();
    const result = agent(['worktree', 'add', '-q', join(top, 'wt'), '-b', 'feat/b']);
    expect(result.status).toBe(0);
    expect(readFileSync(join(dir, '.git', 'worktrees', 'wt', MARKER_FILE), 'utf8')).toBe('s-1\n');
    expect(existsSync(join(top, 'wt', MARKER_FILE))).toBe(false);
  });

  it('writes no marker for a switch of branch, or without a session', () => {
    const { top, dir, agent } = setup();
    expect(agent(['switch', '-q', '-c', 'feat/c']).status).toBe(0);
    expect(existsSync(join(dir, '.git', MARKER_FILE))).toBe(false);
    agent(['worktree', 'add', '-q', join(top, 'wt'), '-b', 'feat/b'], { SESSIONHUB_SESSION: '' });
    expect(existsSync(join(dir, '.git', 'worktrees', 'wt', MARKER_FILE))).toBe(false);
  });

  it('writes no marker into a clone', () => {
    const { top, dir, agent } = setup();
    expect(agent(['clone', '-q', dir, join(top, 'clone')], {}, top).status).toBe(0);
    expect(existsSync(join(top, 'clone', '.git', MARKER_FILE))).toBe(false);
  });
});

describe('the hooks of the repository', () => {
  it('still run, and their exit code still stops the commit', () => {
    const { dir, agent } = setup();
    hook(join(dir, '.git', 'hooks'), 'pre-commit', 'echo "own hook ran" >&2; exit 1');
    writeFileSync(join(dir, 'b.txt'), 'b\n');
    agent(['add', '.']);
    const result = agent(['commit', '-q', '-m', 'b']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('own hook ran');
  });

  it('run from the folder that the repository sets in core.hooksPath', () => {
    const { dir, plain, agent } = setup();
    hook(join(dir, '.husky'), 'pre-commit', 'echo "husky ran" >&2');
    plain('config', 'core.hooksPath', '.husky');
    writeFileSync(join(dir, 'b.txt'), 'b\n');
    agent(['add', '.']);
    const result = agent(['commit', '-q', '-m', 'b']);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('husky ran');
  });

  it('get their arguments and input', () => {
    const { dir, agent } = setup();
    hook(
      join(dir, '.git', 'hooks'),
      'commit-msg',
      'grep -q "^b-message$" "$1" || { echo "no message" >&2; exit 1; }',
    );
    writeFileSync(join(dir, 'b.txt'), 'b\n');
    agent(['add', '.']);
    expect(agent(['commit', '-q', '-m', 'b-message']).status).toBe(0);
  });

  it('keep the configuration entries that were in the environment before', () => {
    const { top, dir, agent } = setup();
    hook(join(top, 'own-hooks'), 'pre-commit', 'echo "env hook ran" >&2');
    const before = {
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: 'core.hooksPath',
      GIT_CONFIG_VALUE_0: join(top, 'own-hooks'),
      GIT_CONFIG_KEY_1: 'test.kept',
      GIT_CONFIG_VALUE_1: 'yes',
    };
    expect(agent(['config', '--get', 'test.kept'], before).stdout.trim()).toBe('yes');
    writeFileSync(join(dir, 'b.txt'), 'b\n');
    agent(['add', '.']);
    const result = agent(['commit', '-q', '-m', 'b'], before);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('env hook ran');
  });

  it('still run when a tool passes on the git variables but drops the variables of sessionhub', () => {
    const { top, dir, hooks } = setup();
    hook(join(dir, '.git', 'hooks'), 'pre-commit', 'echo "own hook ran" >&2; exit 1');
    writeFileSync(join(dir, 'b.txt'), 'b\n');
    const env = hookEnv(
      baseEnv({
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'test.kept',
        GIT_CONFIG_VALUE_0: 'yes',
      }),
      // Another spelling of the same folder, as a tool that resolves paths can pass it on.
      join(top, 'state', '.', 'git-hooks'),
    );
    const gitOnly = Object.fromEntries(
      Object.entries(env).filter(([key]) => !key.startsWith('SESSIONHUB_')),
    );
    const run = (...args: string[]) =>
      spawnSync('git', args, { cwd: dir, env: gitOnly, encoding: 'utf8' });
    expect(hooks).toBe(join(top, 'state', 'git-hooks'));
    run('add', '.');
    const result = run('commit', '-q', '-m', 'b');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('own hook ran');
  });
});
