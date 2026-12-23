import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GIT_HOOK_NAMES, hookEnv, installGitHooks, MARKER_FILE } from './hooks.ts';
import { worktreeMaker } from './git-worktrees.ts';
import { windowsLacks } from '../../../../test/platform.ts';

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

/**
 * A repository with one commit, and a hooks folder of sessionhub. The repository is in a
 * folder called name.
 */
function setup(name = 'repo') {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'sessionhub-hooks-')));
  const dir = join(top, name);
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
      expect(existsSync(join(hooks, name))).toBe(true);
      // git on Windows runs a hook without an execute bit.
      if (!windowsLacks('file modes')) expect(statSync(join(hooks, name)).mode & 0o111).not.toBe(0);
    }
    expect(GIT_HOOK_NAMES).toContain('post-checkout');
    expect(GIT_HOOK_NAMES).not.toContain('push-to-checkout');
  });
});

describe('the marker of a new worktree', () => {
  it.each([false, true])(
    'forwards the hook despite an abandoned lock and preserves any claim (exists: %s)',
    (exists) => {
      const { top, dir, plain, agent } = setup();
      const path = join(top, 'wt');
      plain('worktree', 'add', '-q', path, '-b', 'feat/b');
      const marker = join(dir, '.git', 'worktrees', 'wt', MARKER_FILE);
      mkdirSync(marker + '.lock');
      if (exists) writeFileSync(marker, 'current\n');
      hook(join(dir, '.git', 'hooks'), 'post-checkout', 'echo forwarded >&2');
      const result = agent(['hook', 'run', 'post-checkout', '--', '0000', 'abcd', '1'], {}, path);
      expect(result.status).toBe(0);
      expect(result.stderr).toContain('forwarded');
      if (exists) expect(readFileSync(marker, 'utf8')).toBe('current\n');
      else expect(readFileSync(marker, 'utf8')).toBe('s-1\n');
      expect(existsSync(marker + '.lock')).toBe(true);
    },
  );

  it.each([false, true])(
    'claims without hard links and preserves a concurrent owner (%s)',
    async (race) => {
      const { top, plain, agent, hooks } = setup();
      const path = join(top, 'wt');
      plain('worktree', 'add', '-q', path, '-b', 'feat/b');
      const script = join(hooks, 'post-checkout');
      const failure = race ? 'ln() { echo other > "$marker"; return 1; }' : 'ln() { return 1; }';
      writeFileSync(
        script,
        readFileSync(script, 'utf8').replace('#!/bin/sh', '#!/bin/sh\n' + failure),
      );
      const result = agent(['hook', 'run', 'post-checkout', '--', '0000', 'abcd', '1'], {}, path);
      expect(result.status).toBe(0);
      expect(await worktreeMaker(path)).toBe(race ? 'other' : 's-1');
    },
  );

  it('leaves only the winning claim when two hooks publish without hard links', () => {
    const { top, dir, plain, agent, hooks } = setup();
    const path = join(top, 'wt');
    plain('worktree', 'add', '-q', path, '-b', 'feat/b');
    const script = join(hooks, 'post-checkout');
    const compete = `ln() { return 1; }
mv() {
  if [ "$1" = -T ]; then return 1; fi
  mkdir "$marker" && echo other > "$marker/owner"
  command mv "$@"
}`;
    writeFileSync(
      script,
      readFileSync(script, 'utf8').replace('#!/bin/sh', '#!/bin/sh\n' + compete),
    );
    const result = agent(['hook', 'run', 'post-checkout', '--', '0000', 'abcd', '1'], {}, path);
    expect(result.status).toBe(0);
    const marker = join(dir, '.git', 'worktrees', 'wt', MARKER_FILE);
    expect(readdirSync(marker)).toEqual(['owner']);
    expect(readFileSync(join(marker, 'owner'), 'utf8')).toBe('other\n');
  });

  it('cleans up a failed marker write and lets the next hook claim it', () => {
    const { top, dir, plain, agent, hooks } = setup();
    const path = join(top, 'wt');
    plain('worktree', 'add', '-q', path, '-b', 'feat/b');
    const gitDir = join(dir, '.git', 'worktrees', 'wt');
    const args = ['hook', 'run', 'post-checkout', '--', '0000', 'abcd', '1'];
    const script = join(hooks, 'post-checkout');
    const original = readFileSync(script, 'utf8');
    writeFileSync(script, original.replace('#!/bin/sh', '#!/bin/sh\nprintf() { return 1; }'));
    expect(agent(args, {}, path).status).toBe(0);
    expect(readdirSync(gitDir).filter((name) => name.startsWith(MARKER_FILE))).toEqual([]);
    const failPublish =
      'ln() { return 1; }\nmv() { return 1; }\nprintf() { if [ -s "$owner" ]; then echo partial; return 1; fi; command printf "$@"; }';
    writeFileSync(script, original.replace('#!/bin/sh', '#!/bin/sh\n' + failPublish));
    expect(agent(args, {}, path).status).toBe(0);
    expect(readdirSync(gitDir).filter((name) => name.startsWith(MARKER_FILE))).toEqual([]);
    writeFileSync(script, original);
    expect(agent(args, {}, path).status).toBe(0);
    expect(readFileSync(join(gitDir, MARKER_FILE), 'utf8')).toBe('s-1\n');
  });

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

  it('run in a linked worktree, where git names their folder by its full path', () => {
    const { top, dir, agent } = setup();
    hook(join(dir, '.git', 'hooks'), 'pre-commit', 'echo "own hook ran" >&2');
    agent(['worktree', 'add', '-q', join(top, 'wt'), '-b', 'feat/b']);
    const result = agent(['commit', '-q', '--allow-empty', '-m', 'b'], {}, join(top, 'wt'));
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('own hook ran');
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

describe('pre-push in an agent terminal', () => {
  /**
   * The setup, a bare remote called origin, and a pre-push hook of the repository that
   * writes its arguments and input to stderr.
   */
  function pushSetup(name?: string) {
    const repo = setup(name);
    repo.plain('init', '-q', '--bare', join(repo.top, 'remote.git'));
    repo.plain('remote', 'add', 'origin', join(repo.top, 'remote.git'));
    hook(join(repo.dir, '.git', 'hooks'), 'pre-push', '{ echo "own pre-push ran: $1"; cat; } >&2');
    return repo;
  }

  it('refuses a session/ branch when SESSIONHUB_SESSION is set', () => {
    const { plain, agent } = pushSetup();
    plain('switch', '-q', '-c', 'session/abc12345');
    const result = agent(['push', '-q', 'origin', 'session/abc12345']);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(
      'sessionhub: the branch session/abc12345 still has its placeholder name.',
    );
    expect(result.stderr).toContain('git branch -m');
    expect(result.stderr).not.toContain('own pre-push ran');
  });

  it('refuses a push to a remote session/ ref', () => {
    const { plain, agent } = pushSetup();
    plain('switch', '-q', '-c', 'feat/widgets');
    const result = agent(['push', '-q', 'origin', 'feat/widgets:session/abc12345']);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('the branch session/abc12345 still has its placeholder name');
    expect(result.stderr).not.toContain('own pre-push ran');
  });

  it('refuses a push of HEAD from a session/ branch to another remote name', () => {
    const { plain, agent } = pushSetup();
    plain('switch', '-q', '-c', 'session/abc12345');
    const result = agent(['push', '-q', 'origin', 'HEAD:feat/widgets']);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('the branch session/abc12345 still has its placeholder name');
    expect(plain('ls-remote', '--heads', 'origin')).toBe('');
  });

  it('forwards a push of HEAD from a renamed branch', () => {
    const { plain, agent } = pushSetup();
    plain('switch', '-q', '-c', 'feat/widgets');
    const result = agent(['push', '-q', 'origin', 'HEAD:feat/widgets']);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('own pre-push ran: origin');
  });

  it('forwards a renamed branch, with its arguments and input, to the hook of the repository', () => {
    const { plain, agent } = pushSetup();
    plain('switch', '-q', '-c', 'session/abc12345');
    plain('branch', '-m', 'feat/widgets');
    const sha = plain('rev-parse', 'HEAD');
    const result = agent(['push', '-q', 'origin', 'feat/widgets']);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('own pre-push ran: origin');
    expect(result.stderr).toContain(`refs/heads/feat/widgets ${sha} refs/heads/feat/widgets `);
  });

  it('forwards a session/ branch as before when SESSIONHUB_SESSION is not set', () => {
    const { plain, agent } = pushSetup();
    plain('switch', '-q', '-c', 'session/abc12345');
    const result = agent(['push', '-q', 'origin', 'session/abc12345'], { SESSIONHUB_SESSION: '' });
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('own pre-push ran: origin');
    expect(result.stderr).toContain('refs/heads/session/abc12345');
  });

  it('lets an agent delete a session/ branch from the remote', () => {
    const { plain, agent } = pushSetup();
    plain('push', '-q', '--no-verify', 'origin', 'main:session/abc12345');
    const result = agent(['push', '-q', 'origin', '--delete', 'session/abc12345']);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('own pre-push ran: origin');
    expect(plain('ls-remote', '--heads', 'origin')).not.toContain('session/');
  });

  it('works in a repository path with spaces and non-ASCII characters', () => {
    const { plain, agent } = pushSetup('my répo');
    plain('switch', '-q', '-c', 'session/abc12345');
    const refused = agent(['push', '-q', 'origin', 'session/abc12345']);
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain('still has its placeholder name');
    plain('branch', '-m', 'feat/widgets');
    const pushed = agent(['push', '-q', 'origin', 'feat/widgets']);
    expect(pushed.status).toBe(0);
    expect(pushed.stderr).toContain('own pre-push ran: origin');
  });
});
