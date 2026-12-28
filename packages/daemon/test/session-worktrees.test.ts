import { execFileSync, type ChildProcess } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { delimiter, join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { geminiPreparer } from '../src/agents/gemini-trust.ts';
import { FIRST_SNAPSHOT_WAIT_MS, type DaemonOptions } from '../src/daemon.ts';
import * as gitCommands from '../src/git/git.ts';
import * as processes from '../src/processes/stop-tree.ts';
import * as sessionPrograms from '../src/pty/session-programs.ts';
import type { TerminalHost } from '../src/pty/terminal-host.ts';
import * as worktreeFiles from '../src/worktrees/copy-ignored-files.ts';
import * as folderUse from '../src/worktrees/folders-in-use.ts';
import { MARKER_FILE } from '../src/worktrees/hooks.ts';
import { readMainCheckout } from '../src/worktrees/main-checkout-watch.ts';
import * as sessionWorktrees from '../src/worktrees/session-worktree.ts';
import { slashed } from '../../../test/platform.ts';
import { gitTestEnv } from '../src/worktrees/test-repo.ts';
import { writeProgram } from './fake-program.ts';
import { fakeAgentCommand, sessionRecord } from './helpers.ts';
import { waitFor } from './review-daemon.ts';
import {
  client,
  daemon,
  daemonEnv,
  gitRepo,
  home,
  hookEvent,
  linkedWorktree,
  paths,
  replacePaths,
  repo,
  restartDaemon,
  setConfig,
  snapshotTime,
  startDaemon,
  useDaemon,
} from './daemon-suite.ts';

describe('session worktrees', () => {
  useDaemon();

  describe('in a session worktree', () => {
    const turnOn = (copyFiles = ['.env']) =>
      setConfig({
        worktrees: {
          startSessionsInWorktree: true,
          path: '{repoParent}/{repo}-{id}',
          copyFiles,
          repositories: {},
        },
      });
    const activityOf = (sessionId: string) =>
      daemon.store.activityOf([sessionId]).map((entry) => entry.text);
    const shortOf = (sessionId: string) => sessionId.replaceAll('-', '').slice(0, 8);

    it('starts a session in a main checkout in a new session worktree', async () => {
      await turnOn();
      writeFileSync(join(repo, '.gitignore'), '.env\n');
      const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env: gitTestEnv });
      git('add', '.gitignore');
      git('commit', '-q', '-m', 'ignore .env');
      writeFileSync(join(repo, '.env'), 'A=1\n');
      const session = await client.request('sessions.create', { cwd: repo });
      const folder = join(home, `repo-${shortOf(session.id)}`);
      expect(session.cwd).toBe(realpathSync(folder));
      expect(daemon.store.getSession(session.id)?.createdWorktree).toMatchObject({
        path: session.cwd,
        branch: `session/${shortOf(session.id)}`,
        baseRef: 'main',
      });
      const activity = activityOf(session.id).join('\n');
      expect(activity).toContain('main');
      expect(activity).toContain('.env');
      const [terminal] = await client.request('terminals.list', { sessionId: session.id });
      expect(terminal!.cwd).toBe(session.cwd);
    });

    it('warns at the first hook about a main checkout edit made right after the start', async () => {
      await restartDaemon(() => {}, {
        readMainCheckout: async (main) => {
          await new Promise((done) => setTimeout(done, 400));
          return readMainCheckout(main);
        },
      });
      await turnOn();
      const session = await client.request('sessions.create', { cwd: repo });
      writeFileSync(join(repo, 'backup.sh'), 'echo backup\n');
      const answer = await client.request(
        'hooks.event',
        hookEvent('Stop', {}, { sessionEnv: session.id }),
      );
      const output = JSON.parse(answer!.stdout) as { decision: string; reason: string };
      expect(output.decision).toBe('block');
      expect(output.reason).toContain('backup.sh');
    });

    it('waits for the first snapshot of the main checkout at most its limit', async () => {
      let release = () => {};
      const hold = new Promise<void>((done) => (release = done));
      await restartDaemon(() => {}, {
        readMainCheckout: async (main) => {
          await hold;
          return readMainCheckout(main);
        },
      });
      await turnOn();
      const started = Date.now();
      await client.request('sessions.create', { cwd: repo });
      const took = Date.now() - started;
      release();
      expect(took).toBeGreaterThanOrEqual(FIRST_SNAPSHOT_WAIT_MS - 50);
      expect(took).toBeLessThan(FIRST_SNAPSHOT_WAIT_MS + 6000);
    });

    it('starts in the main checkout when inMainCheckout is set', async () => {
      await turnOn();
      const session = await client.request('sessions.create', { cwd: repo, inMainCheckout: true });
      expect(session.cwd).toBe(repo);
      expect(daemon.store.getSession(session.id)?.createdWorktree).toBeNull();
    });

    it('starts in the main checkout when the setting is off for the repository', async () => {
      await setConfig({
        worktrees: {
          startSessionsInWorktree: true,
          path: '{repoParent}/{repo}-{id}',
          copyFiles: [],
          repositories: { [repo]: { startSessionsInWorktree: false } },
        },
      });
      const session = await client.request('sessions.create', { cwd: repo });
      expect(session.cwd).toBe(repo);
      expect(daemon.store.getSession(session.id)?.createdWorktree).toBeNull();
    });

    it('starts in a linked worktree in place and writes the marker', async () => {
      await turnOn();
      const linked = join(home, 'linked');
      execFileSync('git', ['worktree', 'add', '-q', linked, '-b', 'linked'], { cwd: repo });
      const session = await client.request('sessions.create', { cwd: linked });
      expect(session.cwd).toBe(realpathSync(linked));
      expect(daemon.store.getSession(session.id)?.createdWorktree).toBeNull();
      expect(readFileSync(join(repo, '.git/worktrees/linked', MARKER_FILE), 'utf8').trim()).toBe(
        session.id,
      );
    });

    it('keeps the marker of a live session that holds the linked worktree', async () => {
      await turnOn();
      const linked = join(home, 'linked');
      execFileSync('git', ['worktree', 'add', '-q', linked, '-b', 'linked'], { cwd: repo });
      const first = await client.request('sessions.create', { cwd: linked });
      await client.request('sessions.create', { cwd: linked });
      expect(readFileSync(join(repo, '.git/worktrees/linked', MARKER_FILE), 'utf8').trim()).toBe(
        first.id,
      );
    });

    it('asks first when a live session works in the linked worktree, and only when asked to', async () => {
      await turnOn();
      const linked = join(home, 'linked');
      execFileSync('git', ['worktree', 'add', '-q', linked, '-b', 'linked'], { cwd: repo });
      await client.request('sessions.create', { cwd: linked, title: 'Login bug' });
      const before = daemon.store.listSessions().length;
      await expect(
        client.request('sessions.create', { cwd: linked, warnIfWorktreeInUse: true }),
      ).rejects.toMatchObject({
        code: 'worktree_in_use',
        message: expect.stringContaining('Login bug'),
      });
      expect(daemon.store.listSessions()).toHaveLength(before);
      const session = await client.request('sessions.create', { cwd: linked });
      expect(session.cwd).toBe(realpathSync(linked));
    });

    it('rejects with worktree_failed and stores no session when the creation fails', async () => {
      await turnOn();
      const empty = join(home, 'empty');
      mkdirSync(empty);
      execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: empty });
      await expect(client.request('sessions.create', { cwd: empty })).rejects.toMatchObject({
        code: 'worktree_failed',
      });
      expect(daemon.store.listSessions()).toEqual([]);
    });

    it('gives a child session that spawn_session starts in a main checkout a worktree', async () => {
      await turnOn();
      const parent = await client.request('sessions.create', { cwd: repo, inMainCheckout: true });
      const { text } = await client.request('mcp.call', {
        caller: { sessionEnv: parent.id, parentPid: 0 },
        tool: 'spawn_session',
        args: { cwd: repo, prompt: 'Build the page.' },
      });
      const child = daemon.store.childrenOf(parent.id)[0]!;
      expect(child.createdWorktree?.branch).toBe(`session/${shortOf(child.id)}`);
      expect(child.cwd).toBe(child.createdWorktree?.path);
      expect(text).toContain(child.cwd);
    });

    it('refuses a sibling launch into a busy worktree and gives a fresh branch from the main checkout', async () => {
      await turnOn();
      const session = await daemon.sessions.create({ cwd: repo });
      const start = (cwd: string) =>
        daemon.mcp.call({ sessionEnv: session.id, parentPid: 0 }, 'spawn_sibling_session', {
          placement: 'root',
          cwd,
          prompt: 'Improve the docs',
        });
      await expect(start('.')).rejects.toMatchObject({ code: 'worktree_in_use' });
      const reply = await start(repo);
      const root = daemon.sessions.get(/Started session (\S+) /.exec(reply)![1]!);
      expect(root.createdWorktree?.branch).toBe(`session/${shortOf(root.id)}`);
      expect(root.cwd).not.toBe(session.cwd);
      expect(reply).toContain(root.cwd);
    });

    it('refuses a sibling launch while an ended session has a live shell in the worktree', async () => {
      await restartDaemon(() => {}, { processFolders: async () => [] });
      await turnOn();
      const owner = await daemon.sessions.create({ cwd: repo });
      await daemon.sessions.stop(owner.id);
      const shell = await daemon.sessions.openShell(owner.id);
      const caller = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
      const start = () =>
        daemon.mcp.call({ sessionEnv: caller.id, parentPid: 0 }, 'spawn_sibling_session', {
          placement: 'root',
          cwd: owner.cwd,
          prompt: 'Improve search',
        });
      await expect(start()).rejects.toMatchObject({ code: 'worktree_in_use' });
      daemon.sessions.closeTerminal(shell.id);
      await waitFor(() => !folderUse.isHeldOpen(owner.cwd));
      await expect(start()).resolves.toContain(owner.cwd);
    });

    it('refuses a sibling launch in a submodule of an occupied linked worktree', async () => {
      await restartDaemon(() => {}, { processFolders: async () => [] });
      await turnOn();
      const owner = await daemon.sessions.create({ cwd: repo });
      execFileSync(
        'git',
        ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', repo, 'lib'],
        {
          cwd: owner.cwd,
          env: gitTestEnv,
        },
      );
      await expect(
        daemon.mcp.call({ sessionEnv: owner.id, parentPid: 0 }, 'spawn_sibling_session', {
          placement: 'root',
          cwd: 'lib',
          prompt: 'Improve search',
        }),
      ).rejects.toMatchObject({ code: 'worktree_in_use' });
    });

    it('refuses a sibling launch while an external process works inside a linked checkout', async () => {
      const linked = join(home, 'manual');
      execFileSync('git', ['worktree', 'add', '-q', linked, '-b', 'manual'], { cwd: repo });
      mkdirSync(join(linked, 'nested'));
      const marker = join(repo, '.git/worktrees/manual', MARKER_FILE);
      writeFileSync(marker, 'previous-owner\n');
      const folders = [realpathSync(join(linked, 'nested'))];
      await restartDaemon(() => {}, { processFolders: async () => folders });
      const caller = await daemon.sessions.create({ cwd: repo });
      const start = () =>
        daemon.mcp.call({ sessionEnv: caller.id, parentPid: 0 }, 'spawn_sibling_session', {
          placement: 'root',
          cwd: linked,
          prompt: 'Improve search',
        });
      await expect(start()).rejects.toMatchObject({ code: 'worktree_in_use' });
      expect(readFileSync(marker, 'utf8').trim()).toBe('previous-owner');
      folders.pop();
      await expect(start()).resolves.toContain(realpathSync(linked));
    });

    const addIgnoredEnv = (cwd: string) => {
      const git = (...args: string[]) => execFileSync('git', args, { cwd, env: gitTestEnv });
      writeFileSync(join(cwd, '.gitignore'), '.env\n');
      git('add', '.gitignore');
      git('commit', '-q', '-m', 'ignore .env');
      writeFileSync(join(cwd, '.env'), 'LOCAL=1\n');
    };

    it.each(['occupied', 'unreadable'])(
      'keeps the checkout without copying secrets inside an %s enclosing checkout',
      async (condition) => {
        await restartDaemon(() => {}, { processFolders: async () => [] });
        await turnOn();
        const owner = await daemon.sessions.create({ cwd: repo });
        const nested = join(owner.cwd, 'nested');
        mkdirSync(nested);
        gitRepo(nested);
        addIgnoredEnv(nested);
        if (condition === 'unreadable') writeFileSync(join(repo, '.git', 'config'), '[core\n');
        const before = readdirSync(owner.cwd).sort();
        await expect(
          daemon.mcp.call({ sessionEnv: owner.id, parentPid: 0 }, 'spawn_sibling_session', {
            placement: 'root',
            cwd: nested,
            prompt: 'Improve search',
          }),
        ).rejects.toMatchObject({
          code: condition === 'occupied' ? 'worktree_in_use' : 'worktree_failed',
        });
        const added = readdirSync(owner.cwd).filter((entry) => !before.includes(entry));
        expect(added).toHaveLength(1);
        expect(existsSync(join(owner.cwd, added[0]!, '.env'))).toBe(false);
        expect(readFileSync(join(nested, '.env'), 'utf8')).toBe('LOCAL=1\n');
        expect(
          execFileSync('git', ['branch', '--list', 'session/*'], { cwd: nested, encoding: 'utf8' }),
        ).toMatch(/session\/[a-f0-9]{8}/);
        expect(daemon.store.listSessions()).toHaveLength(1);
      },
    );

    it('copies ignored files and reports them after a sibling launch is admitted', async () => {
      await turnOn();
      addIgnoredEnv(repo);
      const owner = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
      const sibling = await daemon.sessions.create({ cwd: repo }, 'agent', { siblingOf: owner.id });
      expect(readFileSync(join(sibling.cwd, '.env'), 'utf8')).toBe('LOCAL=1\n');
      expect(activityOf(sibling.id)).toContain('Copied from the main checkout: .env');
    });

    it('lists skipped .gitignore files in Activity alongside the files copied for a sibling', async () => {
      await turnOn(['.gitignore', '.env']);
      writeFileSync(join(repo, '.git/info/exclude'), '.gitignore\n.env\n');
      mkdirSync(join(repo, 'config'));
      writeFileSync(join(repo, '.gitignore'), '.env\n');
      writeFileSync(join(repo, 'config/.gitignore'), '.env\n');
      writeFileSync(join(repo, '.env'), 'LOCAL=1\n');
      const owner = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
      const sibling = await daemon.sessions.create({ cwd: repo }, 'agent', { siblingOf: owner.id });
      const activity = activityOf(sibling.id);
      expect(activity).toContain(
        'Skipped .gitignore, config/.gitignore to preserve the destination’s ignore rules.',
      );
      expect(activity).toContain('Copied from the main checkout: .env');
    });

    it.each([true, false])(
      'starts a sibling on older Git without a known system config path (destination ignores file: %s)',
      async (ignored) => {
        await turnOn(['.gitignore', '.env']);
        mkdirSync(join(repo, 'config'));
        writeFileSync(join(repo, '.git/info/exclude'), 'config/.gitignore\n');
        writeFileSync(join(repo, 'config/.gitignore'), '.env\n');
        if (ignored) addIgnoredEnv(repo);
        else {
          writeFileSync(join(repo, '.gitignore'), '!.env\n');
          execFileSync('git', ['add', '.gitignore'], { cwd: repo, env: gitTestEnv });
          execFileSync('git', ['commit', '-qm', 'include .env'], { cwd: repo, env: gitTestEnv });
          writeFileSync(join(repo, '.gitignore'), '.env\n');
          writeFileSync(join(repo, '.env'), 'LOCAL=1\n');
        }
        const owner = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
        const tryGit = gitCommands.tryGit;
        const spy = vi
          .spyOn(gitCommands, 'tryGit')
          .mockImplementation(async (dir, args, env) =>
            args.includes('GIT_CONFIG_SYSTEM') || args.includes('--system')
              ? null
              : tryGit(dir, args, env),
          );
        vi.stubEnv('GIT_CONFIG_SYSTEM', undefined);
        vi.stubEnv('GIT_CONFIG_NOSYSTEM', undefined);
        try {
          const reply = await daemon.mcp.call(
            { sessionEnv: owner.id, parentPid: 0 },
            'spawn_sibling_session',
            {
              placement: 'root',
              cwd: repo,
              prompt: 'Check the setup.',
            },
          );
          const sibling = daemon.sessions.get(/Started session (\S+) /.exec(reply)![1]!);
          const warning =
            'Skipped .env because Git could not identify the system configuration file.';
          const rules = 'Skipped config/.gitignore to preserve the destination’s ignore rules.';
          expect(activityOf(sibling.id)).toContain(rules);
          expect(reply).toContain(rules);
          if (ignored) expect(reply).toContain(warning);
          else expect(reply).not.toContain(warning);
          expect(existsSync(join(sibling.cwd, '.env'))).toBe(false);
          expect(activityOf(sibling.id)).toContain(
            ignored
              ? warning
              : 'Did not copy, because the session worktree does not ignore them: .env',
          );
        } finally {
          spy.mockRestore();
          vi.unstubAllEnvs();
        }
      },
    );

    it('copies no ignored files when another process enters during the destination check', async () => {
      const folders: string[] = [];
      await restartDaemon(() => {}, { processFolders: async () => [...folders] });
      await turnOn();
      addIgnoredEnv(repo);
      const caller = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
      const prepare = worktreeFiles.prepareIgnoredFiles;
      const spy = vi
        .spyOn(worktreeFiles, 'prepareIgnoredFiles')
        .mockImplementationOnce(async (...args) => {
          const check = await prepare(...args);
          return async () => {
            const selection = await check();
            folders.push(args[1]);
            return selection;
          };
        });
      try {
        await expect(
          daemon.sessions.create({ cwd: repo }, 'agent', { siblingOf: caller.id }),
        ).rejects.toMatchObject({ code: 'worktree_in_use' });
        expect(existsSync(join(folders[0]!, '.env'))).toBe(false);
        expect(existsSync(join(folders[0]!, 'restore.go'))).toBe(true);
        expect(daemon.store.listSessions()).toHaveLength(1);
      } finally {
        spy.mockRestore();
      }
    });

    it('copies no ignored files when ignore rules change during the final process scan', async () => {
      let scans = 0;
      await restartDaemon(() => {}, {
        processFolders: async () => {
          if (++scans === 2) writeFileSync(join(linkedCheckout(), '.gitignore'), '!.env\n');
          return [];
        },
      });
      await turnOn();
      addIgnoredEnv(repo);
      const owner = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
      await expect(
        daemon.sessions.create({ cwd: repo }, 'agent', { siblingOf: owner.id }),
      ).rejects.toMatchObject({ code: 'worktree_failed' });
      expect(existsSync(join(linkedCheckout(), '.env'))).toBe(false);
    });

    it('skips a file that stops being ignored during a sibling launch', async () => {
      await restartDaemon(() => {}, {
        processFolders: async () => {
          writeFileSync(join(linkedCheckout(), '.gitignore'), '!.env\n');
          return [];
        },
      });
      await turnOn();
      addIgnoredEnv(repo);
      const owner = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
      const sibling = await daemon.sessions.create({ cwd: repo }, 'agent', { siblingOf: owner.id });
      expect(existsSync(join(sibling.cwd, '.env'))).toBe(false);
      expect(activityOf(sibling.id)).toContain(
        'Did not copy, because the session worktree does not ignore them: .env',
      );
      expect(activityOf(sibling.id)).not.toContain('Copied from the main checkout: .env');
    });

    it('reports the retained checkout when the selected file disappears before copying', async () => {
      const source = join(repo, '.env');
      await restartDaemon(() => {}, {
        processFolders: async () => {
          if (existsSync(source)) renameSync(source, join(repo, '.env.old'));
          return [];
        },
      });
      await turnOn();
      const owner = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
      addIgnoredEnv(repo);
      await expect(
        daemon.sessions.create({ cwd: repo }, 'agent', { siblingOf: owner.id }),
      ).rejects.toMatchObject({
        code: 'worktree_failed',
        message: expect.stringContaining('for manual cleanup'),
      });
      expect(daemon.store.listSessions()).toHaveLength(1);
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
      expect(git('branch', '--list', 'session/*')).toMatch(/session\/[a-f0-9]{8}/);
      expect(git('worktree', 'list', '--porcelain')).toContain(`worktree ${slashed(repo)}-`);
    });

    it('refuses an in-place sibling launch when the enclosing checkout is unreadable', async () => {
      const linked = join(home, 'manual');
      execFileSync('git', ['worktree', 'add', '-q', linked, '-b', 'manual'], { cwd: repo });
      const owner = await daemon.sessions.create({ cwd: linked });
      const nested = join(owner.cwd, 'nested');
      mkdirSync(nested);
      gitRepo(nested);
      writeFileSync(join(repo, '.git', 'config'), '[core\n');
      await expect(
        daemon.mcp.call({ sessionEnv: owner.id, parentPid: 0 }, 'spawn_sibling_session', {
          placement: 'root',
          cwd: nested,
          prompt: 'Improve search',
        }),
      ).rejects.toMatchObject({ code: 'worktree_failed' });
    });

    it('preserves an ended child’s marker on a root sibling launch before workspace registration', async () => {
      await restartDaemon(() => {}, { processFolders: async () => [] });
      const parent = await daemon.sessions.create({ cwd: repo });
      const child = await daemon.sessions.create({ cwd: repo, parentId: parent.id });
      await daemon.sessions.stop(child.id);
      const path = join(home, 'manual');
      execFileSync('git', ['worktree', 'add', '-q', path, '-b', 'manual'], { cwd: repo });
      const marker = join(repo, '.git/worktrees/manual', MARKER_FILE);
      writeFileSync(marker, child.id + '\n');
      expect(daemon.sessions.get(child.id).workspaces).toEqual([]);
      await expect(
        daemon.mcp.call({ sessionEnv: parent.id, parentPid: 0 }, 'spawn_sibling_session', {
          placement: 'root',
          cwd: path,
          prompt: 'Improve search',
        }),
      ).rejects.toMatchObject({ code: 'worktree_in_use' });
      expect(readFileSync(marker, 'utf8').trim()).toBe(child.id);
    });

    it.each(['direct', 'chained'])(
      'refuses a %s root sibling launch into an ended child’s tracked worktree',
      async (kind) => {
        await restartDaemon(() => {}, { processFolders: async () => [] });
        await turnOn();
        const parent = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
        const child = await daemon.sessions.create({ cwd: repo, parentId: parent.id });
        await daemon.sessions.stop(child.id);
        const caller =
          kind === 'direct'
            ? parent
            : await daemon.sessions.create({ cwd: repo, inMainCheckout: true }, 'agent', {
                siblingOf: parent.id,
              });
        await expect(
          daemon.mcp.call({ sessionEnv: caller.id, parentPid: 0 }, 'spawn_sibling_session', {
            placement: 'root',
            cwd: child.cwd,
            prompt: 'Improve search',
          }),
        ).rejects.toMatchObject({
          code: 'worktree_in_use',
          message: expect.stringContaining('fresh worktree'),
        });
      },
    );

    it.skipIf(process.platform === 'win32')(
      'follows a symlink before .. in a sibling launch path',
      async () => {
        const caller = await daemon.sessions.create({ cwd: repo });
        const target = join(home, 'target');
        mkdirSync(join(target, 'sub'), { recursive: true });
        gitRepo(target);
        symlinkSync(join(target, 'sub'), join(repo, 'link'));
        vi.stubEnv('HOME', repo);
        try {
          for (const cwd of ['link/..', `${repo}/link/..`, '~/link/..']) {
            const reply = await daemon.mcp.call(
              { sessionEnv: caller.id, parentPid: 0 },
              'spawn_sibling_session',
              { placement: 'root', cwd, prompt: 'Improve search' },
            );
            const started = daemon.sessions.get(/Started session (\S+) /.exec(reply)![1]!);
            expect(started.cwd).toBe(realpathSync(target));
            expect(daemon.sessions.agentTerminal(started.id)?.cwd).toBe(realpathSync(target));
          }
        } finally {
          vi.unstubAllEnvs();
        }
      },
    );

    it.skipIf(process.platform === 'win32').each(['absolute', 'relative'])(
      'rejects a sibling launch through a file (%s path)',
      async (kind) => {
        const caller = await daemon.sessions.create({ cwd: repo });
        writeFileSync(join(repo, 'file.txt'), 'text');
        await expect(
          daemon.mcp.call({ sessionEnv: caller.id, parentPid: 0 }, 'spawn_sibling_session', {
            placement: 'root',
            cwd: kind === 'absolute' ? `${repo}/file.txt/..` : 'file.txt/..',
            prompt: 'Improve search',
          }),
        ).rejects.toThrow(/not a folder/);
        expect(daemon.store.listSessions()).toHaveLength(1);
      },
    );

    it('refuses a sibling launch when Git cannot identify an occupied linked worktree', async () => {
      const linked = join(home, 'manual');
      execFileSync('git', ['worktree', 'add', '-q', linked, '-b', 'manual'], { cwd: repo });
      const session = await daemon.sessions.create({ cwd: linked });
      writeFileSync(join(repo, '.git', 'config'), '[core\n');
      await expect(
        daemon.mcp.call({ sessionEnv: session.id, parentPid: 0 }, 'spawn_sibling_session', {
          placement: 'root',
          cwd: '.',
          prompt: 'Improve search',
        }),
      ).rejects.toMatchObject({ code: 'worktree_failed' });
      expect(daemon.store.listSessions()).toHaveLength(1);
    });

    it('counts chained and concurrent independent starts against the original tree’s limit', async () => {
      const top = await daemon.sessions.create({ cwd: repo });
      const start = async (sessionEnv: string) => {
        const reply = await daemon.mcp.call({ sessionEnv, parentPid: 0 }, 'spawn_sibling_session', {
          placement: 'root',
          cwd: repo,
          prompt: 'Start independent work',
        });
        return /Started session (\S+) /.exec(reply)![1]!;
      };
      const next = await start(top.id);
      const child = await daemon.sessions.create({ cwd: repo, parentId: next });
      for (let i = 0; i < 8; i++) await start(top.id);
      const results = await Promise.allSettled([start(top.id), start(child.id)]);
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      await expect(start(next)).rejects.toThrow(/10 independent/);
      await daemon.sessions.stop(next);
      const replacing = daemon.sessions.create({ cwd: repo }, 'agent', { siblingOf: top.id });
      await expect(daemon.sessions.reopen(next)).rejects.toThrow(/10 independent/);
      const replacement = await replacing;
      await expect(daemon.sessions.reopen(next)).rejects.toThrow(/10 independent/);
      expect(daemon.sessions.get(next).state).toBe('ended');
      await daemon.sessions.stop(replacement.id);
      await expect(daemon.sessions.reopen(next)).resolves.toMatchObject({ id: next });
      await daemon.sessions.archive(next, 'archive');
      await expect(start(top.id)).resolves.toBeTruthy();
    });

    it('lets only one of two children start at once when one place is left', async () => {
      const parent = await client.request('sessions.create', { cwd: repo });
      for (let i = 0; i < 9; i++)
        daemon.store.insertSession(sessionRecord({ id: `child-${i}`, parentId: parent.id }));
      const results = await Promise.allSettled([
        daemon.sessions.create({ cwd: repo, prompt: 'A', parentId: parent.id }),
        daemon.sessions.create({ cwd: repo, prompt: 'B', parentId: parent.id }),
      ]);
      expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
      expect(daemon.store.childrenOf(parent.id)).toHaveLength(10);
    });

    it('starts no child, and removes its worktree, when the parent is archived meanwhile', async () => {
      await turnOn();
      const parent = await client.request('sessions.create', { cwd: repo, inMainCheckout: true });
      const child = daemon.sessions.create(
        { cwd: repo, prompt: 'Build the page.', parentId: parent.id },
        'agent',
      );
      // The start can fail before the archive ends.
      const refused = expect(child).rejects.toThrow(/archived/);
      await daemon.sessions.archive(parent.id, 'archive');
      await refused;
      expect(daemon.store.childrenOf(parent.id)).toEqual([]);
      expect(
        execFileSync('git', ['branch', '--list', 'session/*'], { cwd: repo, encoding: 'utf8' }),
      ).toBe('');
      expect(
        execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: repo, encoding: 'utf8' }),
      ).not.toContain(`worktree ${slashed(repo)}-`);
    });

    it('refuses a sibling launch into a new linked worktree before its creator is recorded', async () => {
      await restartDaemon(() => {}, { processFolders: async () => [] });
      await turnOn();
      const owner = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
      const prepare = worktreeFiles.prepareIgnoredFiles;
      let attempt: PromiseSettledResult<unknown> | undefined;
      const spy = vi
        .spyOn(worktreeFiles, 'prepareIgnoredFiles')
        .mockImplementationOnce(async (...args) => {
          [attempt] = await Promise.allSettled([
            daemon.sessions.create({ cwd: args[1] }, 'agent', { siblingOf: owner.id }),
          ]);
          return prepare(...args);
        });
      try {
        const creator = await daemon.sessions.create({ cwd: repo }, 'agent', {
          siblingOf: owner.id,
        });
        expect(attempt).toMatchObject({ status: 'rejected', reason: { code: 'worktree_in_use' } });
        expect(daemon.store.liveIndependentCount(owner.id)).toBe(1);
        await daemon.sessions.stop(creator.id);
        await expect(
          daemon.sessions.create({ cwd: creator.cwd }, 'agent', { siblingOf: owner.id }),
        ).resolves.toMatchObject({ cwd: creator.cwd });
      } finally {
        spy.mockRestore();
      }
    });

    it('rejects a workspace declaration while preparing a sibling launch', async () => {
      await turnOn();
      const owner = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
      const prepare = worktreeFiles.prepareIgnoredFiles;
      let declaration: PromiseSettledResult<unknown> | undefined;
      const spy = vi
        .spyOn(worktreeFiles, 'prepareIgnoredFiles')
        .mockImplementationOnce(async (...args) => {
          [declaration] = await Promise.allSettled([
            daemon.mcp.call({ sessionEnv: owner.id, parentPid: 0 }, 'declare_workspace', {
              path: args[1],
            }),
          ]);
          return prepare(...args);
        });
      try {
        const creator = await daemon.sessions.create({ cwd: repo }, 'agent', {
          siblingOf: owner.id,
        });
        expect(declaration).toMatchObject({
          status: 'rejected',
          reason: { code: 'worktree_in_use' },
        });
        expect(daemon.sessions.get(owner.id).workspaces).not.toContain(creator.cwd);
      } finally {
        spy.mockRestore();
      }
    });

    it.each(['session', 'process', 'marker'])(
      'keeps the new checkout when a %s claims it during a sibling launch',
      async (holder) => {
        let checkout = '';
        await restartDaemon(() => {}, {
          processFolders: async () => (holder === 'process' && checkout ? [checkout] : []),
        });
        await turnOn();
        addIgnoredEnv(repo);
        const owner = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
        const prepare = worktreeFiles.prepareIgnoredFiles;
        const spy = vi
          .spyOn(worktreeFiles, 'prepareIgnoredFiles')
          .mockImplementationOnce(async (...args) => {
            checkout = args[1];
            if (holder === 'session')
              daemon.store.updateSession(owner.id, { workspaces: [checkout] });
            if (holder === 'marker') {
              const dir = execFileSync('git', ['rev-parse', '--absolute-git-dir'], {
                cwd: checkout,
                encoding: 'utf8',
              }).trim();
              writeFileSync(join(dir, MARKER_FILE), owner.id);
            }
            return prepare(...args);
          });
        try {
          await expect(
            daemon.sessions.create({ cwd: repo }, 'agent', { siblingOf: owner.id }),
          ).rejects.toMatchObject({ code: 'worktree_in_use' });
          expect(existsSync(join(checkout, 'restore.go'))).toBe(true);
          expect(existsSync(join(checkout, '.env'))).toBe(false);
          expect(daemon.store.listSessions()).toHaveLength(1);
        } finally {
          spy.mockRestore();
        }
      },
    );

    it('lets only one of two starts at once in a linked worktree pass the check', async () => {
      await turnOn();
      const linked = join(home, 'linked');
      execFileSync('git', ['worktree', 'add', '-q', linked, '-b', 'linked'], { cwd: repo });
      const results = await Promise.allSettled([
        client.request('sessions.create', { cwd: linked, warnIfWorktreeInUse: true }),
        client.request('sessions.create', { cwd: linked, warnIfWorktreeInUse: true }),
      ]);
      expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
      const refused = results.find((result) => result.status === 'rejected');
      expect(refused?.reason).toMatchObject({ code: 'worktree_in_use' });
    });

    /** A main checkout whose git folder is elsewhere, with one commit. Returns its real path. */
    const separateMainCheckout = (): string => {
      const separate = join(home, 'separate');
      execFileSync('git', [
        'init',
        '-q',
        '-b',
        'main',
        '--separate-git-dir',
        join(home, 'separate.git'),
        separate,
      ]);
      writeFileSync(join(separate, 'a.txt'), 'a\n');
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: separate, env: gitTestEnv });
      git('add', '.');
      git('commit', '-q', '-m', 'init');
      return realpathSync(separate);
    };
    const readStatus = (sessionId: string) =>
      client
        .request('mcp.call', {
          caller: { sessionEnv: sessionId, parentPid: 0 },
          tool: 'read_status',
          args: {},
        })
        .then((reply) => reply.text);

    it('warns about an edit to a main checkout with a separate git folder, also after a restart', async () => {
      await turnOn();
      const separate = separateMainCheckout();
      const session = await client.request('sessions.create', { cwd: separate });
      expect(daemon.store.getSession(session.id)?.createdWorktree?.mainCheckout).toBe(separate);
      writeFileSync(join(separate, 'backup.sh'), 'echo backup\n');
      expect(await readStatus(session.id)).toContain('backup.sh');
      await restartDaemon();
      await readStatus(session.id);
      writeFileSync(join(separate, 'later.sh'), 'echo later\n');
      expect(await readStatus(session.id)).toContain('later.sh');
    });

    it('gives no warning and no error in a linked worktree of a separate git folder that it did not create', async () => {
      const separate = separateMainCheckout();
      const linked = join(home, 'separate-linked');
      execFileSync('git', ['worktree', 'add', '-q', linked, '-b', 'linked'], {
        cwd: separate,
        env: gitTestEnv,
      });
      const session = await client.request('sessions.create', { cwd: linked });
      await readStatus(session.id);
      writeFileSync(join(separate, 'backup.sh'), 'echo backup\n');
      const text = await readStatus(session.id);
      expect(text).not.toContain('main checkout');
    });

    it('gives a main checkout with a separate git folder a session worktree', async () => {
      await turnOn();
      const separate = join(home, 'separate');
      execFileSync('git', [
        'init',
        '-q',
        '-b',
        'main',
        '--separate-git-dir',
        join(home, 'separate.git'),
        separate,
      ]);
      writeFileSync(join(separate, 'a.txt'), 'a\n');
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: separate, env: gitTestEnv });
      git('add', '.');
      git('commit', '-q', '-m', 'init');
      const session = await client.request('sessions.create', { cwd: separate });
      const created = daemon.store.getSession(session.id)?.createdWorktree;
      expect(created?.path).toBe(realpathSync(join(home, `separate-${shortOf(session.id)}`)));
      expect(session.cwd).toBe(created?.path);
    });

    it('logs the files that it did not copy because the session worktree does not ignore them', async () => {
      await turnOn();
      await setConfig({
        worktrees: {
          startSessionsInWorktree: true,
          path: '{repoParent}/{repo}-{id}',
          copyFiles: ['new.secret'],
          repositories: {},
        },
      });
      // A name that a global ignore file of the machine is unlikely to name.
      writeFileSync(join(repo, '.gitignore'), 'new.secret\n');
      writeFileSync(join(repo, 'new.secret'), 'A=1\n');
      const session = await client.request('sessions.create', { cwd: repo });
      expect(activityOf(session.id).join('\n')).toContain(
        'Did not copy, because the session worktree does not ignore them: new.secret',
      );
    });

    it('writes no agent command when the daemon stops while the shell starts', async () => {
      const host = (daemon as unknown as { host: TerminalHost }).host;
      let release = () => {};
      const hold = new Promise<void>((done) => (release = done));
      let entered = () => {};
      const waiting = new Promise<void>((done) => (entered = done));
      vi.spyOn(host, 'waitForOutput').mockImplementation(async () => {
        entered();
        await hold;
      });
      const writes = vi.spyOn(host, 'write');
      const start = daemon.sessions.create({ cwd: repo, inMainCheckout: true }).catch(() => null);
      await waiting;
      const stopped = daemon.stop();
      await new Promise((done) => setTimeout(done, 50));
      release();
      await stopped;
      await start;
      expect(
        writes.mock.calls.filter(([, data]) => String(data).includes('fake-agent.mjs')),
      ).toEqual([]);
    });

    it('leaves agent trust unchanged when a sibling launch rolls back a new worktree', async () => {
      await turnOn();
      const owner = await daemon.sessions.create({ cwd: repo });
      const nested = join(owner.cwd, 'nested');
      mkdirSync(nested);
      gitRepo(nested);
      const configDir = join(home, 'agent-config');
      mkdirSync(configDir);
      const record = join(configDir, '.claude.json');
      const original = JSON.stringify({ projects: { [nested]: { hasTrustDialogAccepted: true } } });
      writeFileSync(record, original);
      await setConfig({
        agents: {
          claude: { command: fakeAgentCommand, resume: null },
          fake: { command: fakeAgentCommand, resume: null },
        },
      });
      vi.stubEnv('CLAUDE_CONFIG_DIR', configDir);
      try {
        await expect(
          daemon.sessions.create({ cwd: nested, agent: 'claude' }, 'agent', {
            siblingOf: owner.id,
          }),
        ).rejects.toMatchObject({ code: 'worktree_in_use' });
        expect(readFileSync(record, 'utf8')).toBe(original);
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('trusts a new session worktree for its agent when the main checkout is trusted', async () => {
      await turnOn();
      const configDir = join(home, 'agent-config');
      mkdirSync(configDir);
      const record = join(configDir, '.claude.json');
      const main = realpathSync(repo);
      writeFileSync(
        record,
        JSON.stringify({ projects: { [main]: { hasTrustDialogAccepted: true } } }),
      );
      await setConfig({
        agents: {
          fake: { command: fakeAgentCommand, resume: null },
          claude: { command: fakeAgentCommand, resume: null },
        },
      });
      vi.stubEnv('CLAUDE_CONFIG_DIR', configDir);
      try {
        const session = await client.request('sessions.create', { cwd: repo, agent: 'claude' });
        const { projects } = JSON.parse(readFileSync(record, 'utf8')) as {
          projects: Record<string, { hasTrustDialogAccepted?: boolean }>;
        };
        expect(session.cwd).not.toBe(main);
        expect(projects[session.cwd]?.hasTrustDialogAccepted).toBe(true);
      } finally {
        vi.unstubAllEnvs();
      }
    });

    /**
     * Restarts the daemon with a main checkout read that waits until `release` is called.
     * `reading` resolves when a read starts.
     */
    const holdMainCheckoutReads = async (processFolders?: DaemonOptions['processFolders']) => {
      let release = () => {};
      const hold = new Promise<void>((done) => (release = done));
      let started = () => {};
      const reading = new Promise<void>((done) => (started = done));
      await restartDaemon(() => {}, {
        ...(processFolders ? { processFolders } : {}),
        readMainCheckout: async (main) => {
          started();
          await hold;
          return readMainCheckout(main);
        },
      });
      await turnOn();
      const launches = vi.spyOn(
        daemon.sessions as unknown as { startAgentTerminal: () => Promise<void> },
        'startAgentTerminal',
      );
      return { release, reading, launches };
    };

    it('launches a child whose scan failed while the parent is still archiving', async () => {
      const parent = await client.request('sessions.create', { cwd: repo, inMainCheckout: true });
      const { release, reading, launches } = await holdMainCheckoutReads();
      const child = daemon.sessions.create({ cwd: repo, parentId: parent.id, prompt: 'Check it' });
      await reading;
      const track = sessionPrograms.trackSessionPrograms;
      const scan = vi
        .spyOn(sessionPrograms, 'trackSessionPrograms')
        .mockImplementation(async (...args) => {
          if (args[0] !== parent.id) throw new Error('child scan failed');
          await new Promise((resolve) => setImmediate(resolve));
          release();
          await snapshotTime();
          return track(...args);
        });
      try {
        await expect(daemon.sessions.archive(parent.id, 'archive')).rejects.toThrow(
          'child scan failed',
        );
        const session = await child;
        expect(launches).toHaveBeenCalledOnce();
        expect(daemon.sessions.agentShellPid(session.id)).not.toBeNull();
      } finally {
        scan.mockRestore();
        release();
      }
    });

    it('runs review setup before launch when archive fails during the first snapshot', async () => {
      const { release, reading, launches } = await holdMainCheckoutReads();
      const beforeLaunch = vi.fn(async () => {});
      const start = daemon.sessions.create({ cwd: repo }, 'owner', { beforeLaunch });
      await reading;
      const scan = vi
        .spyOn(sessionPrograms, 'trackSessionPrograms')
        .mockImplementationOnce(async () => {
          release();
          await snapshotTime();
          throw new Error('scan failed');
        });
      try {
        const id = daemon.store.listSessions()[0]!.id;
        await expect(daemon.sessions.archive(id, 'archive')).rejects.toThrow('scan failed');
        await start;
        expect(beforeLaunch).toHaveBeenCalledBefore(launches);
        expect(launches).toHaveBeenCalledOnce();
      } finally {
        scan.mockRestore();
        release();
      }
    });

    it.each(['same', 'replaced', 'revoked', 'claimed'])(
      'rechecks pending trust after shutdown before the first launch (%s)',
      async (stage) => {
        const { release, reading } = await holdMainCheckoutReads();
        const configDir = join(home, 'agent-config');
        mkdirSync(configDir);
        const record = join(configDir, '.claude.json');
        const main = realpathSync(repo);
        writeFileSync(
          record,
          JSON.stringify({ projects: { [main]: { hasTrustDialogAccepted: true } } }),
        );
        await setConfig({
          agents: {
            fake: { command: fakeAgentCommand, resume: null },
            claude: { command: fakeAgentCommand, resume: null },
          },
        });
        vi.stubEnv('CLAUDE_CONFIG_DIR', configDir);
        try {
          const start = daemon.sessions.create({ cwd: repo, agent: 'claude' });
          await reading;
          daemon.sessions.beginStop();
          release();
          const session = await start;
          const { path, branch } = daemon.sessions.get(session.id).createdWorktree!;
          expect(readFileSync(record, 'utf8')).not.toContain(JSON.stringify(path));
          await restartDaemon(() => {
            const git = (...args: string[]) =>
              execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
            if (stage === 'revoked') writeFileSync(record, '{"projects":{}}');
            if (stage === 'replaced') {
              git('worktree', 'remove', path);
              git('worktree', 'add', '-q', path, branch);
            }
            if (stage === 'claimed' || stage === 'replaced') {
              const dir = git('-C', path, 'rev-parse', '--absolute-git-dir');
              writeFileSync(join(dir, MARKER_FILE), stage === 'claimed' ? 'other' : session.id);
            }
          });
          await waitFor(() => !daemon.sessions.get(session.id).needsReopen);
          const data = JSON.parse(readFileSync(record, 'utf8')) as {
            projects: Record<string, { hasTrustDialogAccepted?: boolean }>;
          };
          expect(data.projects[path]?.hasTrustDialogAccepted === true).toBe(stage === 'same');
        } finally {
          release();
          vi.unstubAllEnvs();
        }
      },
    );

    it('starts no agent for a child whose parent is archived while the start waits', async () => {
      const parent = await client.request('sessions.create', { cwd: repo, inMainCheckout: true });
      const { release, reading, launches } = await holdMainCheckoutReads();
      const child = daemon.sessions.create(
        { cwd: repo, prompt: 'Build the page.', parentId: parent.id },
        'agent',
      );
      await reading;
      await daemon.sessions.archive(parent.id, 'archive');
      release();
      const started = await child;
      expect(launches).not.toHaveBeenCalled();
      expect(daemon.store.getSession(started.id)?.state).toBe('archived');
    });

    it('reports a cancelled sibling launch when the parent is archived during the snapshot', async () => {
      const { release, reading, launches } = await holdMainCheckoutReads();
      const parent = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
      const caller = await daemon.sessions.create({
        cwd: repo,
        parentId: parent.id,
        inMainCheckout: true,
      });
      launches.mockClear();
      const start = daemon.mcp.call(
        { sessionEnv: caller.id, parentPid: 0 },
        'spawn_sibling_session',
        {
          placement: 'parent',
          cwd: repo,
          prompt: 'Check the import.',
        },
      );
      await reading;
      const archive = daemon.sessions.archive(parent.id, 'archive');
      release();
      try {
        await expect(start).rejects.toThrow(/cancelled/i);
      } finally {
        await archive;
      }
      expect(launches).not.toHaveBeenCalled();
    });

    it.each(['snapshot', 'shell'])(
      'cancels a sibling launch if the parent is archived with keep during the %s',
      async (stage) => {
        const { release, reading } = await holdMainCheckoutReads();
        const parent = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
        const caller = await daemon.sessions.create({
          cwd: repo,
          parentId: parent.id,
          inMainCheckout: true,
        });
        const writes = vi.spyOn(daemon.host, 'write');
        if (stage === 'shell') {
          release();
          vi.spyOn(daemon.host, 'waitForOutput').mockImplementationOnce(async () => {
            await daemon.sessions.archive(parent.id, 'keep');
          });
        }
        const start = daemon.mcp.call(
          { sessionEnv: caller.id, parentPid: 0 },
          'spawn_sibling_session',
          { placement: 'parent', cwd: repo, prompt: 'Check the import.' },
        );
        if (stage === 'snapshot') {
          await reading;
          const archive = daemon.sessions.archive(parent.id, 'keep');
          release();
          await Promise.all([archive, expect(start).rejects.toThrow(/cancelled/i)]);
        } else {
          await expect(start).rejects.toThrow(/cancelled/i);
        }
        const sibling = daemon.store.childrenOf(parent.id).find((s) => s.id !== caller.id)!;
        expect(sibling.state).toBe('archived');
        expect(daemon.sessions.terminals(sibling.id).some((t) => t.alive)).toBe(false);
        expect(existsSync(sibling.cwd)).toBe(true);
        expect(daemon.sessions.get(caller.id).state).not.toBe('archived');
        expect(writes).not.toHaveBeenCalled();
      },
    );

    const linkedCheckout = () => {
      const list = execFileSync('git', ['worktree', 'list', '--porcelain', '-z'], {
        cwd: repo,
        encoding: 'utf8',
      });
      const paths = list.split('\0').filter((field) => field.startsWith('worktree '));
      return realpathSync(paths[1]!.slice('worktree '.length));
    };

    it.each([true, false])(
      'keeps a replacement on the same branch during sibling admission (occupied %s)',
      async (occupied) => {
        let checkout = '';
        let branch = '';
        const git = (...args: string[]) =>
          execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
        await restartDaemon(() => {}, {
          processFolders: async () => {
            if (checkout) return [];
            checkout = linkedCheckout();
            branch = git('-C', checkout, 'branch', '--show-current');
            git('worktree', 'remove', checkout);
            git('worktree', 'add', '-q', checkout, branch);
            return occupied ? [checkout] : [];
          },
        });
        await turnOn();
        const caller = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
        await expect(
          daemon.sessions.create({ cwd: repo }, 'agent', { siblingOf: caller.id }),
        ).rejects.toMatchObject({ code: 'worktree_in_use' });
        expect(git('-C', checkout, 'branch', '--show-current')).toBe(branch);
        expect(daemon.store.listSessions()).toHaveLength(1);
      },
    );

    it('refuses a root launch when the caller claims the checkout during the process scan', async () => {
      const linked = join(home, 'manual');
      execFileSync('git', ['worktree', 'add', '-q', linked, '-b', 'manual'], { cwd: repo });
      const marker = join(repo, '.git/worktrees/manual', MARKER_FILE);
      let owner = '';
      await restartDaemon(() => {}, {
        processFolders: async () => {
          writeFileSync(marker, owner);
          return [];
        },
      });
      owner = (await daemon.sessions.create({ cwd: repo, inMainCheckout: true })).id;
      await expect(
        daemon.sessions.create({ cwd: linked }, 'agent', { siblingOf: owner }),
      ).rejects.toMatchObject({ code: 'worktree_in_use' });
      expect(readFileSync(marker, 'utf8')).toBe(owner);
      expect(daemon.store.listSessions()).toHaveLength(1);
    });

    it('keeps the branch reflog after a commit and reset during a cancelled sibling launch', async () => {
      const { release, reading } = await holdMainCheckoutReads(async () => []);
      const owner = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
      const start = daemon.sessions.create({ cwd: repo }, 'agent', { siblingOf: owner.id });
      await reading;
      const sibling = daemon.store.listSessions().find((s) => s.id !== owner.id)!;
      const { path, branch, baseCommit } = sibling.createdWorktree!;
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: repo, env: gitTestEnv, encoding: 'utf8' }).trim();
      git('-C', path, 'commit', '--allow-empty', '-qm', 'saved');
      const saved = git('rev-parse', branch);
      git('-C', path, 'reset', '--soft', baseCommit);
      const archive = daemon.sessions.archive(sibling.id, 'archive');
      release();
      await Promise.all([archive, expect(start).rejects.toThrow(/cancelled/i)]);
      expect(existsSync(path)).toBe(true);
      expect(git('rev-parse', branch + '@{1}')).toBe(saved);
    });

    it('keeps a checkout claimed before cancellation of a sibling launch', async () => {
      const processFolders = vi.fn(async () => [] as string[]);
      const { release, reading } = await holdMainCheckoutReads(processFolders);
      const owner = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
      const start = daemon.sessions.create({ cwd: repo }, 'agent', { siblingOf: owner.id });
      await reading;
      const sibling = daemon.store.listSessions().find((s) => s.id !== owner.id)!;
      const { path, branch } = sibling.createdWorktree!;
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: path, encoding: 'utf8' }).trim();
      const marker = join(git('rev-parse', '--absolute-git-dir'), MARKER_FILE);
      writeFileSync(marker, owner.id);
      const archive = daemon.sessions.archive(sibling.id, 'archive');
      release();
      await Promise.all([archive, expect(start).rejects.toThrow(/cancelled/i)]);
      expect(existsSync(join(path, 'restore.go'))).toBe(true);
      expect(readFileSync(marker, 'utf8')).toBe(owner.id);
      expect(git('branch', '--show-current')).toBe(branch);
      expect(daemon.sessions.get(sibling.id).createdWorktree).toBeNull();
    });

    it('keeps a checkout claimed during the admission process scan', async () => {
      let owner = '';
      let marker = '';
      let checkout = '';
      await restartDaemon(() => {}, {
        processFolders: async () => {
          checkout = linkedCheckout();
          const gitDir = execFileSync('git', ['rev-parse', '--absolute-git-dir'], {
            cwd: checkout,
            encoding: 'utf8',
          }).trim();
          marker = join(gitDir, MARKER_FILE);
          writeFileSync(marker, owner);
          return [checkout];
        },
      });
      await turnOn();
      owner = (await daemon.sessions.create({ cwd: repo, inMainCheckout: true })).id;
      await expect(
        daemon.sessions.create({ cwd: repo }, 'agent', { siblingOf: owner }),
      ).rejects.toMatchObject({ code: 'worktree_in_use' });
      expect(readFileSync(marker, 'utf8')).toBe(owner);
      expect(existsSync(join(checkout, 'restore.go'))).toBe(true);
    });

    const changeDuringShellStart = (change: () => unknown) => {
      const wait = daemon.host.waitForOutput.bind(daemon.host);
      vi.spyOn(daemon.host, 'waitForOutput').mockImplementationOnce(async (id, timeout) => {
        await wait(id, timeout);
        await change();
      });
    };

    const configureReview = async () => {
      await turnOn();
      await setConfig({
        agents: {
          fake: { command: fakeAgentCommand, resume: null },
          claude: { command: 'claude', resume: null },
        },
      });
    };

    it('isolates a populated review checkout when setup fails before session insertion', async () => {
      await configureReview();
      const { git } = gitCommands;
      const fail = vi.spyOn(gitCommands, 'git').mockImplementation(async (dir, args, ...rest) => {
        const result = await git(dir, args, ...rest);
        if (args[0] === 'checkout-index') throw new Error('interrupted checkout');
        return result;
      });
      try {
        await expect(
          daemon.sessions.create({ cwd: repo, agent: 'claude' }, 'owner', {
            alwaysWorktree: true,
            untrustedCode: true,
          }),
        ).rejects.toThrow(/interrupted checkout/);
      } finally {
        fail.mockRestore();
      }
      const cwd = linkedCheckout();
      expect(existsSync(join(cwd, 'restore.go'))).toBe(true);
      expect(daemon.store.listSessions()).toHaveLength(0);
      await expect(daemon.sessions.create({ cwd, agent: 'fake' })).rejects.toThrow(/untrusted/);
      const subfolder = join(cwd, 'subfolder');
      mkdirSync(subfolder);
      await restartDaemon();
      await expect(daemon.sessions.create({ cwd: subfolder, agent: 'fake' })).rejects.toThrow(
        /untrusted/,
      );
      const writes = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
      await daemon.sessions.create({ cwd: subfolder, agent: 'claude' });
      expect(writes).toHaveBeenCalledWith(
        expect.any(String),
        expect.stringMatching(/--setting-sources.*user.*--strict-mcp-config/),
      );
    });

    it('releases the review path after archive removes the checkout', async () => {
      await configureReview();
      let path = '';
      await expect(
        daemon.sessions.create({ cwd: repo, agent: 'claude' }, 'owner', {
          alwaysWorktree: true,
          untrustedCode: true,
          beforeLaunch: async ({ cwd }) => {
            path = cwd;
            throw new Error('review cancelled');
          },
        }),
      ).rejects.toThrow(/review cancelled/);
      expect(existsSync(path)).toBe(false);
      mkdirSync(path);
      await expect(
        daemon.sessions.create({ cwd: path, agent: 'fake', inMainCheckout: true }),
      ).resolves.toMatchObject({ cwd: path });
    });

    it.each(['marker', 'branch'])(
      'keeps a cancelled review checkout isolated after a %s change and restart',
      async (change) => {
        await configureReview();
        await expect(
          daemon.sessions.create({ cwd: repo, agent: 'claude' }, 'owner', {
            alwaysWorktree: true,
            untrustedCode: true,
            beforeLaunch: async ({ cwd }) => {
              if (change === 'branch') {
                execFileSync('git', ['switch', '-qc', 'other'], { cwd });
                return;
              }
              const dir = execFileSync('git', ['rev-parse', '--absolute-git-dir'], {
                cwd,
                encoding: 'utf8',
              }).trim();
              writeFileSync(join(dir, MARKER_FILE), 'new-owner');
            },
          }),
        ).rejects.toThrow(/cancelled/i);
        const [review] = daemon.store.listSessions();
        expect(review!.state).toBe('archived');
        await restartDaemon();
        expect(existsSync(join(review!.cwd, 'restore.go'))).toBe(true);
        await expect(daemon.sessions.create({ cwd: review!.cwd, agent: 'fake' })).rejects.toThrow(
          /untrusted/,
        );
      },
    );

    const checkoutChanges = [
      ['sibling', 'snapshot'],
      ['sibling', 'shell'],
      ['regular', 'snapshot'],
      ['regular', 'shell'],
    ] as const;
    it.each(checkoutChanges)(
      'cancels a %s launch when the checkout changes during the %s',
      async (kind, stage) => {
        const { release, reading, launches } = await holdMainCheckoutReads();
        const caller = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
        const configDir = join(home, 'agent-config');
        mkdirSync(configDir);
        const record = join(configDir, '.claude.json');
        const original = JSON.stringify({
          projects: { [realpathSync(repo)]: { hasTrustDialogAccepted: true } },
        });
        writeFileSync(record, original);
        await setConfig({
          agents: {
            fake: { command: fakeAgentCommand, resume: null },
            claude: { command: fakeAgentCommand, resume: null },
          },
        });
        launches.mockClear();
        const writes = vi.spyOn(daemon.host, 'write');
        let checkout = '';
        const addLogs = () => {
          const logs = join(checkout, '.sessionhub', 'ci-logs');
          mkdirSync(logs, { recursive: true });
          writeFileSync(join(logs, 'build.log'), 'replacement log');
        };
        const replace = () => {
          checkout = linkedCheckout();
          const git = (...args: string[]) =>
            execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
          const branch = git('-C', checkout, 'branch', '--show-current');
          git('worktree', 'remove', checkout);
          git('worktree', 'add', '-q', checkout, branch);
          addLogs();
        };
        if (stage === 'shell') {
          release();
          if (kind === 'regular') {
            changeDuringShellStart(() => {
              checkout = linkedCheckout();
              execFileSync('git', ['switch', '-qc', 'another-branch'], {
                cwd: checkout,
                env: gitTestEnv,
              });
              addLogs();
            });
          } else changeDuringShellStart(replace);
        }
        vi.stubEnv('CLAUDE_CONFIG_DIR', configDir);
        try {
          const start = daemon.sessions.create(
            { cwd: repo, agent: 'claude' },
            'agent',
            kind === 'sibling' ? { siblingOf: caller.id } : {},
          );
          if (stage === 'snapshot') {
            await reading;
            try {
              replace();
            } finally {
              release();
            }
          }
          await expect(start).rejects.toThrow(/cancelled/i);
        } finally {
          vi.unstubAllEnvs();
        }
        expect(readFileSync(record, 'utf8')).toBe(original);
        if (stage === 'snapshot') expect(launches).not.toHaveBeenCalled();
        expect(writes).not.toHaveBeenCalled();
        expect(existsSync(join(checkout, 'restore.go'))).toBe(true);
        const cancelled = daemon.store.listSessions().find((s) => s.id !== caller.id)!;
        expect(cancelled.state).toBe('archived');
        expect(cancelled.createdWorktree).toBeNull();
        const log = join(checkout, '.sessionhub', 'ci-logs', 'build.log');
        expect(readFileSync(log, 'utf8')).toBe('replacement log');
        await daemon.sessions.archive(cancelled.id, 'archive');
        expect(readFileSync(log, 'utf8')).toBe('replacement log');
        expect(daemon.sessions.terminals(cancelled.id).some((t) => t.alive)).toBe(false);
        expect(daemon.store.liveIndependentCount(caller.id)).toBe(0);
      },
    );

    it('refuses a sibling launch when a program holds the checkout open outside the process scan', async () => {
      await restartDaemon(() => {}, { processFolders: async () => [] });
      const caller = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
      const cwd = linkedWorktree();
      const marker = join(repo, '.git/worktrees/repo-wt', MARKER_FILE);
      writeFileSync(marker, 'previous-owner');
      const held = vi.spyOn(folderUse, 'isHeldOpen').mockImplementation((path) => path === cwd);
      const start = () => daemon.sessions.create({ cwd }, 'agent', { siblingOf: caller.id });
      try {
        await expect(start()).rejects.toMatchObject({ code: 'worktree_in_use' });
        expect(readFileSync(marker, 'utf8')).toBe('previous-owner');
        expect(daemon.store.listSessions()).toHaveLength(1);
      } finally {
        held.mockRestore();
      }
      await expect(start()).resolves.toMatchObject({ cwd });
    });

    it('cancels a sibling launch when a different program locks the checkout during shell startup', async () => {
      await restartDaemon(() => {}, { processFolders: async () => [] });
      const caller = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
      const cwd = linkedWorktree();
      const writes = vi.spyOn(daemon.host, 'write');
      let locked = false;
      const held = vi
        .spyOn(folderUse, 'isHeldOpen')
        .mockImplementation((path) => locked && path === cwd);
      try {
        changeDuringShellStart(async () => {
          locked = true;
        });
        await expect(
          daemon.sessions.create({ cwd }, 'agent', { siblingOf: caller.id }),
        ).rejects.toThrow(/cancelled/i);
        expect(writes).not.toHaveBeenCalled();
        expect(existsSync(join(repo, '.git/worktrees/repo-wt', MARKER_FILE))).toBe(false);
      } finally {
        held.mockRestore();
      }
    });

    it.skipIf(process.platform === 'win32')(
      'checks for background jobs started after a POSIX profile prints a banner',
      async () => {
        await restartDaemon(undefined, { env: { ...daemonEnv(), SHELL: '/bin/bash' } });
        const caller = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
        const cwd = linkedWorktree();
        writeFileSync(
          join(home, '.bashrc'),
          `cd "$HOME"
echo "Loading profile"
sleep 0.5
cd "$SESSIONHUB_LAUNCH_CWD"
sleep 30 &
echo "$!" > "$HOME/background-pid"
`,
        );
        const writes = vi.spyOn(daemon.host, 'write');
        await expect(
          daemon.sessions.create({ cwd }, 'agent', { siblingOf: caller.id }),
        ).rejects.toThrow(/cancelled/i);
        expect(existsSync(join(home, 'background-pid'))).toBe(true);
        expect(writes).not.toHaveBeenCalled();
        expect(existsSync(join(repo, '.git/worktrees/repo-wt', MARKER_FILE))).toBe(false);
      },
    );

    for (const name of ['bash', 'csh', 'tcsh', 'fish']) {
      const shell =
        name === 'bash'
          ? '/bin/bash'
          : process.env.PATH?.split(delimiter)
              .map((dir) => join(dir, name))
              .find(existsSync);
      it.skipIf(process.platform === 'win32' || !shell)(
        `returns to the approved sibling folder after the ${name} profile changes directory`,
        async () => {
          await restartDaemon(undefined, { env: { ...daemonEnv(), SHELL: shell } });
          // Fish waits for the terminal's device attributes before reading commands.
          if (name === 'fish')
            daemon.host.on('data', (id, data) => {
              if (data.includes('\x1b[0c')) daemon.host.write(id, '\x1b[?1;2c');
            });
          const caller = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
          const cwd = join(
            linkedWorktree(),
            "owner's files !here $HOME" + (name === 'fish' ? '\\\\' : ''),
          );
          mkdirSync(cwd);
          const profile =
            name === 'fish' ? '.config/fish/config.fish' : name === 'bash' ? '.bashrc' : '.cshrc';
          if (name === 'fish') mkdirSync(join(home, '.config/fish'), { recursive: true });
          const startup =
            name === 'fish'
              ? 'set -e SESSIONHUB_LAUNCH_CWD'
              : name === 'bash'
                ? 'SESSIONHUB_LAUNCH_CWD="$HOME/repo"\nalias cd="exit 1"'
                : 'setenv SESSIONHUB_LAUNCH_CWD "$HOME/repo"\nalias cd "exit 1"';
          writeFileSync(
            join(home, profile),
            `cd "$HOME/repo" && /bin/pwd -P > "$HOME/profile-dir"\n${startup}\n`,
          );
          await setConfig({
            agents: {
              fake: {
                command: `/bin/pwd -P > "$HOME/agent-dir" && ${fakeAgentCommand}`,
                resume: null,
              },
            },
          });
          const sibling = await daemon.sessions.create({ cwd }, 'agent', { siblingOf: caller.id });
          const [terminal] = daemon.sessions.terminals(sibling.id);
          await waitFor(() => daemon.host.buffer(terminal!.id).includes('fake agent ready'));
          expect(readFileSync(join(home, 'profile-dir'), 'utf8').trim()).toBe(repo);
          expect(readFileSync(join(home, 'agent-dir'), 'utf8').trim()).toBe(sibling.cwd);
        },
      );
    }

    it.runIf(process.platform === 'win32')(
      'loads the Git Bash profile and prompt hooks in the sibling checkout before launching',
      async () => {
        const caller = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
        const cwd = join(linkedWorktree(), "owner's files");
        mkdirSync(cwd);
        writeFileSync(join(cwd, 'project.txt'), 'project');
        writeFileSync(
          join(home, '.bash_profile'),
          `[ -f project.txt ] && loaded=yes
PROMPT_COMMAND='unset SESSIONHUB_LAUNCH_CWD; if [[ $loaded == yes && -f project.txt ]]; then export PROJECT_READY=yes; fi'
`,
        );
        await setConfig({
          agents: {
            fake: { command: `test "$PROJECT_READY" = yes && ${fakeAgentCommand}`, resume: null },
          },
        });
        const sibling = await daemon.sessions.create({ cwd }, 'agent', { siblingOf: caller.id });
        const [terminal] = daemon.sessions.terminals(sibling.id);
        await waitFor(() => daemon.host.buffer(terminal!.id).includes('fake agent ready'));
        await expect.poll(() => folderUse.processFolders()).toContain(cwd);
      },
    );

    it('refuses to reopen an ended session in a linked worktree reserved by a starting sibling', async () => {
      await restartDaemon(() => {}, { processFolders: async () => [] });
      const caller = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
      const cwd = linkedWorktree();
      const ended = await daemon.sessions.create({ cwd });
      await daemon.sessions.stop(ended.id);
      await waitFor(() => !folderUse.isHeldOpen(cwd));
      let reopen: PromiseSettledResult<unknown> | undefined;
      changeDuringShellStart(async () => {
        [reopen] = await Promise.allSettled([daemon.sessions.reopen(ended.id)]);
      });
      const sibling = await daemon.sessions.create({ cwd }, 'agent', { siblingOf: caller.id });
      expect(reopen).toMatchObject({ status: 'rejected', reason: { code: 'worktree_in_use' } });
      expect(daemon.sessions.get(ended.id).state).toBe('ended');
      expect(daemon.sessions.terminals(ended.id).some((t) => t.alive)).toBe(false);
      await daemon.sessions.stop(sibling.id);
      await expect(daemon.sessions.reopen(ended.id)).resolves.toMatchObject({ cwd });
    });

    it('holds a linked worktree while an ended session reopens before its replacement is live', async () => {
      await restartDaemon(() => {}, { processFolders: async () => [] });
      const caller = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
      const cwd = linkedWorktree();
      const ended = await daemon.sessions.create({ cwd });
      await daemon.sessions.stop(ended.id);
      await waitFor(() => !folderUse.isHeldOpen(cwd));
      const start = () => daemon.sessions.create({ cwd }, 'agent', { siblingOf: caller.id });
      let attempt: PromiseSettledResult<unknown> | undefined;
      vi.spyOn(daemon.sessions, 'refreshAgents').mockImplementationOnce(async () => {
        [attempt] = await Promise.allSettled([start()]);
      });
      await daemon.sessions.reopen(ended.id);
      expect(attempt).toMatchObject({ status: 'rejected', reason: { code: 'worktree_in_use' } });
      await expect(start()).rejects.toMatchObject({ code: 'worktree_in_use' });
      await daemon.sessions.stop(ended.id);
      await waitFor(() => !folderUse.isHeldOpen(cwd));
      await expect(start()).resolves.toMatchObject({ cwd });
    });

    it.each(['regular', 'child'])(
      'rechecks the reservation for a queued %s start during a sibling launch',
      async (kind) => {
        const scan = vi.fn(async () => [] as string[]);
        await restartDaemon(() => {}, { processFolders: scan });
        const caller = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
        const cwd = linkedWorktree();
        const share = () =>
          daemon.sessions.create({
            cwd,
            warnIfWorktreeInUse: false,
            ...(kind === 'child' ? { parentId: caller.id } : {}),
          });
        let queued: Promise<PromiseSettledResult<unknown>[]> | undefined;
        scan.mockImplementationOnce(async () => {
          // On Windows, Git holds the checkout open during the queued start's repository lookup.
          const lookup = vi.spyOn(gitCommands, 'isSeparateMainCheckout');
          try {
            queued = Promise.allSettled([share()]);
            await waitFor(() => lookup.mock.settledResults[0]?.type === 'fulfilled');
          } finally {
            lookup.mockRestore();
          }
          return [];
        });
        changeDuringShellStart(async () => {
          await queued;
        });
        const sibling = await daemon.sessions.create({ cwd }, 'agent', { siblingOf: caller.id });
        expect(await queued).toMatchObject([
          { status: 'rejected', reason: { code: 'worktree_in_use' } },
        ]);
        expect(daemon.store.listSessions()).toHaveLength(2);
        expect(readFileSync(join(repo, '.git/worktrees/repo-wt', MARKER_FILE), 'utf8').trim()).toBe(
          sibling.id,
        );
        await expect(share()).resolves.toMatchObject({ cwd });
      },
    );

    it('blocks shell and editor opens from an ended session during a sibling launch', async () => {
      await restartDaemon(() => {}, { processFolders: async () => [] });
      await setConfig({
        externalTerminal: 'sessionhub-no-such-terminal {dir}',
        editor: 'sessionhub-no-such-editor {dir}',
      });
      const caller = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
      const cwd = linkedWorktree();
      const ended = await daemon.sessions.create({ cwd });
      await daemon.sessions.stop(ended.id);
      await waitFor(() => !folderUse.isHeldOpen(cwd));
      const before = daemon.sessions.terminals(ended.id);
      let attempts: PromiseSettledResult<unknown>[] = [];
      changeDuringShellStart(async () => {
        attempts = await Promise.allSettled([
          daemon.sessions.openShell(ended.id),
          daemon.sessions.openExternal(ended.id),
          daemon.sessions.openInEditor(ended.id),
        ]);
      });
      await daemon.sessions.create({ cwd }, 'agent', { siblingOf: caller.id });
      expect(attempts).toHaveLength(3);
      for (const result of attempts)
        expect(result).toMatchObject({ status: 'rejected', reason: { code: 'worktree_in_use' } });
      expect(daemon.sessions.terminals(ended.id)).toEqual(before);
      await expect(daemon.sessions.openShell(ended.id)).resolves.toMatchObject({
        cwd,
        alive: true,
      });
    });

    it.each(['previous owner', 'unclaimed', 'new owner', 'replacement'])(
      'undoes only its own marker transfer when the command write fails (%s)',
      async (kind) => {
        await restartDaemon(() => {}, { processFolders: async () => [] });
        const parent = await daemon.sessions.create({ cwd: repo });
        const caller = await daemon.sessions.create({ cwd: repo, parentId: parent.id });
        const cwd = linkedWorktree();
        const dir = join(repo, '.git/worktrees/repo-wt');
        const marker = join(dir, MARKER_FILE);
        if (kind !== 'unclaimed') writeFileSync(marker, 'previous-owner\n');
        let claimed = '';
        vi.spyOn(daemon.host, 'write').mockImplementationOnce(() => {
          claimed = readFileSync(marker, 'utf8').trim();
          if (kind === 'new owner') writeFileSync(marker, 'other-owner\n');
          if (kind === 'replacement') {
            renameSync(dir, join(home, 'original'));
            cpSync(join(home, 'original'), dir, { recursive: true });
          }
          throw new Error('terminal write failed');
        });
        await expect(
          daemon.sessions.create({ cwd, parentId: parent.id }, 'agent', { siblingOf: caller.id }),
        ).rejects.toThrow('terminal write failed');
        expect(daemon.sessions.get(claimed).state).toBe('ended');
        if (kind === 'unclaimed') expect(existsSync(marker)).toBe(false);
        else
          expect(await sessionWorktrees.sessionMarker(cwd)).toBe(
            kind === 'new owner'
              ? 'other-owner'
              : kind === 'replacement'
                ? claimed
                : 'previous-owner',
          );
      },
    );

    it('keeps the previous worktree marker when a project change cancels a sibling launch', async () => {
      await restartDaemon(() => {}, { processFolders: async () => [] });
      const project = daemon.projects.create({ name: 'Export' });
      const parent = await daemon.sessions.create({ cwd: repo, projectId: project.id });
      const caller = await daemon.sessions.create({ cwd: repo, parentId: parent.id });
      const cwd = linkedWorktree();
      const marker = join(repo, '.git/worktrees/repo-wt', MARKER_FILE);
      writeFileSync(marker, 'previous-owner\n');
      const writes = vi.spyOn(daemon.host, 'write');
      changeDuringShellStart(async () => {
        await daemon.projects.removeSession(parent.id);
      });
      await expect(
        daemon.sessions.create({ cwd, parentId: parent.id, projectId: project.id }, 'agent', {
          siblingOf: caller.id,
        }),
      ).rejects.toThrow(/cancelled/i);
      expect(writes).not.toHaveBeenCalled();
      expect(readFileSync(marker, 'utf8')).toBe('previous-owner\n');
    });

    const holdGeminiTrustLock = async () => {
      const folders: string[] = [];
      await restartDaemon(() => {}, { processFolders: async () => folders });
      await turnOn();
      const caller = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
      await setConfig({
        agents: {
          fake: { command: fakeAgentCommand, resume: null },
          gemini: { command: fakeAgentCommand, resume: null },
        },
      });
      const file = join(home, 'trustedFolders.json');
      const lock = file + '.lock';
      const original = JSON.stringify({ [realpathSync(repo)]: 'TRUST_FOLDER' });
      writeFileSync(file, original);
      mkdirSync(lock);
      vi.stubEnv('GEMINI_CLI_TRUSTED_FOLDERS_PATH', file);
      const trust = geminiPreparer.trust.bind(geminiPreparer);
      return { folders, caller, file, lock, original, trust };
    };

    it.each(['regular', 'sibling'])(
      'stops a %s launch while Gemini waits for its trust lock',
      async (kind) => {
        const { caller, file, lock, original, trust } = await holdGeminiTrustLock();
        const writes = vi.spyOn(daemon.host, 'write');
        const waitForExit = daemon.host.waitForExit.bind(daemon.host);
        let stop: Promise<void> | undefined;
        vi.spyOn(geminiPreparer, 'trust').mockImplementationOnce((...args) => {
          const waiting = trust(...args);
          vi.spyOn(daemon.host, 'waitForExit').mockImplementationOnce(async (...args) => {
            await waiting;
            await waitForExit(...args);
          });
          const session = daemon.store.listSessions().find((s) => s.id !== caller.id)!;
          stop = daemon.sessions.stop(session.id);
          rmSync(lock, { recursive: true });
          return waiting;
        });
        try {
          const start = daemon.sessions.create(
            { cwd: repo, agent: 'gemini', prompt: 'Check the import.' },
            'agent',
            kind === 'sibling' ? { siblingOf: caller.id } : {},
          );
          if (kind === 'sibling') await expect(start).rejects.toThrow(/cancelled/i);
          else await expect(start).resolves.toMatchObject({ state: 'ended' });
          expect(stop).toBeDefined();
          await stop;
          expect(readFileSync(file, 'utf8')).toBe(original);
          expect(writes).not.toHaveBeenCalled();
        } finally {
          vi.unstubAllEnvs();
        }
      },
    );

    it.each(['released', 'timed out', 'still free'])(
      'rechecks occupancy for a sibling launch after waiting for the Gemini trust lock (%s)',
      async (outcome) => {
        const { folders, caller, file, lock, original, trust } = await holdGeminiTrustLock();
        vi.spyOn(geminiPreparer, 'trust').mockImplementationOnce((...args) => {
          const waiting = trust(...args);
          if (outcome !== 'still free') folders.push(args[1]);
          if (outcome !== 'timed out') rmSync(lock, { recursive: true });
          return waiting;
        });
        const writes = vi.spyOn(daemon.host, 'write');
        try {
          const start = daemon.sessions.create({ cwd: repo, agent: 'gemini' }, 'agent', {
            siblingOf: caller.id,
          });
          if (outcome === 'still free') {
            const sibling = await start;
            expect(writes).toHaveBeenCalled();
            expect(readFileSync(file, 'utf8')).not.toBe(original);
            expect(sibling.cwd).not.toBe(caller.cwd);
            return;
          }
          await expect(start).rejects.toThrow(/cancelled/i);
          expect(writes).not.toHaveBeenCalled();
          expect(readFileSync(file, 'utf8')).toBe(original);
          expect(existsSync(lock)).toBe(outcome === 'timed out');
          expect(existsSync(join(folders[0]!, 'restore.go'))).toBe(true);
        } finally {
          vi.unstubAllEnvs();
        }
      },
    );

    it.each(['parent', 'sibling', 'root'])(
      'cancels a sibling launch when the %s changes projects during shell startup',
      async (target) => {
        const project = daemon.projects.create({ name: 'Export' });
        const parent = await daemon.sessions.create({ cwd: repo, projectId: project.id });
        const caller = await daemon.sessions.create({ cwd: repo, parentId: parent.id });
        const writes = vi.spyOn(daemon.host, 'write');
        changeDuringShellStart(async () => {
          const sibling = daemon.store
            .listSessions()
            .find((s) => s.id !== caller.id && s.id !== parent.id)!;
          if (target === 'root') daemon.projects.addSession(project.id, sibling.id);
          else await daemon.projects.removeSession(target === 'parent' ? parent.id : sibling.id);
        });
        await expect(
          daemon.mcp.call({ sessionEnv: caller.id, parentPid: 0 }, 'spawn_sibling_session', {
            placement: target === 'root' ? 'root' : 'parent',
            cwd: repo,
            prompt: 'Write the export guide',
          }),
        ).rejects.toThrow(/cancelled/i);
        expect(writes).not.toHaveBeenCalled();
        const sibling = daemon.store
          .listSessions()
          .find((s) => s.id !== caller.id && s.id !== parent.id)!;
        expect(sibling.state).toBe('archived');
        expect(daemon.sessions.terminals(sibling.id).some((t) => t.alive)).toBe(false);
      },
    );

    it.each(['snapshot', 'shell'])(
      'cancels a sibling launch if another process enters the checkout during the %s',
      async (stage) => {
        const folders: string[] = [];
        const { release, reading, launches } = await holdMainCheckoutReads(async () => folders);
        const caller = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
        launches.mockClear();
        const writes = vi.spyOn(daemon.host, 'write');
        if (stage === 'shell') {
          release();
          changeDuringShellStart(async () => {
            folders.push(linkedCheckout());
          });
        }
        const start = daemon.sessions.create({ cwd: repo }, 'agent', { siblingOf: caller.id });
        if (stage === 'snapshot') {
          await reading;
          folders.push(linkedCheckout());
          release();
        }
        await expect(start).rejects.toThrow(/cancelled/i);
        if (stage === 'snapshot') expect(launches).not.toHaveBeenCalled();
        expect(writes).not.toHaveBeenCalled();
        expect(existsSync(join(folders[0]!, 'restore.go'))).toBe(true);
        expect(daemon.store.liveIndependentCount(caller.id)).toBe(0);
      },
    );

    it('cancels a sibling launch when another live session takes the checkout during shell startup', async () => {
      await restartDaemon(() => {}, { processFolders: async () => [] });
      const caller = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
      const cwd = linkedWorktree();
      const writes = vi.spyOn(daemon.host, 'write');
      changeDuringShellStart(() => daemon.store.updateSession(caller.id, { workspaces: [cwd] }));
      await expect(
        daemon.sessions.create({ cwd }, 'agent', { siblingOf: caller.id }),
      ).rejects.toThrow(/cancelled/i);
      expect(writes).not.toHaveBeenCalled();
      expect(existsSync(join(cwd, 'restore.go'))).toBe(true);
    });

    it('cancels a sibling launch when the marked owner resumes outside the checkout', async () => {
      await restartDaemon(() => {}, { processFolders: async () => [] });
      const owner = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
      await daemon.sessions.stop(owner.id);
      const caller = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
      const cwd = linkedWorktree();
      const marker = join(repo, '.git/worktrees/repo-wt', MARKER_FILE);
      writeFileSync(marker, owner.id);
      const writes = vi.spyOn(daemon.host, 'write');
      changeDuringShellStart(() => daemon.store.updateSession(owner.id, { state: 'idle' }));
      await expect(
        daemon.sessions.create({ cwd }, 'agent', { siblingOf: caller.id }),
      ).rejects.toThrow(/cancelled/i);
      expect(writes).not.toHaveBeenCalled();
      expect(readFileSync(marker, 'utf8')).toBe(owner.id);
      expect(daemon.store.liveIndependentCount(caller.id)).toBe(0);
    });

    it.each(['live', 'unknown'])(
      'cancels a sibling launch when the enclosing checkout gains a marker (%s owner)',
      async (owner) => {
        await restartDaemon(() => {}, { processFolders: async () => [] });
        const caller = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
        const cwd = join(linkedWorktree(), 'nested');
        mkdirSync(cwd);
        gitRepo(cwd);
        const marker = join(repo, '.git/worktrees/repo-wt', MARKER_FILE);
        const claim = owner === 'live' ? caller.id : 'another-owner';
        const writes = vi.spyOn(daemon.host, 'write');
        changeDuringShellStart(() => writeFileSync(marker, claim));
        await expect(
          daemon.sessions.create({ cwd, inMainCheckout: true }, 'agent', { siblingOf: caller.id }),
        ).rejects.toThrow(/cancelled/i);
        expect(writes).not.toHaveBeenCalled();
        expect(readFileSync(marker, 'utf8')).toBe(claim);
        expect(existsSync(join(cwd, 'restore.go'))).toBe(true);
      },
    );

    it('starts a sibling in a detached linked worktree', async () => {
      await restartDaemon(() => {}, { processFolders: async () => [] });
      const caller = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
      const cwd = linkedWorktree();
      execFileSync('git', ['checkout', '-q', '--detach'], { cwd, env: gitTestEnv });
      const sibling = await daemon.sessions.create({ cwd }, 'agent', { siblingOf: caller.id });
      expect(sibling.cwd).toBe(cwd);
      expect(daemon.sessions.terminals(sibling.id).some((t) => t.alive)).toBe(true);
    });

    it('cancels a sibling launch when the existing checkout changes owner during shell startup', async () => {
      await restartDaemon(() => {}, { processFolders: async () => [] });
      const caller = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
      const checkout = linkedWorktree();
      const marker = join(repo, '.git/worktrees/repo-wt', MARKER_FILE);
      const writes = vi.spyOn(daemon.host, 'write');
      changeDuringShellStart(() => writeFileSync(marker, caller.id));
      await expect(
        daemon.sessions.create({ cwd: checkout }, 'agent', { siblingOf: caller.id }),
      ).rejects.toThrow(/cancelled/i);
      expect(writes).not.toHaveBeenCalled();
      expect(readFileSync(marker, 'utf8')).toBe(caller.id);
      const sibling = daemon.store.listSessions().find((s) => s.id !== caller.id)!;
      expect(sibling.state).toBe('archived');
      expect(daemon.sessions.terminals(sibling.id).some((t) => t.alive)).toBe(false);
      await expect(
        daemon.mcp.call({ sessionEnv: caller.id, parentPid: 0 }, 'declare_workspace', {
          path: checkout,
        }),
      ).resolves.toContain(checkout);
    });

    it.each(['snapshot', 'shell', 'existing checkout shell'])(
      'rejects a workspace declaration during sibling launch (%s)',
      async (stage) => {
        const { release, reading } = await holdMainCheckoutReads(async () => []);
        const caller = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
        const existing = stage === 'existing checkout shell' ? linkedWorktree() : null;
        const declare = (path: string) =>
          daemon.mcp.call({ sessionEnv: caller.id, parentPid: 0 }, 'declare_workspace', { path });
        let attempt: PromiseSettledResult<unknown> | undefined;
        const tryDeclare = async () => {
          [attempt] = await Promise.allSettled([declare(linkedCheckout())]);
        };
        if (stage !== 'snapshot') {
          release();
          changeDuringShellStart(tryDeclare);
        }
        const start = daemon.sessions.create({ cwd: existing ?? repo }, 'agent', {
          siblingOf: caller.id,
        });
        if (stage === 'snapshot') {
          await reading;
          try {
            await tryDeclare();
          } finally {
            release();
          }
        }
        const sibling = await start;
        expect(attempt).toMatchObject({ status: 'rejected', reason: { code: 'worktree_in_use' } });
        expect(daemon.sessions.get(caller.id).workspaces).not.toContain(sibling.cwd);
        await expect(declare(sibling.cwd)).resolves.toContain(sibling.cwd);
      },
    );

    it.each([
      ['main', 'lookup'],
      ['plain', 'lookup'],
      ['main', 'shell'],
      ['plain', 'shell'],
    ])(
      'refuses a sibling launch when a %s folder becomes a linked checkout during %s',
      async (kind, stage) => {
        const caller = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
        const cwd = join(home, 'target');
        mkdirSync(cwd);
        if (kind === 'main') gitRepo(cwd);
        const replace = () => {
          renameSync(cwd, join(home, 'moved'));
          execFileSync('git', ['worktree', 'add', '-q', cwd, '-b', 'taken'], {
            cwd: repo,
            env: gitTestEnv,
          });
        };
        const writes = vi.spyOn(daemon.host, 'write');
        const lookup = gitCommands.repository;
        const spy = vi.spyOn(gitCommands, 'repository');
        try {
          if (stage === 'shell') {
            const spawn = daemon.host.spawn.bind(daemon.host);
            vi.spyOn(daemon.host, 'spawn').mockImplementationOnce((options) => {
              replace();
              return spawn(options);
            });
          } else
            spy.mockImplementationOnce(async (dir) => {
              const result = await lookup(dir);
              replace();
              return result;
            });
          const start = daemon.sessions.create({ cwd, inMainCheckout: true }, 'agent', {
            siblingOf: caller.id,
          });
          if (stage === 'shell') await expect(start).rejects.toThrow(/cancelled/i);
          else await expect(start).rejects.toMatchObject({ code: 'worktree_in_use' });
          expect(writes).not.toHaveBeenCalled();
          expect(existsSync(join(cwd, 'restore.go'))).toBe(true);
        } finally {
          spy.mockRestore();
        }
      },
    );

    it.each(['moved', 'replaced', 'subfolder replaced', 'private Git directory replaced'])(
      'cancels a sibling launch in an existing linked worktree during shell startup (%s)',
      async (change) => {
        await restartDaemon(() => {}, { processFolders: async () => [] });
        const caller = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
        const checkout = linkedWorktree();
        const cwd = join(checkout, 'subfolder');
        mkdirSync(cwd);
        const moved = join(home, 'moved');
        const git = (...args: string[]) =>
          execFileSync('git', args, { cwd: repo, env: gitTestEnv });
        const writes = vi.spyOn(daemon.host, 'write');
        changeDuringShellStart(() => {
          if (change === 'moved') git('worktree', 'move', checkout, moved);
          else if (change === 'private Git directory replaced') {
            const dir = join(repo, '.git/worktrees/repo-wt');
            renameSync(dir, moved);
            cpSync(moved, dir, { recursive: true });
          } else if (change === 'replaced') {
            git('worktree', 'remove', checkout);
            git('worktree', 'add', '-q', checkout, 'session/wt');
            mkdirSync(cwd);
          } else {
            renameSync(cwd, moved);
            mkdirSync(cwd);
          }
        });
        await expect(
          daemon.sessions.create({ cwd }, 'agent', { siblingOf: caller.id }),
        ).rejects.toThrow(/cancelled/i);
        expect(writes).not.toHaveBeenCalled();
        expect(existsSync(join(change === 'moved' ? moved : checkout, 'restore.go'))).toBe(true);
        const sibling = daemon.store.listSessions().find((s) => s.id !== caller.id)!;
        expect(sibling.state).toBe('archived');
        expect(daemon.sessions.terminals(sibling.id).some((t) => t.alive)).toBe(false);
        expect(daemon.store.liveIndependentCount(caller.id)).toBe(0);
      },
    );

    it.each([
      'free',
      'write failure',
      'reservation',
      'owner',
      'process',
      'process during shell startup',
      'unknown',
    ])('rechecks and claims an interrupted sibling checkout on reopen (%s)', async (holder) => {
      await restartDaemon(undefined, { processFolders: async () => [] });
      const owner = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
      await daemon.sessions.stop(owner.id);
      const caller = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
      const cwd = linkedWorktree();
      const marker = join(repo, '.git/worktrees/repo-wt', MARKER_FILE);
      writeFileSync(marker, owner.id);
      changeDuringShellStart(() => daemon.sessions.beginStop());
      await expect(
        daemon.sessions.create({ cwd }, 'agent', { siblingOf: caller.id }),
      ).rejects.toThrow(/cancelled/i);
      const sibling = daemon.store.listSessions().find((s) => s.cwd === cwd)!;
      await restartDaemon(undefined, {
        processFolders: async (pid?: number) => {
          if (holder === 'unknown') throw new Error('cannot scan');
          return holder === 'process' || (pid && holder === 'process during shell startup')
            ? [cwd]
            : [];
        },
      });
      await waitFor(() => !daemon.sessions.get(caller.id).needsReopen);
      if (holder === 'owner') await daemon.sessions.reopen(owner.id);
      const writes = vi.spyOn(daemon.host, 'write');
      if (holder === 'free') {
        await daemon.sessions.reopen(sibling.id);
        expect(writes).toHaveBeenCalled();
        expect(readFileSync(marker, 'utf8').trim()).toBe(sibling.id);
        return;
      }
      if (holder === 'write failure') {
        writes.mockImplementationOnce(() => {
          expect(readFileSync(marker, 'utf8').trim()).toBe(sibling.id);
          throw new Error('terminal write failed');
        });
        await expect(daemon.sessions.reopen(sibling.id)).rejects.toThrow('terminal write failed');
      } else {
        const reopen = () => daemon.sessions.reopen(sibling.id);
        const result =
          holder === 'reservation' ? daemon.sessions.withFolderInUse(cwd, reopen) : reopen();
        await expect(result).rejects.toMatchObject({ code: 'worktree_in_use' });
        expect(writes).not.toHaveBeenCalled();
      }
      expect(readFileSync(marker, 'utf8').trim()).toBe(owner.id);
      expect(daemon.sessions.get(sibling.id).state).toBe('ended');
      expect(daemon.sessions.terminals(sibling.id).some((t) => t.alive)).toBe(false);
    });

    it.each(['unchanged', 'added', 'removed', 'replaced'])(
      'checks the saved enclosing .git directory on sibling reopen (%s)',
      async (change) => {
        const caller = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
        const root = join(home, 'destination');
        const cwd = join(root, 'subfolder');
        mkdirSync(cwd, { recursive: true });
        if (change !== 'added') gitRepo(root);
        changeDuringShellStart(() => daemon.sessions.beginStop());
        await expect(
          daemon.sessions.create({ cwd, inMainCheckout: true }, 'agent', { siblingOf: caller.id }),
        ).rejects.toThrow(/cancelled/i);
        const sibling = daemon.store.listSessions().find((s) => s.id !== caller.id)!;
        await restartDaemon(() => {
          if (change === 'replaced' || change === 'removed')
            renameSync(join(root, '.git'), join(home, 'old-git'));
          if (change === 'replaced')
            cpSync(join(home, 'old-git'), join(root, '.git'), { recursive: true });
          if (change === 'added') gitRepo(root);
        });
        await waitFor(() => !daemon.sessions.get(caller.id).needsReopen);
        const writes = vi.spyOn(daemon.host, 'write');
        if (change === 'unchanged') {
          await daemon.sessions.reopen(sibling.id);
          expect(writes).toHaveBeenCalled();
          return;
        }
        await expect(daemon.sessions.reopen(sibling.id)).rejects.toMatchObject({
          code: 'worktree_in_use',
        });
        expect(writes).not.toHaveBeenCalled();
        expect(daemon.sessions.get(sibling.id).state).toBe('ended');
      },
    );

    it('reopens a sibling in a separate main checkout without claiming it as a linked worktree', async () => {
      const caller = await daemon.sessions.create({ cwd: repo });
      const cwd = separateMainCheckout();
      changeDuringShellStart(() => daemon.sessions.beginStop());
      await expect(
        daemon.sessions.create({ cwd, inMainCheckout: true }, 'agent', { siblingOf: caller.id }),
      ).rejects.toThrow(/cancelled/i);
      const sibling = daemon.store.listSessions().find((s) => s.id !== caller.id)!;
      await restartDaemon(undefined, { processFolders: async () => [cwd] });
      await expect(daemon.sessions.reopen(sibling.id)).resolves.toMatchObject({ cwd });
      expect(existsSync(join(home, 'separate.git', MARKER_FILE))).toBe(false);
    });

    it('reopens an interrupted sibling in a submodule without transferring a marker', async () => {
      const caller = await daemon.sessions.create({ cwd: repo });
      const main = separateMainCheckout();
      execFileSync(
        'git',
        ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', repo, 'lib'],
        { cwd: main, env: gitTestEnv },
      );
      const cwd = join(main, 'lib');
      changeDuringShellStart(() => daemon.sessions.beginStop());
      await expect(
        daemon.sessions.create({ cwd }, 'agent', { siblingOf: caller.id }),
      ).rejects.toThrow(/cancelled/i);
      const sibling = daemon.store.listSessions().find((s) => s.id !== caller.id)!;
      await restartDaemon();
      await expect(daemon.sessions.reopen(sibling.id)).resolves.toMatchObject({ cwd });
      expect(existsSync(join(home, 'separate.git', 'modules', 'lib', MARKER_FILE))).toBe(false);
    });

    it.each(['unchanged', 'owner changed', 'private directory replaced'])(
      'rechecks an interrupted sibling checkout during reopen (%s)',
      async (kind) => {
        const { release, reading } = await holdMainCheckoutReads(async () => []);
        const caller = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
        const start = daemon.sessions.create({ cwd: repo }, 'agent', { siblingOf: caller.id });
        await reading;
        const sibling = daemon.store.listSessions().find((s) => s.id !== caller.id)!;
        daemon.sessions.beginStop();
        release();
        await expect(start).rejects.toThrow(/cancelled/i);
        await restartDaemon();
        await waitFor(() => !daemon.sessions.get(caller.id).needsReopen);
        const dir = execFileSync('git', ['rev-parse', '--absolute-git-dir'], {
          cwd: sibling.cwd,
          encoding: 'utf8',
        }).trim();
        if (kind === 'unchanged') {
          await daemon.sessions.reopen(sibling.id);
          expect(daemon.sessions.terminals(sibling.id).some((t) => t.alive)).toBe(true);
          return;
        }
        changeDuringShellStart(() => {
          if (kind === 'owner changed') writeFileSync(join(dir, MARKER_FILE), 'new-owner\n');
          else {
            renameSync(dir, join(home, 'original'));
            cpSync(join(home, 'original'), dir, { recursive: true });
          }
        });
        const writes = vi.spyOn(daemon.host, 'write');
        await expect(daemon.sessions.reopen(sibling.id)).rejects.toMatchObject({
          code: 'worktree_in_use',
        });
        expect(writes).not.toHaveBeenCalled();
        expect(daemon.sessions.get(sibling.id).state).toBe('ended');
        expect(daemon.sessions.terminals(sibling.id).some((t) => t.alive)).toBe(false);
      },
    );

    it.each(['crash', 'shutdown'])(
      'preserves a replacement checkout when archiving an interrupted sibling after %s',
      async (stage) => {
        const { release, reading } = await holdMainCheckoutReads(async () => []);
        const owner = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
        const start = daemon.sessions.create({ cwd: repo }, 'agent', { siblingOf: owner.id });
        await reading;
        const sibling = daemon.store.listSessions().find((s) => s.id !== owner.id)!;
        const { path, branch } = sibling.createdWorktree!;
        const database = join(home, 'interrupted.db');
        if (stage === 'crash') daemon.store.db.prepare('VACUUM INTO ?').run(database);
        daemon.sessions.beginStop();
        release();
        await expect(start).rejects.toThrow(/cancelled/i);
        await restartDaemon(() => {
          if (stage === 'crash') replacePaths({ ...paths, database });
        });
        const git = (...args: string[]) =>
          execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
        git('worktree', 'remove', path);
        git('worktree', 'add', '-q', path, branch);
        const exclude = join(repo, '.git', 'info', 'exclude');
        writeFileSync(exclude, 'notes.txt\n.sessionhub/\n');
        const notes = join(path, 'notes.txt');
        writeFileSync(notes, 'private notes');
        const logs = join(path, '.sessionhub', 'ci-logs');
        mkdirSync(logs, { recursive: true });
        writeFileSync(join(logs, 'build.log'), 'replacement log');
        expect(git('-C', path, 'status', '--porcelain')).toBe('');
        await restartDaemon();
        await expect(daemon.sessions.reopen(sibling.id)).rejects.toMatchObject({
          code: 'worktree_in_use',
        });
        expect(daemon.sessions.get(sibling.id).state).toBe('ended');
        await daemon.sessions.archive(sibling.id, 'archive');
        expect(readFileSync(notes, 'utf8')).toBe('private notes');
        expect(readFileSync(join(logs, 'build.log'), 'utf8')).toBe('replacement log');
        expect(git('-C', path, 'branch', '--show-current')).toBe(branch);
        expect(daemon.sessions.get(sibling.id).createdWorktree).toBeNull();
      },
    );

    it.each(['parent', 'root'])(
      'ends a pending %s sibling launch on crash recovery and reopens a sent one',
      async (placement) => {
        const parent = await daemon.sessions.create({ cwd: repo });
        const caller = await daemon.sessions.create({ cwd: repo, parentId: parent.id });
        const start = () =>
          daemon.sessions.create(
            {
              cwd: repo,
              prompt: 'Check the import.',
              ...(placement === 'parent' ? { parentId: parent.id } : {}),
            },
            'agent',
            { siblingOf: caller.id },
          );
        const sent = await start();
        const database = join(home, 'before-command.db');
        vi.spyOn(daemon.host, 'waitForOutput').mockImplementationOnce(async () => {
          daemon.store.db.prepare('VACUUM INTO ?').run(database);
        });
        const pending = await start();
        await restartDaemon(() => {
          replacePaths({ ...paths, database });
        });
        await waitFor(() => !daemon.sessions.get(sent.id).needsReopen);
        expect(daemon.sessions.terminals(sent.id).some((t) => t.alive)).toBe(true);
        expect(daemon.sessions.get(pending.id)).toMatchObject({
          state: 'ended',
          needsReopen: false,
        });
        expect(daemon.sessions.terminals(pending.id).some((t) => t.alive)).toBe(false);
        if (placement === 'root') expect(daemon.store.liveIndependentCount(parent.id)).toBe(1);
      },
    );

    it.each(['scan', 'shell error'])(
      'avoids SQLite when a late %s finishes after shutdown',
      async (stage) => {
        const entered = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        await restartDaemon(undefined, {
          processFolders: async (pid?: number) => {
            if (pid) {
              entered.resolve();
              await release.promise;
            }
            return [];
          },
        });
        const caller = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
        const cwd = linkedWorktree();
        if (stage === 'shell error')
          vi.spyOn(daemon.host, 'waitForOutput').mockImplementationOnce(async () => {
            entered.resolve();
            await release.promise;
            throw new Error('shell failed');
          });
        const start = daemon.sessions.create({ cwd }, 'agent', { siblingOf: caller.id });
        try {
          await entered.promise;
          daemon.sessions.beginStop();
          await daemon.sessions.settleStarts(1);
          await daemon.stop();
        } finally {
          release.resolve();
        }
        await expect(start).rejects.toThrow(stage === 'scan' ? /cancelled/i : /shell failed/);
      },
    );

    it.each(['snapshot', 'shell'])(
      'does not reopen a sibling launch cancelled by shutdown during the %s',
      async (stage) => {
        const { release, reading } = await holdMainCheckoutReads();
        const caller = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
        const sent = await daemon.sessions.create({ cwd: repo, inMainCheckout: true }, 'agent', {
          siblingOf: caller.id,
        });
        const writes = vi.spyOn(daemon.host, 'write');
        if (stage === 'shell') {
          release();
          vi.spyOn(daemon.host, 'waitForOutput').mockImplementationOnce(async () => {
            daemon.sessions.beginStop();
          });
        }
        const start = daemon.sessions.create(
          { cwd: repo, prompt: 'Check the import.', inMainCheckout: stage === 'shell' },
          'agent',
          { siblingOf: caller.id },
        );
        if (stage === 'snapshot') {
          await reading;
          daemon.sessions.beginStop();
          release();
        }
        await expect(start).rejects.toThrow(/cancelled/i);
        expect(writes).not.toHaveBeenCalled();
        const sibling = daemon.store
          .listSessions()
          .find((s) => s.id !== caller.id && s.id !== sent.id)!;
        await restartDaemon();
        await waitFor(() => !daemon.sessions.get(sent.id).needsReopen);
        expect(daemon.sessions.terminals(sent.id).some((t) => t.alive)).toBe(true);
        expect(daemon.sessions.get(sibling.id)).toMatchObject({
          state: 'ended',
          needsReopen: false,
        });
        expect(daemon.sessions.terminals(sibling.id).some((t) => t.alive)).toBe(false);
        expect(daemon.store.liveIndependentCount(caller.id)).toBe(1);
      },
    );

    it.each([
      ['destination', 'admission'],
      ['ancestor', 'admission'],
      ['main checkout subdirectory', 'admission'],
      ['destination', 'shell'],
      ['ancestor', 'shell'],
      ['main checkout subdirectory', 'shell'],
    ])('refuses a new Git entry in the %s during sibling %s', async (where, stage) => {
      const owner = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
      const target = join(where === 'main checkout subdirectory' ? repo : home, 'target');
      const cwd = where === 'ancestor' ? join(target, 'sub') : target;
      mkdirSync(cwd, { recursive: true });
      const original = statSync(cwd, { bigint: true }).ino;
      const register = () => {
        const args =
          where === 'ancestor'
            ? ['init', '-q', '--separate-git-dir', join(home, 'git-data'), target]
            : ['worktree', 'add', '-q', '-b', 'taken', target];
        execFileSync('git', args, { cwd: repo, env: gitTestEnv });
      };
      const writes = vi.spyOn(daemon.host, 'write');
      const lookup = gitCommands.repository;
      const spy = vi.spyOn(gitCommands, 'repository');
      try {
        if (stage === 'shell') changeDuringShellStart(register);
        else
          spy.mockImplementationOnce(async (dir) => {
            const result = await lookup(dir);
            register();
            return result;
          });
        const start = daemon.sessions.create({ cwd, inMainCheckout: true }, 'agent', {
          siblingOf: owner.id,
        });
        if (stage === 'shell') await expect(start).rejects.toThrow(/cancelled/i);
        else await expect(start).rejects.toMatchObject({ code: 'worktree_in_use' });
        expect(writes).not.toHaveBeenCalled();
        expect(statSync(cwd, { bigint: true }).ino).toBe(original);
        expect(existsSync(join(target, '.git'))).toBe(true);
      } finally {
        spy.mockRestore();
      }
    });

    it.each(['replacement', 'enclosing checkout'])(
      'cancels a sibling when the Git layout changes around the same folder (%s)',
      async (change) => {
        const caller = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
        const outer = join(home, 'outer');
        const root = join(outer, 'inner');
        const cwd = join(root, 'sub');
        mkdirSync(cwd, { recursive: true });
        gitRepo(root);
        const original = statSync(cwd, { bigint: true }).ino;
        const linked = linkedWorktree();
        const destination = change === 'replacement' ? root : outer;
        changeDuringShellStart(() => {
          if (change === 'replacement') renameSync(join(root, '.git'), join(home, 'previous'));
          renameSync(join(linked, '.git'), join(destination, '.git'));
          execFileSync('git', ['worktree', 'repair', destination], {
            cwd: repo,
            env: gitTestEnv,
            stdio: 'pipe',
          });
        });
        const writes = vi.spyOn(daemon.host, 'write');
        await expect(
          daemon.sessions.create({ cwd, inMainCheckout: true }, 'agent', { siblingOf: caller.id }),
        ).rejects.toThrow(/cancelled/i);
        expect(writes).not.toHaveBeenCalled();
        expect(statSync(cwd, { bigint: true }).ino).toBe(original);
        expect(existsSync(join(destination, '.git'))).toBe(true);
      },
    );

    it('preserves a nested checkout added to a new sibling worktree during shell startup', async () => {
      await turnOn();
      const cwd = join(repo, 'sub');
      mkdirSync(cwd);
      writeFileSync(join(cwd, 'file'), 'tracked');
      execFileSync('git', ['add', 'sub'], { cwd: repo, env: gitTestEnv });
      execFileSync('git', ['commit', '-qm', 'subfolder'], { cwd: repo, env: gitTestEnv });
      const caller = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
      const writes = vi.spyOn(daemon.host, 'write');
      changeDuringShellStart(() => {
        execFileSync('git', ['init', '-q'], {
          cwd: join(linkedCheckout(), 'sub'),
          env: gitTestEnv,
        });
      });
      await expect(
        daemon.sessions.create({ cwd }, 'agent', { siblingOf: caller.id }),
      ).rejects.toThrow(/cancelled/i);
      expect(writes).not.toHaveBeenCalled();
      expect(existsSync(join(linkedCheckout(), 'sub', '.git'))).toBe(true);
    });

    it.each(['spawn', 'exit', 'changed owner'])(
      'keeps the completed checkout after a failed sibling start (%s)',
      async (stage) => {
        await turnOn();
        const owner = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
        const writes = vi.spyOn(daemon.host, 'write');
        if (stage === 'exit') {
          vi.spyOn(daemon.host, 'waitForOutput').mockImplementationOnce(async (id) => {
            daemon.host.kill(id);
            await daemon.host.waitForExit(id, 5000);
          });
        } else {
          vi.spyOn(daemon.host, 'spawn').mockImplementationOnce(() => {
            if (stage === 'changed owner') {
              const dir = execFileSync('git', ['rev-parse', '--absolute-git-dir'], {
                cwd: linkedCheckout(),
                encoding: 'utf8',
              }).trim();
              writeFileSync(join(dir, MARKER_FILE), owner.id);
            }
            throw new Error('terminal allocation failed');
          });
        }
        await expect(
          daemon.sessions.create({ cwd: repo }, 'agent', { siblingOf: owner.id }),
        ).rejects.toThrow(stage === 'exit' ? /cancelled/i : /allocation failed/);
        const sibling = daemon.store.listSessions().find((s) => s.id !== owner.id)!;
        expect(sibling.state).toBe('ended');
        expect(writes).not.toHaveBeenCalled();
        expect(existsSync(sibling.cwd)).toBe(true);
        expect(sibling.createdWorktree).toBeNull();
        expect(
          execFileSync('git', ['branch', '--list', 'session/*'], { cwd: repo, encoding: 'utf8' }),
        ).toContain('session/' + shortOf(sibling.id));
      },
    );

    it('keeps the sibling checkout after archive waits for shell exit', async () => {
      await turnOn();
      const owner = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
      const shell = Promise.withResolvers<void>();
      const waiting = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const wait = daemon.host.waitForExit.bind(daemon.host);
      vi.spyOn(daemon.host, 'waitForExit').mockImplementationOnce(async (id, timeout) => {
        await wait(id, timeout);
        waiting.resolve();
        await release.promise;
      });
      vi.spyOn(daemon.host, 'waitForOutput').mockImplementationOnce(async () => {
        shell.resolve();
        await waiting.promise;
      });
      const start = daemon.sessions.create({ cwd: repo }, 'agent', { siblingOf: owner.id });
      await shell.promise;
      const sibling = daemon.store.listSessions().find((s) => s.id !== owner.id)!;
      const archive = daemon.sessions.archive(sibling.id, 'archive');
      try {
        await expect(start).rejects.toThrow(/cancelled/i);
        expect(existsSync(sibling.cwd)).toBe(true);
      } finally {
        release.resolve();
        await archive;
      }
      expect(existsSync(sibling.cwd)).toBe(true);
      expect(daemon.sessions.get(sibling.id).state).toBe('archived');
      expect(activityOf(sibling.id)).toContain(
        `Kept the worktree ${sibling.cwd} and its branch ${sibling.createdWorktree!.branch} for manual cleanup after cancellation`,
      );
    });

    it('retries a failed registration unlock on restart', async () => {
      await turnOn();
      const { git, tryGit } = gitCommands;
      const unlock = vi.spyOn(gitCommands, 'git').mockImplementation(async (dir, args, ...rest) => {
        if (args[1] === 'unlock') throw new Error('unlock failed');
        return git(dir, args, ...rest);
      });
      const retry = vi
        .spyOn(gitCommands, 'tryGit')
        .mockImplementation(async (dir, args, ...rest) => {
          if (args[1] === 'unlock') return null;
          return tryGit(dir, args, ...rest);
        });
      try {
        await expect(daemon.sessions.create({ cwd: repo })).rejects.toThrow(/unlock failed/);
        const path = linkedCheckout();
        await expect(daemon.sessions.create({ cwd: path })).rejects.toMatchObject({
          code: 'worktree_in_use',
        });
        await restartDaemon();
        await expect(daemon.sessions.withFolderInUse(path, () => {})).rejects.toMatchObject({
          code: 'worktree_in_use',
        });
        await expect(daemon.sessions.create({ cwd: path })).rejects.toMatchObject({
          code: 'worktree_in_use',
        });
      } finally {
        unlock.mockRestore();
        retry.mockRestore();
      }
      const failed = linkedCheckout();
      expect(daemon.store.value('pendingWorktrees')).toContain(JSON.stringify(failed));
      await restartDaemon();
      await waitFor(() => daemon.store.value('pendingWorktrees') === null);
      expect(existsSync(failed)).toBe(false);
    });

    it.each(['insert', 'commit'])(
      'retains the worktree journal after a failed session %s',
      async (step) => {
        await turnOn();
        const { db } = daemon.store;
        db.exec(`
          CREATE TABLE reject_session (
            id TEXT REFERENCES sessions(id) ${step === 'commit' ? 'DEFERRABLE INITIALLY DEFERRED' : ''}
          );
          CREATE TRIGGER reject_insert AFTER INSERT ON sessions BEGIN
            INSERT INTO reject_session VALUES ('missing');
          END;
        `);
        await expect(daemon.sessions.create({ cwd: repo })).rejects.toThrow(/foreign key/i);
        db.exec('DROP TRIGGER reject_insert; DROP TABLE reject_session;');
        const pending = daemon.store.value('pendingWorktrees');
        const failed = linkedCheckout();
        expect(pending).toContain(JSON.stringify(failed));
        const next = await daemon.sessions.create({ cwd: repo });
        expect(daemon.store.value('pendingWorktrees')).toBe(pending);
        await restartDaemon();
        await waitFor(() => daemon.store.value('pendingWorktrees') === null);
        expect(existsSync(failed)).toBe(true);
        expect(existsSync(next.cwd)).toBe(true);
      },
    );

    it('lets a stop wait for a start that waits for its snapshot, and starts no agent', async () => {
      const { release, reading, launches } = await holdMainCheckoutReads();
      let settled = false;
      const start = daemon.sessions
        .create({ cwd: repo })
        .catch(() => null)
        .finally(() => (settled = true));
      await reading;
      await daemon.stop();
      expect(settled).toBe(true);
      expect(launches).not.toHaveBeenCalled();
      release();
      await start;
    });

    it('leaves no worktree or branch when the daemon stops during a start', async () => {
      await turnOn();
      execFileSync('git', ['remote', 'add', 'origin', 'ssh://example.invalid/repo.git'], {
        cwd: repo,
      });
      const saved = process.env.GIT_SSH_COMMAND;
      // Holds each fetch, and so the start, for a second.
      process.env.GIT_SSH_COMMAND = 'sleep 1; false';
      try {
        const start = daemon.sessions.create({ cwd: repo }).catch((error: unknown) => error);
        await new Promise((resolve) => setTimeout(resolve, 300));
        await daemon.stop();
        expect(await start).toBeInstanceOf(Error);
      } finally {
        if (saved === undefined) delete process.env.GIT_SSH_COMMAND;
        else process.env.GIT_SSH_COMMAND = saved;
      }
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
      expect(git('branch', '--list', 'session/*')).toBe('');
      expect(git('worktree', 'list', '--porcelain')).not.toContain(`worktree ${slashed(repo)}-`);
    });

    it.each([
      ['branch', 'update-ref'],
      ['add', 'worktree'],
      ['occupied', 'worktree'],
      ['advanced branch', 'worktree'],
      ['advanced branch with foreign lock', 'worktree'],
      ['foreign lock', 'worktree'],
      ['read-tree', 'read-tree'],
      ['staged edit', 'read-tree'],
      ['index lock', 'read-tree'],
      ['checkout-index', 'checkout-index'],
      ['abandoned index lock', 'checkout-index'],
      ['published index lock', 'rev-parse'],
      ['replacement index lock', 'checkout-index'],
      ['new owner', 'checkout-index'],
      ['other branch', 'update-ref'],
    ] as const)(
      'bounds shutdown and checks the owner on restart after an interrupted %s',
      async (stage, command) => {
        await turnOn();
        const git = gitCommands.git;
        const ready = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const spy = vi.spyOn(gitCommands, 'git').mockImplementation(async (dir, args, ...rest) => {
          const pause =
            args[0] === command &&
            (command !== 'rev-parse' ||
              (args[1] === '--verify' && dir !== repo && existsSync(join(dir, 'restore.go')))) &&
            (command !== 'worktree' || args[1] === 'add') &&
            (command !== 'update-ref' || args.includes('--create-reflog'));
          const result = await git(dir, args, ...rest);
          if (pause) {
            ready.resolve();
            await release.promise;
          }
          return result;
        });
        const start = daemon.sessions.create({ cwd: repo }).catch((error: unknown) => error);
        const run = (...args: string[]) =>
          execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
        try {
          await Promise.race([ready.promise, start]);
          const branch = run('branch', '--list', 'session/*', '--format=%(refname:short)');
          expect(branch).toMatch(/^session\//);
          const path = join(repo, '..', 'repo-' + branch.slice('session/'.length));
          daemon.sessions.beginStop();
          const stopped = await Promise.race([
            daemon.sessions.settleStarts(1).then(() => true),
            new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 500)),
          ]);
          expect(stopped).toBe(true);
          spy.mockRestore();
          await daemon.stop();
          if (stage.endsWith(' index lock')) {
            const lock = join(run('-C', path, 'rev-parse', '--absolute-git-dir'), 'index.lock');
            expect(existsSync(lock)).toBe(true);
            if (stage === 'replacement index lock') {
              renameSync(lock, lock + '.old');
              writeFileSync(lock, readFileSync(lock + '.old'));
            }
            await startDaemon();
            await waitFor(() => daemon.store.value('pendingWorktrees') === null);
            expect(existsSync(lock)).toBe(stage === 'replacement index lock');
            expect(existsSync(join(path, 'restore.go'))).toBe(true);
            return;
          }
          if (stage.startsWith('advanced branch')) {
            run('commit', '--allow-empty', '-qm', 'advance after shutdown');
            run('update-ref', 'refs/heads/' + branch, 'HEAD');
          }
          if (stage.endsWith('foreign lock')) {
            run('worktree', 'unlock', path);
            run('worktree', 'lock', '--reason', 'another owner', path);
          } else if (stage === 'staged edit') {
            run('-C', path, 'read-tree', '--empty');
          } else if (stage === 'index lock') {
            const gitDir = run('-C', path, 'rev-parse', '--absolute-git-dir');
            writeFileSync(join(gitDir, 'index.lock'), 'busy');
          } else if (stage === 'new owner') {
            const gitDir = run('-C', path, 'rev-parse', '--absolute-git-dir');
            writeFileSync(join(gitDir, MARKER_FILE), 'another-session');
          } else if (stage === 'other branch') {
            run('branch', '-D', branch);
            run('branch', branch);
          }
          release.resolve();
          expect(await start).toBeInstanceOf(Error);
          const folders = stage === 'occupied' || stage === 'foreign lock' ? [path] : [];
          await startDaemon({ processFolders: async () => folders });
          if (stage === 'advanced branch') await daemon.sessions.withFolderInUse(path, () => {});
          await waitFor(() => daemon.store.value('pendingWorktrees') === null);
          if (stage.startsWith('advanced branch')) {
            expect(run('-C', path, 'rev-parse', 'HEAD')).toBe(run('rev-parse', 'HEAD'));
            expect(run('-C', path, 'symbolic-ref', 'HEAD')).toBe('refs/heads/' + branch);
          }
          if (stage === 'occupied' || stage === 'advanced branch')
            expect(run('worktree', 'list', '--porcelain')).not.toContain('locked');
          if (stage === 'occupied') {
            folders.length = 0;
            await daemon.sessions.withFolderInUse(path, () => {});
          }
          if (stage.endsWith('foreign lock'))
            expect(run('worktree', 'list', '--porcelain')).toContain('locked another owner');
          const keepFolder = [
            'occupied',
            'advanced branch',
            'advanced branch with foreign lock',
            'foreign lock',
            'checkout-index',
            'new owner',
            'staged edit',
            'index lock',
          ].includes(stage);
          expect(run('branch', '--list', branch)).toContain(branch);
          expect(existsSync(path)).toBe(keepFolder);
          expect(daemon.store.listSessions()).toHaveLength(0);
        } finally {
          spy.mockRestore();
          release.resolve();
          await start;
        }
      },
    );

    it('stops Git during registration cleanup at the shutdown deadline and retries on restart', async () => {
      await turnOn();
      const { sessions } = daemon;
      const { git } = gitCommands;
      const add = vi.spyOn(gitCommands, 'git').mockImplementation(async (dir, args, ...rest) => {
        const result = await git(dir, args, ...rest);
        if (args[0] === 'worktree' && args[1] === 'add') sessions.beginStop();
        return result;
      });

      // Only the cleanup command must hang. A stub on PATH can also catch the next test's git add.
      const cleaning = Promise.withResolvers<void>();
      const { spawnTree } = processes;
      let blocked: ChildProcess | undefined;
      const slow = vi.spyOn(processes, 'spawnTree').mockImplementation((command, args, options) => {
        if (blocked || !args.includes('reflog')) return spawnTree(command, args, options);
        blocked = spawnTree(process.execPath, ['-e', 'setTimeout(() => {}, 20_000)'], options);
        blocked.once('spawn', cleaning.resolve);
        return blocked;
      });
      onTestFinished(() => {
        add.mockRestore();
        slow.mockRestore();
        blocked?.kill('SIGKILL');
      });

      let settled = false;
      const start = sessions.create({ cwd: repo }).finally(() => {
        settled = true;
      });
      await Promise.race([cleaning.promise, start]);
      await sessions.settleStarts(1);
      await daemon.stop();
      await waitFor(() => settled, 2000);
      await expect(start).rejects.toThrow();

      const worktrees = () =>
        execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: repo, encoding: 'utf8' });
      expect(worktrees()).toContain('locked sessionhub registration');
      await startDaemon();
      await waitFor(() => daemon.store.value('pendingWorktrees') === null);
      expect(worktrees()).not.toContain('locked');
    });

    it('preserves the launch error when archive cleanup finishes after SQLite closes', async () => {
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      await restartDaemon(undefined, {
        processFolders: async () => {
          entered.resolve();
          await release.promise;
          return [];
        },
      });
      await turnOn();
      const start = daemon.sessions.create({ cwd: repo }, 'owner', {
        beforeLaunch: async () => {
          throw new Error('setup failed');
        },
      });
      try {
        await entered.promise;
        daemon.sessions.beginStop();
        await daemon.sessions.settleStarts(1);
        await daemon.stop();
      } finally {
        release.resolve();
      }
      await expect(start).rejects.toThrow('setup failed');
    });

    it.each(['branch', 'add', 'read-tree'])(
      'cleans up a start when the daemon stops during the %s step',
      async (step) => {
        await turnOn();
        const bin = join(home, 'slow-git');
        mkdirSync(bin);
        const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
        const ready = join(home, 'git-ready');
        const pause =
          step === 'read-tree'
            ? `touch '${slashed(ready)}'; sleep 20`
            : `'${real}' "$@" || exit 1; touch '${slashed(ready)}'; sleep 0.5; exit 0`;
        writeProgram(
          bin,
          'git',
          `for arg; do if [ "$arg" = '${step === 'branch' ? '--create-reflog' : step}' ]; then ${pause}; fi; done\nexec '${real}' "$@"`,
        );
        const saved = process.env.PATH;
        const git = (...args: string[]) =>
          execFileSync('git', args, {
            cwd: repo,
            encoding: 'utf8',
            env: { ...process.env, PATH: saved },
          }).trim();
        process.env.PATH = `${bin}${delimiter}${saved}`;
        try {
          const start = daemon.sessions.create({ cwd: repo }).catch((error: unknown) => error);
          await waitFor(() => existsSync(ready));
          daemon.sessions.beginStop();
          await daemon.sessions.settleStarts(3000);
          const branch = git('branch', '--list', 'session/*', '--format=%(refname:short)');
          expect(branch).toMatch(/^session\/[a-f0-9]{8}$/);
          expect(existsSync(`${repo}-${branch.slice('session/'.length)}`)).toBe(false);
          expect(git('worktree', 'list', '--porcelain')).not.toContain('locked');
          expect(await start).toBeInstanceOf(Error);
        } finally {
          process.env.PATH = saved;
        }
      },
    );

    it('refuses to start in the main checkout when git cannot read the repository', async () => {
      await turnOn();
      writeFileSync(join(repo, '.git', 'config'), '[core\n');
      await expect(client.request('sessions.create', { cwd: repo })).rejects.toMatchObject({
        code: 'worktree_failed',
      });
      const inMain = await client.request('sessions.create', { cwd: repo, inMainCheckout: true });
      expect(inMain.cwd).toBe(realpathSync(repo));
    });

    it('counts a live session that declared the linked worktree as a workspace as its holder', async () => {
      await turnOn();
      const linked = join(home, 'linked');
      execFileSync('git', ['worktree', 'add', '-q', linked, '-b', 'linked'], { cwd: repo });
      const other = await client.request('sessions.create', {
        cwd: repo,
        inMainCheckout: true,
        title: 'Login bug',
      });
      await client.request('mcp.call', {
        caller: { sessionEnv: other.id, parentPid: 0 },
        tool: 'declare_workspace',
        args: { path: linked },
      });
      await expect(
        client.request('sessions.create', { cwd: linked, warnIfWorktreeInUse: true }),
      ).rejects.toMatchObject({ code: 'worktree_in_use' });
    });
  });
});
