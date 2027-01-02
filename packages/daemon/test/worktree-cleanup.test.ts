import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import * as gitCommands from '../src/git/git.ts';
import * as childProcess from '../src/sessions/child-process.ts';
import * as folderUse from '../src/worktrees/folders-in-use.ts';
import * as removal from '../src/worktrees/remove-unused.ts';
import { MARKER_FILE, markerOwnerPath } from '../src/worktrees/hooks.ts';
import * as sessionWorktrees from '../src/worktrees/session-worktree.ts';
import { slashed } from '../../../test/platform.ts';
import { fakeAgentCommand } from './helpers.ts';
import { FakeCodeHost, prRead } from './fake-code-host.ts';
import { RateLimitError } from '../src/hosts/code-host.ts';
import { HostRegistry } from '../src/hosts/registry.ts';
import { waitFor } from './review-daemon.ts';
import {
  client,
  daemon,
  home,
  paths,
  repo,
  restartDaemon,
  setConfig,
  startSession,
  useDaemon,
} from './daemon-suite.ts';

describe('worktrees of archived sessions', () => {
  useDaemon();

  it('marks a worktree that the agent makes with its session, and leaves shell tabs alone', async () => {
    const wrapper = join(home, 'agent-wrapper.sh');
    const worktree = join(home, 'made-by-agent');
    writeFileSync(
      wrapper,
      `git worktree add -q '${slashed(worktree)}' -b feat/made\n` +
        `env > '${slashed(join(home, 'agent.env'))}'\n` +
        `exec ${fakeAgentCommand} "$@"\n`,
    );
    await setConfig({ agents: { fake: { command: `/bin/sh ${slashed(wrapper)}`, resume: null } } });
    const { session } = await startSession();
    const marker = join(repo, '.git', 'worktrees', 'made-by-agent', 'sessionhub-session');
    await waitFor(() => existsSync(marker));
    expect(readFileSync(marker, 'utf8')).toBe(`${session.id}\n`);
    expect(readFileSync(join(home, 'agent.env'), 'utf8')).toContain(
      `=${join(paths.stateDir, 'git-hooks')}\n`,
    );
    const shell = await client.request('terminals.openShell', { sessionId: session.id });
    await client.request('terminals.write', {
      terminalId: shell.id,
      data: `env > '${slashed(join(home, 'shell.env'))}'\r`,
    });
    await waitFor(
      () =>
        existsSync(join(home, 'shell.env')) &&
        readFileSync(join(home, 'shell.env'), 'utf8').includes('PATH='),
    );
    expect(readFileSync(join(home, 'shell.env'), 'utf8')).not.toContain('git-hooks');
  });

  it('lists the worktree that an agent made, and refuses to remove it while it holds work', async () => {
    const wrapper = join(home, 'agent-wrapper.sh');
    const worktree = join(home, 'listed-worktree');
    writeFileSync(
      wrapper,
      `git worktree add -q '${slashed(worktree)}' -b feat/listed\n` +
        `exec ${fakeAgentCommand} "$@"\n`,
    );
    await setConfig({ agents: { fake: { command: `/bin/sh ${slashed(wrapper)}`, resume: null } } });
    const { session } = await startSession();
    const marker = join(repo, '.git', 'worktrees', 'listed-worktree', 'sessionhub-session');
    await waitFor(() => existsSync(marker));
    writeFileSync(join(worktree, 'draft.txt'), 'draft\n');
    const list = await client.request('worktrees.list', { sessionId: session.id });
    expect(list).toEqual([
      expect.objectContaining({
        // The daemon gives real paths, and the temporary folder can be behind a link, as on macOS.
        path: realpathSync(worktree),
        name: 'listed-worktree',
        branch: 'feat/listed',
        sessionId: session.id,
        state: 'unsaved',
      }),
    ]);
    await expect(
      client.request('worktrees.remove', { sessionId: session.id, path: worktree }),
    ).rejects.toThrow('listed-worktree is not safe to remove');
    expect(existsSync(worktree)).toBe(true);
  });

  describe('session worktrees on archive', () => {
    const gitIn = (cwd: string, ...args: string[]) =>
      execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
    const branchExists = (branch: string) => gitIn(repo, 'branch', '--list', branch) !== '';
    const activity = (sessionId: string) =>
      daemon.store.activityOf([sessionId]).map((entry) => entry.text);

    /** A promise that `release` resolves, to hold a step of the daemon in a test. */
    const gate = () => {
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      return { held, release };
    };

    /** A session worktree at main made with git, and the session's record of it. */
    const sessionWorktree = (name: string) => {
      const path = join(repo, '..', name);
      const branch = `session/${name}`;
      gitIn(repo, 'worktree', 'add', '-q', '--no-track', '-b', branch, path, 'main');
      return { path, branch, baseCommit: gitIn(repo, 'rev-parse', 'main'), baseRef: 'main' };
    };

    const pullRequestWorktree = async (
      state: 'MERGED' | 'OPEN' | 'CLOSED' = 'MERGED',
      rename = true,
    ) => {
      gitIn(repo, 'remote', 'add', 'origin', 'https://github.com/acme/widgets.git');
      const created = { ...sessionWorktree('export'), mainCheckout: repo };
      const { id } = await daemon.sessions.create({ cwd: created.path });
      daemon.store.updateSession(id, { createdWorktree: created });
      const branch = rename ? 'feat/export' : created.branch;
      if (rename) gitIn(created.path, 'branch', '-m', branch);
      writeFileSync(join(created.path, '.gitignore'), 'node_modules/\n.env\ndist/*.js\n');
      mkdirSync(join(created.path, 'dist'));
      writeFileSync(join(created.path, 'dist', '.gitkeep'), '');
      gitIn(created.path, 'add', '.gitignore', 'dist/.gitkeep');
      gitIn(created.path, 'commit', '-qm', 'export');
      const head = gitIn(created.path, 'rev-parse', 'HEAD');
      const url = 'https://github.com/acme/widgets/pull/5';
      const artifact = daemon.store.addArtifact(id, { kind: 'pr', title: 'Export', url });
      daemon.store.setPullRequest(
        artifact.id,
        'Export',
        prRead({ state, headRefOid: head, headRefName: branch }).status,
      );
      return { id, branch, head, url, path: created.path };
    };

    it('removes a merged worktree with generated output on archive and keeps its branch', async () => {
      const { id, path, branch, head } = await pullRequestWorktree();
      mkdirSync(join(path, 'node_modules'));
      writeFileSync(join(path, 'node_modules', 'installed'), 'dependency');
      writeFileSync(join(path, 'dist', 'bundle.js'), 'generated');
      await daemon.sessions.archive(id, 'archive');
      expect(existsSync(path)).toBe(false);
      expect(gitIn(repo, 'rev-parse', branch)).toBe(head);
      expect(daemon.store.getSession(id)?.createdWorktree).toBeNull();
      expect(activity(id)).toContainEqual(expect.stringContaining('Removed the merged worktree'));
    });

    it('keeps the original session branch if its pull request merged without a rename', async () => {
      const { id, path, branch, head } = await pullRequestWorktree('MERGED', false);
      await daemon.sessions.archive(id, 'archive');
      expect(existsSync(path)).toBe(false);
      expect(gitIn(repo, 'rev-parse', branch)).toBe(head);
    });

    it('requires the worktree and main checkout to agree about origin', async () => {
      const { id, path } = await pullRequestWorktree();
      gitIn(repo, 'remote', 'remove', 'origin');
      gitIn(repo, 'config', 'extensions.worktreeConfig', 'true');
      gitIn(
        repo,
        'config',
        '--worktree',
        'remote.origin.url',
        'https://github.com/acme/widgets.git',
      );
      gitIn(
        path,
        'config',
        '--worktree',
        'remote.origin.url',
        'https://github.com/fork/widgets.git',
      );
      await daemon.sessions.archive(id, 'archive');
      expect(existsSync(path)).toBe(true);
      expect((await client.request('worktrees.checkArchived', { sessionId: id })).eligible).toBe(
        false,
      );
    });

    it('holds shutdown until Git finishes a confirmed removal', async () => {
      const { id, path } = await pullRequestWorktree();
      const draft = join(path, 'draft');
      writeFileSync(draft, 'local');
      await daemon.sessions.archive(id, 'archive');
      unlinkSync(draft);
      const selection = await client.request('worktrees.checkArchived', { sessionId: id });
      expect(selection.eligible).toBe(true);
      const removing = gate();
      const finish = gate();
      const run = gitCommands.tryGit;
      const git = vi.spyOn(gitCommands, 'tryGit').mockImplementation(async (dir, args, env) => {
        if (args[0] === 'worktree' && args[1] === 'remove' && args[2] === path) {
          removing.release();
          await finish.held;
        }
        return run(dir, args, env);
      });
      const request = client.request('worktrees.removeArchived', { selection });
      try {
        await expectBlocked(request, removing.held);
        daemon.sessions.beginStop();
        await expectBlocked(daemon.sessions.settleStops(), removing.held);
      } finally {
        finish.release();
        git.mockRestore();
        await request;
      }
      expect((await request).removed).toBe(true);
      expect(daemon.store.getSession(id)?.createdWorktree).toBeNull();
    });

    it('recognizes the original main checkout with a separate Git directory', async () => {
      gitIn(repo, 'init', '-q', '--separate-git-dir', join(home, 'git-data'));
      const { id, path, branch } = await pullRequestWorktree();
      await daemon.sessions.archive(id, 'archive');
      expect(existsSync(path)).toBe(false);
      expect(branchExists(branch)).toBe(true);
    });

    it.each([
      ['5/files', true],
      ['6', false],
    ] as const)('checks the identity of another PR link ending in %s', async (suffix, remove) => {
      const { id, path, url, head } = await pullRequestWorktree();
      const link = daemon.store.addArtifact(id, {
        kind: 'pr',
        url: new URL(suffix, url).href,
        title: 'Changes',
      });
      daemon.store.setPullRequest(
        link.id,
        'Changes',
        prRead({ state: 'MERGED', headRefOid: head }).status,
      );
      await daemon.sessions.archive(id, 'archive');
      expect(existsSync(path)).toBe(!remove);
    });

    it('keeps the worktree if origin changes during the last process check', async () => {
      let scanning = false;
      let checks = 0;
      await restartDaemon(undefined, {
        processFolders: async () => {
          if (scanning && ++checks === 2)
            gitIn(repo, 'remote', 'set-url', 'origin', 'https://github.com/acme/other.git');
          return [];
        },
      });
      const { id, path } = await pullRequestWorktree();
      const draft = join(path, 'draft');
      writeFileSync(draft, 'local');
      await daemon.sessions.archive(id, 'archive');
      unlinkSync(draft);
      const selection = await client.request('worktrees.checkArchived', { sessionId: id });
      expect(selection.eligible).toBe(true);
      scanning = true;
      const result = await client.request('worktrees.removeArchived', { selection });
      expect(checks).toBe(2);
      expect(result.removed).toBe(false);
      expect(existsSync(path)).toBe(true);
    });

    it('allows the Windows open-folder check to change the directory timestamp', async () => {
      const { id, path } = await pullRequestWorktree();
      // On macOS, backdating can also change the creation time used to identify the folder.
      let stamp = Math.ceil(Date.now() / 1000) + 1;
      const probe = vi.spyOn(folderUse, 'isHeldOpen').mockImplementation((folder) => {
        utimesSync(folder, stamp, stamp);
        stamp++;
        return false;
      });
      try {
        await daemon.sessions.archive(id, 'archive');
        expect(probe).toHaveBeenCalledWith(path);
        expect(existsSync(path)).toBe(false);
      } finally {
        probe.mockRestore();
      }
    });

    it('explains a busy selection and refreshes activity after cleanup', async () => {
      const { id, path } = await pullRequestWorktree();
      const draft = join(path, 'draft');
      writeFileSync(draft, 'local');
      await daemon.sessions.archive(id, 'archive');
      unlinkSync(draft);
      const selection = await client.request('worktrees.checkArchived', { sessionId: id });
      expect(selection.eligible).toBe(true);
      const notify = vi.spyOn(daemon.notifier, 'changed');
      await daemon.sessions.withFolderInUse(path, async () => {
        const kept = await client.request('worktrees.removeArchived', { selection });
        expect(kept).toMatchObject({
          removed: false,
          reason: 'A session or program uses this folder.',
        });
      });
      expect(notify).toHaveBeenCalledWith('overview', id);
      notify.mockClear();
      expect((await client.request('worktrees.removeArchived', { selection })).removed).toBe(true);
      expect(notify).toHaveBeenCalledWith('overview', id);
    });

    it.each([
      'later commit',
      'different repository',
      'ignored settings',
      'untracked file',
      'changed marker',
      'nested checkout',
      'locked',
      'closed PR',
      'open PR',
      'hidden changes',
    ])('keeps an archived worktree with %s', async (risk) => {
      const { id, path, branch } = await pullRequestWorktree(
        risk === 'closed PR' ? 'CLOSED' : risk === 'open PR' ? 'OPEN' : 'MERGED',
      );
      if (risk === 'later commit') gitIn(path, 'commit', '--allow-empty', '-qm', 'local');
      if (risk === 'different repository')
        gitIn(repo, 'remote', 'set-url', 'origin', 'https://github.com/acme/other.git');
      if (risk === 'ignored settings') writeFileSync(join(path, '.env'), 'local');
      if (risk === 'untracked file') writeFileSync(join(path, 'draft'), 'local');
      if (risk === 'changed marker') {
        const marker = join(gitIn(path, 'rev-parse', '--absolute-git-dir'), MARKER_FILE);
        writeFileSync(markerOwnerPath(marker), 'another');
      }
      if (risk === 'nested checkout') gitIn(path, 'init', '-q', 'node_modules/nested');
      if (risk === 'locked') gitIn(repo, 'worktree', 'lock', path);
      if (risk === 'hidden changes') {
        gitIn(path, 'update-index', '--assume-unchanged', 'restore.go');
        writeFileSync(join(path, 'restore.go'), 'local');
      }
      await daemon.sessions.archive(id, 'archive');
      expect(existsSync(join(path, '.git'))).toBe(true);
      expect(branchExists(branch)).toBe(true);
      expect((await client.request('worktrees.checkArchived', { sessionId: id })).eligible).toBe(
        false,
      );
    });

    it('keeps a same-size edit with the original modification time even when Git trusts it', async () => {
      const { id, path } = await pullRequestWorktree();
      const file = join(path, 'restore.go');
      const stamp = new Date('2020-01-01T00:00:00Z');
      utimesSync(file, stamp, stamp);
      gitIn(path, 'update-index', '--refresh');
      gitIn(path, 'config', 'core.trustctime', 'false');
      gitIn(path, 'config', 'core.checkStat', 'minimal');
      const edited = readFileSync(file, 'utf8').replace('package app', 'package lib');
      writeFileSync(file, edited);
      utimesSync(file, stamp, stamp);

      await daemon.sessions.archive(id, 'archive');

      expect(readFileSync(file, 'utf8')).toBe(edited);
      expect((await client.request('worktrees.checkArchived', { sessionId: id })).eligible).toBe(
        false,
      );
    });

    it('checks a selected checkout again after a file changes and allows a later retry', async () => {
      const { id, path, branch, url } = await pullRequestWorktree();
      const draft = join(path, 'draft');
      writeFileSync(draft, 'local');
      expect(await client.request('worktrees.archived', {})).toEqual([]);
      await daemon.sessions.archive(id, 'archive');
      expect(await client.request('worktrees.archived', {})).toEqual([{ sessionId: id, path }]);
      unlinkSync(draft);
      const row = await client.request('worktrees.checkArchived', { sessionId: id });
      expect(row).toMatchObject({ eligible: true, branch, pullRequest: url });
      writeFileSync(draft, 'new');
      expect((await client.request('worktrees.removeArchived', { selection: row })).removed).toBe(
        false,
      );
      expect(readFileSync(draft, 'utf8')).toBe('new');
      unlinkSync(draft);
      expect((await client.request('worktrees.removeArchived', { selection: row })).removed).toBe(
        true,
      );
      expect(existsSync(path)).toBe(false);
      expect(branchExists(branch)).toBe(true);
    });

    it('keeps a busy unused checkout until a bulk removal and preserves its original branch', async () => {
      let held = true;
      const path = join(repo, '..', 'unused');
      await restartDaemon(undefined, { processFolders: async () => (held ? [path] : []) });
      const created = { ...sessionWorktree('unused'), mainCheckout: repo };
      const { id } = await daemon.sessions.create({ cwd: path });
      daemon.store.updateSession(id, { createdWorktree: created });
      await daemon.sessions.archive(id, 'archive');
      expect((await client.request('worktrees.checkArchived', { sessionId: id })).eligible).toBe(
        false,
      );
      held = false;
      const row = await client.request('worktrees.checkArchived', { sessionId: id });
      expect(row.eligible).toBe(true);
      expect((await client.request('worktrees.removeArchived', { selection: row })).removed).toBe(
        true,
      );
      expect(existsSync(path)).toBe(false);
      expect(branchExists(created.branch)).toBe(true);
    });

    it('refreshes an open PR for a scan and refuses removal when the host can no longer confirm it', async () => {
      const host = new FakeCodeHost();
      await restartDaemon(undefined, { hosts: new HostRegistry([host]) });
      const { id, head, path, branch } = await pullRequestWorktree('OPEN');
      await daemon.sessions.archive(id, 'archive');
      const config = await client.request('config.get', {});
      await setConfig({ hosts: { github: { ...config.hosts.github, enabled: true } } });
      const read = vi
        .spyOn(host, 'pullRequestStates')
        .mockResolvedValue(
          new Map([
            ['github:acme/widgets#5', { state: 'merged', headRefOid: head, headRefName: branch }],
          ]),
        );
      const row = await client.request('worktrees.checkArchived', { sessionId: id });
      expect(row.eligible).toBe(true);
      read.mockResolvedValueOnce(
        new Map([
          [
            'github:acme/widgets#5',
            { state: 'merged', headRefOid: head, headRefName: 'feat/other' },
          ],
        ]),
      );
      expect(await client.request('worktrees.removeArchived', { selection: row })).toMatchObject({
        removed: false,
        reason: 'The host could not confirm a merge.',
      });
      expect(existsSync(path)).toBe(true);
      read.mockRejectedValue(new Error('offline'));
      expect(await client.request('worktrees.removeArchived', { selection: row })).toMatchObject({
        removed: false,
        reason: 'The host could not confirm a merge.',
      });
      expect(existsSync(path)).toBe(true);
    });

    it('honors the host rate limit when scanning old open pull requests', async () => {
      const host = new FakeCodeHost();
      await restartDaemon(undefined, { hosts: new HostRegistry([host]) });
      const { id } = await pullRequestWorktree('OPEN');
      await daemon.sessions.archive(id, 'archive');
      const config = await client.request('config.get', {});
      await setConfig({ hosts: { github: { ...config.hosts.github, enabled: true } } });
      const read = vi
        .spyOn(host, 'pullRequestStates')
        .mockRejectedValue(new RateLimitError('limited', Date.now() + 60000));
      for (let i = 0; i < 2; i++) {
        const row = await client.request('worktrees.checkArchived', { sessionId: id });
        expect(row.eligible).toBe(false);
      }
      expect(read).toHaveBeenCalledTimes(1);
    });

    it('keeps new ignored settings written while checking for nested worktrees', async () => {
      const { id, path } = await pullRequestWorktree();
      const original = removal.captureWorktreeDirectories;
      const capture = vi
        .spyOn(removal, 'captureWorktreeDirectories')
        .mockImplementation(async (root, ...args) => {
          if (root === path) writeFileSync(join(path, '.env'), 'private');
          return original(root, ...args);
        });
      try {
        await daemon.sessions.archive(id, 'archive');
        expect(readFileSync(join(path, '.env'), 'utf8')).toBe('private');
      } finally {
        capture.mockRestore();
      }
    });

    it('refuses a stale selection even when the new checkout also qualifies', async () => {
      const { id, path } = await pullRequestWorktree();
      const draft = join(path, 'draft');
      writeFileSync(draft, 'local');
      await daemon.sessions.archive(id, 'archive');
      unlinkSync(draft);
      const selection = await client.request('worktrees.checkArchived', { sessionId: id });
      expect(selection.eligible).toBe(true);
      for (const field of ['identity', 'head', 'path', 'branch', 'pullRequest']) {
        const result = await client.request('worktrees.removeArchived', {
          selection: { ...selection, [field]: 'changed' },
        });
        expect(result.removed).toBe(false);
        expect(existsSync(path)).toBe(true);
      }
    });

    it('keeps a merged worktree while a live session declares a folder inside it', async () => {
      const { id, path } = await pullRequestWorktree();
      const owner = await daemon.sessions.create({ cwd: repo });
      daemon.store.updateSession(owner.id, { workspaces: [path] });
      await daemon.sessions.archive(id, 'archive');
      expect(existsSync(path)).toBe(true);
      expect((await client.request('worktrees.checkArchived', { sessionId: id })).eligible).toBe(
        false,
      );
    });

    it('keeps a merged worktree while a process works in a subfolder', async () => {
      const { id, path } = await pullRequestWorktree();
      const child = spawn(
        process.execPath,
        ['-e', 'process.stdin.resume(); console.log("ready")'],
        {
          cwd: join(path, 'dist'),
        },
      );
      const check = () => client.request('worktrees.checkArchived', { sessionId: id });
      try {
        await once(child.stdout, 'data');
        await daemon.sessions.archive(id, 'archive');
        expect(existsSync(join(path, 'restore.go'))).toBe(true);
        expect(await check()).toMatchObject({
          eligible: false,
          reason: 'A session or program uses this folder.',
        });
      } finally {
        const closed = once(child, 'close');
        child.kill();
        await closed;
      }
      expect((await check()).eligible).toBe(true);
    });

    it('keeps the checkout until Archive can identify a live terminal after a failed PID read', async () => {
      const created = sessionWorktree('retry0aa');
      const session = await daemon.sessions.create({ cwd: created.path });
      daemon.store.updateSession(session.id, { createdWorktree: created });
      const terminal = daemon.sessions.agentTerminal(session.id)!;
      const pid = vi.spyOn(daemon.host, 'pid').mockReturnValue(null);
      try {
        await expect(daemon.sessions.archive(session.id, 'archive')).rejects.toThrow(/Antigravity/);
        expect(daemon.host.isAlive(terminal.id)).toBe(true);
        expect(existsSync(join(created.path, '.git'))).toBe(true);
      } finally {
        pid.mockRestore();
      }
      await daemon.sessions.archive(session.id, 'archive');
      expect(existsSync(created.path)).toBe(false);
    });

    it('removes the unused worktree of the session and of its descendant, and logs it', async () => {
      const parentWorktree = sessionWorktree('parent0a');
      const childWorktree = sessionWorktree('child0b0');
      const parent = await client.request('sessions.create', { cwd: parentWorktree.path });
      const child = await daemon.sessions.create({
        cwd: childWorktree.path,
        prompt: 'A',
        parentId: parent.id,
      });
      daemon.store.updateSession(parent.id, { createdWorktree: parentWorktree });
      daemon.store.updateSession(child.id, { createdWorktree: childWorktree });
      await client.request('sessions.archive', {
        sessionId: parent.id,
        running: 'archive',
      });
      for (const [session, created] of [
        [parent, parentWorktree],
        [child, childWorktree],
      ] as const) {
        expect(existsSync(created.path)).toBe(false);
        expect(branchExists(created.branch)).toBe(false);
        expect(activity(session.id)).toContain(
          `Removed the unused worktree ${created.path} and its branch ${created.branch}`,
        );
      }
      expect(await client.request('worktrees.list', { sessionId: parent.id })).toEqual([]);
      expect(daemon.store.getSession(parent.id)!.createdWorktree).toBeNull();
    });

    it.each(['archive', 'archiveEnded'] as const)(
      '%s finishes other worktrees when one stop fails',
      async (method) => {
        const created = sessionWorktree('other0a0');
        const parent = await client.request('sessions.create', { cwd: repo });
        const child = await daemon.sessions.create({
          cwd: created.path,
          prompt: 'A',
          parentId: parent.id,
        });
        daemon.store.updateSession(child.id, { createdWorktree: created });
        if (method === 'archiveEnded') {
          await daemon.sessions.stop(parent.id);
          await daemon.sessions.stop(child.id);
        }
        const terminal = daemon.sessions.agentTerminal(parent.id)!;
        const wait = daemon.host.waitForExit.bind(daemon.host);
        vi.spyOn(daemon.host, 'waitForExit').mockImplementation(async (id, timeout) => {
          await wait(id, timeout);
          if (id === terminal.id) throw new Error('stop failed');
        });
        const archive =
          method === 'archive'
            ? daemon.sessions.archive(parent.id, 'archive')
            : daemon.sessions.archiveEnded([parent.id, child.id]);
        await expect(archive).rejects.toThrow('stop failed');
        expect(daemon.sessions.get(parent.id).state).not.toBe('archived');
        expect(daemon.sessions.get(child.id).state).toBe('archived');
        expect(existsSync(created.path)).toBe(false);
      },
    );

    it('finishes archive cleanup before a daemon restart', async () => {
      const scanning = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      await restartDaemon(undefined, {
        processFolders: async () => {
          scanning.resolve();
          await release.promise;
          return [];
        },
      });
      const created = sessionWorktree('restart1');
      const session = await client.request('sessions.create', { cwd: created.path });
      daemon.store.updateSession(session.id, { createdWorktree: created });
      const archive = daemon.sessions.archive(session.id, 'archive');
      await scanning.promise;
      const settling = gate();
      const settle = daemon.sessions.settleStarts.bind(daemon.sessions);
      vi.spyOn(daemon.sessions, 'settleStarts').mockImplementation((limit) => {
        settling.release();
        return settle(limit);
      });
      const restarting = restartDaemon();
      try {
        await expectBlocked(restarting, settling.held);
      } finally {
        release.resolve();
      }
      await Promise.all([archive, restarting]);
      expect(existsSync(created.path)).toBe(false);
      expect(daemon.sessions.get(session.id).createdWorktree).toBeNull();
    });

    it('removes the unused worktree of an ended session that the sidebar clears', async () => {
      const created = sessionWorktree('ended0e0');
      const session = await client.request('sessions.create', { cwd: created.path });
      daemon.store.updateSession(session.id, { createdWorktree: created });
      await daemon.sessions.stop(session.id);
      expect(await client.request('sessions.archiveEnded', { sessionIds: [session.id] })).toBe(1);
      expect(existsSync(created.path)).toBe(false);
      expect(branchExists(created.branch)).toBe(false);
      expect(daemon.store.getSession(session.id)!.createdWorktree).toBeNull();
    });

    it('keeps the worktree of a cleared ended session while a session that it started works there', async () => {
      const created = sessionWorktree('ended0f0');
      const session = await client.request('sessions.create', { cwd: created.path });
      daemon.store.updateSession(session.id, { createdWorktree: created });
      await daemon.sessions.create({ cwd: created.path, prompt: 'A', parentId: session.id });
      await daemon.sessions.stop(session.id);
      expect(await client.request('sessions.archiveEnded', { sessionIds: [session.id] })).toBe(1);
      expect(existsSync(created.path)).toBe(true);
      expect(branchExists(created.branch)).toBe(true);
    });

    it('starts the cleanup after every session of the archive stopped', async () => {
      const processFolders = vi.fn(async () => []);
      await restartDaemon(undefined, { processFolders });
      const created = sessionWorktree('slow0h0h');
      const parent = await client.request('sessions.create', { cwd: created.path });
      const child = await daemon.sessions.create({ cwd: '.', prompt: 'A', parentId: parent.id });
      daemon.store.updateSession(parent.id, { createdWorktree: created });
      const childTerminals = new Set(daemon.sessions.terminals(child.id).map(({ id }) => id));
      const waitForExit = daemon.host.waitForExit.bind(daemon.host);
      const childExiting = gate();
      const childStopped = gate();
      vi.spyOn(daemon.host, 'waitForExit').mockImplementation(async (id, timeoutMs) => {
        await waitForExit(id, timeoutMs);
        if (!childTerminals.has(id)) return;
        childExiting.release();
        await childStopped.held;
      });
      const archive = client.request('sessions.archive', {
        sessionId: parent.id,
        running: 'archive',
      });
      try {
        await expectBlocked(archive, childExiting.held);
        await waitFor(() => daemon.sessions.get(parent.id).state === 'archived');
        expect(processFolders).not.toHaveBeenCalled();
        expect(existsSync(created.path)).toBe(true);
      } finally {
        childStopped.release();
      }
      await archive;
      expect(processFolders).toHaveBeenCalled();
      expect(existsSync(created.path)).toBe(false);
    });

    it('keeps the worktree of an archived session that a process of another session works in', async () => {
      const created = sessionWorktree('shell0i0');
      const archived = await client.request('sessions.create', { cwd: created.path });
      daemon.store.updateSession(archived.id, { createdWorktree: created });
      const other = await client.request('sessions.create', { cwd: repo });
      const shell = await client.request('terminals.openShell', { sessionId: other.id });
      await client.request('terminals.write', {
        terminalId: shell.id,
        data: `cd '${slashed(created.path)}' && echo > '${slashed(join(home, 'moved'))}'\r`,
      });
      await waitFor(() => existsSync(join(home, 'moved')));
      await client.request('sessions.archive', {
        sessionId: archived.id,
        running: 'archive',
      });
      expect(existsSync(created.path)).toBe(true);
      expect(activity(archived.id)).toContain(
        `Kept the worktree ${created.path} and its branch ${created.branch}, because a process works in it`,
      );
    });

    it('keeps a worktree that an editor held when the process scan started', async () => {
      const scan = gate();
      let scanning = false;
      await restartDaemon(() => {}, {
        processFolders: async () => {
          scanning = true;
          await scan.held;
          return [];
        },
      });
      await setConfig({ editor: `sh -c "touch '{dir}/edited'"` });
      const created = sessionWorktree('scan0q0q');
      const session = await client.request('sessions.create', { cwd: repo });
      daemon.store.updateSession(session.id, { createdWorktree: created });
      const other = await client.request('sessions.create', { cwd: repo });
      const lookup = gate();
      let lookingUp = false;
      // The real lookup would make the worktree a folder of the other session.
      vi.spyOn(daemon.changes, 'resolveFile').mockImplementation(async (_session, root, path) => {
        lookingUp = true;
        await lookup.held;
        return join(root, path);
      });
      const opened = client.request('files.openInEditor', {
        sessionId: other.id,
        root: created.path,
        path: 'restore.go',
        line: 1,
      });
      await waitFor(() => lookingUp);
      const archived = daemon.sessions.archive(session.id, 'archive');
      await waitFor(() => scanning);
      lookup.release();
      await opened;
      scan.release();
      await archived;
      expect(existsSync(created.path)).toBe(true);
      expect(activity(session.id)).toContain(
        `Kept the worktree ${created.path} and its branch ${created.branch}, because sessionhub was opening it`,
      );
    });

    it('keeps a marked worktree of the session in its views after the cleanup', async () => {
      await restartDaemon(() => {}, { processFolders: async () => [] });
      const created = sessionWorktree('first0r0');
      const session = await client.request('sessions.create', { cwd: created.path });
      daemon.store.updateSession(session.id, { createdWorktree: created });
      const sibling = join(repo, '..', 'sibling0r');
      gitIn(repo, 'worktree', 'add', '-q', '-b', 'feat/sibling', sibling, 'main');
      writeFileSync(join(repo, '.git', 'worktrees', 'sibling0r', MARKER_FILE), `${session.id}\n`);
      writeFileSync(join(sibling, 'work.txt'), 'work\n');
      await client.request('sessions.archive', {
        sessionId: session.id,
        running: 'archive',
      });
      expect(existsSync(created.path)).toBe(false);
      const listed = await client.request('worktrees.list', { sessionId: session.id });
      expect(listed.map((worktree) => worktree.path)).toEqual([realpathSync(sibling)]);
    });

    it('keeps a tracked file edited in place during the final process scan', async () => {
      const created = sessionWorktree('edited0a');
      const file = join(created.path, 'restore.go');
      let scans = 0;
      await restartDaemon(undefined, {
        processFolders: async () => {
          if (++scans === 3) writeFileSync(file, 'local edit\n');
          return [];
        },
      });
      const session = await daemon.sessions.create({ cwd: created.path });
      daemon.store.updateSession(session.id, { createdWorktree: created });
      await daemon.sessions.archive(session.id, 'archive');
      expect(readFileSync(file, 'utf8')).toBe('local edit\n');
      expect(branchExists(created.branch)).toBe(true);
    });

    it.each(['switches', 'advances'])(
      'keeps an unused worktree if its branch %s during the final process scan',
      async (change) => {
        const created = sessionWorktree('switch0a');
        let scans = 0;
        await restartDaemon(undefined, {
          processFolders: async () => {
            if (++scans === 3) {
              if (change === 'switches') gitIn(created.path, 'switch', '-q', '-c', 'other');
              else gitIn(created.path, 'commit', '-q', '--allow-empty', '-m', 'local work');
            }
            return [];
          },
        });
        const session = await daemon.sessions.create({ cwd: created.path });
        daemon.store.updateSession(session.id, { createdWorktree: created });
        await daemon.sessions.archive(session.id, 'archive');
        expect(existsSync(created.path)).toBe(true);
        if (change === 'switches')
          expect(gitIn(created.path, 'branch', '--show-current')).toBe('other');
        else expect(gitIn(created.path, 'log', '-1', '--format=%s')).toBe('local work');
        expect(branchExists(created.branch)).toBe(true);
      },
    );

    it('keeps the worktree when sessionhub cannot list the folders of processes', async () => {
      await restartDaemon(() => {}, {
        processFolders: () => Promise.reject(new Error('cannot read /proc')),
      });
      const created = sessionWorktree('noscan0s');
      const session = await client.request('sessions.create', { cwd: created.path });
      daemon.store.updateSession(session.id, { createdWorktree: created });
      await client.request('sessions.archive', {
        sessionId: session.id,
        running: 'archive',
      });
      expect(existsSync(created.path)).toBe(true);
      expect(branchExists(created.branch)).toBe(true);
      expect(activity(session.id)).toContain(
        `Kept the worktree ${created.path} and its branch ${created.branch}, because sessionhub could not list the folders that processes work in`,
      );
    });

    const expectBlocked = async (request: Promise<unknown>, waiting: Promise<void>) => {
      const settled = vi.fn();
      void request.then(settled, settled);
      await Promise.race([waiting, request]);
      await setImmediate();
      expect(settled).not.toHaveBeenCalled();
    };

    /** Restarts the daemon with a cleanup that waits for `release` before it reads processes. */
    const holdCleanup = async () => {
      const scan = gate();
      const cleanup = gate();
      const waiting = gate();
      await restartDaemon(() => {}, {
        processFolders: async () => {
          scan.release();
          await cleanup.held;
          return [];
        },
      });
      const sessions = daemon.sessions as unknown as {
        cleanupHolding(folder: string): Promise<void> | null;
      };
      const holding = sessions.cleanupHolding.bind(sessions);
      vi.spyOn(sessions, 'cleanupHolding').mockImplementation((folder) => {
        const done = holding(folder);
        if (done) waiting.release();
        return done;
      });
      return {
        release: cleanup.release,
        started: scan.held,
        waiting: waiting.held,
        async releaseWhenBlocked(request: Promise<unknown>) {
          try {
            await expectBlocked(request, waiting.held);
          } finally {
            cleanup.release();
          }
        },
      };
    };

    it('starts a new session in the worktree only after its cleanup ended', async () => {
      const cleanup = await holdCleanup();
      const created = sessionWorktree('late0j0j');
      const session = await client.request('sessions.create', { cwd: created.path });
      daemon.store.updateSession(session.id, { createdWorktree: created });
      const archived = daemon.sessions.archive(session.id, 'archive');
      await cleanup.started;
      const late = daemon.sessions.create({ cwd: created.path });
      await cleanup.releaseWhenBlocked(late);
      await archived;
      await expect(late).rejects.toThrow(`${created.path} is not a folder`);
      expect(existsSync(created.path)).toBe(false);
    });

    it('keeps the worktree of an archived session that another live session uses', async () => {
      const created = sessionWorktree('shared0c');
      const archived = await client.request('sessions.create', { cwd: created.path });
      const other = await client.request('sessions.create', { cwd: created.path });
      daemon.store.updateSession(archived.id, { createdWorktree: created });
      await client.request('sessions.archive', {
        sessionId: archived.id,
        running: 'archive',
      });
      expect(existsSync(created.path)).toBe(true);
      expect(branchExists(created.branch)).toBe(true);
      expect(daemon.sessions.get(other.id).state).not.toBe('archived');
      expect(activity(archived.id)).toContain(
        `Kept the worktree ${created.path} and its branch ${created.branch}, because another session works in it`,
      );
    });

    it('keeps the worktree of an archived session that a kept session works in', async () => {
      const created = sessionWorktree('kept0d00');
      const parent = await client.request('sessions.create', { cwd: created.path });
      const child = await daemon.sessions.create({ cwd: '.', prompt: 'A', parentId: parent.id });
      daemon.store.updateSession(parent.id, { createdWorktree: created });
      await client.request('sessions.archive', {
        sessionId: parent.id,
        running: 'keep',
      });
      expect(daemon.sessions.get(parent.id).state).toBe('archived');
      expect(daemon.sessions.get(child.id).state).not.toBe('archived');
      expect(existsSync(created.path)).toBe(true);
      expect(branchExists(created.branch)).toBe(true);
    });

    it('keeps the worktree of an archived session that holds work, and logs it', async () => {
      const created = sessionWorktree('work0d0d');
      const session = await client.request('sessions.create', { cwd: created.path });
      daemon.store.updateSession(session.id, { createdWorktree: created });
      writeFileSync(join(created.path, 'draft.txt'), 'draft\n');
      await client.request('sessions.archive', {
        sessionId: session.id,
        running: 'archive',
      });
      expect(existsSync(join(created.path, 'draft.txt'))).toBe(true);
      expect(activity(session.id)).toContain(
        `Kept the worktree ${created.path} and its branch ${created.branch}, because it may hold work since main, or git refused a step`,
      );
    });

    it('refuses a shell for an archived session, also while its cleanup runs', async () => {
      const cleanup = await holdCleanup();
      const created = sessionWorktree('shell0l0');
      const session = await client.request('sessions.create', { cwd: created.path });
      daemon.store.updateSession(session.id, { createdWorktree: created });
      const archived = daemon.sessions.archive(session.id, 'archive');
      await cleanup.started;
      await expect(daemon.sessions.openShell(session.id)).rejects.toThrow(
        'the session is archived',
      );
      cleanup.release();
      await archived;
      await expect(
        client.request('terminals.openShell', { sessionId: session.id }),
      ).rejects.toMatchObject({ code: 'invalid' });
    });

    it('opens a shell in a worktree under cleanup only after the cleanup ended', async () => {
      const cleanup = await holdCleanup();
      const created = sessionWorktree('shell0m0');
      const archivedSession = await client.request('sessions.create', { cwd: created.path });
      const other = await client.request('sessions.create', { cwd: created.path });
      daemon.store.updateSession(archivedSession.id, { createdWorktree: created });
      const archived = daemon.sessions.archive(archivedSession.id, 'archive');
      await cleanup.started;
      const shell = daemon.sessions.openShell(other.id);
      await cleanup.releaseWhenBlocked(shell);
      await archived;
      expect(existsSync(created.path)).toBe(true);
      expect(await shell).toMatchObject({ kind: 'shell', cwd: created.path, alive: true });
    });

    it('refuses an external terminal for an archived session, also while its cleanup runs', async () => {
      const cleanup = await holdCleanup();
      await setConfig({ externalTerminal: `sh -c "touch '{dir}/opened'"` });
      const spawn = vi.spyOn(childProcess, 'spawnDetached');
      const created = sessionWorktree('extern0o');
      const session = await client.request('sessions.create', { cwd: created.path });
      daemon.store.updateSession(session.id, { createdWorktree: created });
      writeFileSync(join(created.path, 'draft.txt'), 'draft\n');
      const archived = daemon.sessions.archive(session.id, 'archive');
      await cleanup.started;
      await expect(daemon.sessions.openExternal(session.id)).rejects.toThrow(
        'the session is archived',
      );
      cleanup.release();
      await archived;
      await expect(
        client.request('terminals.openExternal', { sessionId: session.id }),
      ).rejects.toMatchObject({ code: 'invalid' });
      expect(spawn).not.toHaveBeenCalled();
      expect(existsSync(join(created.path, 'opened'))).toBe(false);
    });

    it('opens an external terminal in a worktree under cleanup only after the cleanup ended', async () => {
      const cleanup = await holdCleanup();
      await setConfig({ externalTerminal: `sh -c "touch '{dir}/opened'"` });
      const created = sessionWorktree('extern0p');
      const archivedSession = await client.request('sessions.create', { cwd: created.path });
      const other = await client.request('sessions.create', { cwd: created.path });
      daemon.store.updateSession(archivedSession.id, { createdWorktree: created });
      const archived = daemon.sessions.archive(archivedSession.id, 'archive');
      await cleanup.started;
      const opened = daemon.sessions.openExternal(other.id);
      await cleanup.releaseWhenBlocked(opened);
      await archived;
      await opened;
      await waitFor(() => existsSync(join(created.path, 'opened')));
    });

    it('refuses the editor for an archived session, also while its cleanup runs', async () => {
      const cleanup = await holdCleanup();
      await setConfig({ editor: `sh -c "touch '{dir}/edited'"` });
      const spawn = vi.spyOn(childProcess, 'spawnDetached');
      const created = sessionWorktree('editor0q');
      const session = await client.request('sessions.create', { cwd: created.path });
      daemon.store.updateSession(session.id, { createdWorktree: created });
      writeFileSync(join(created.path, 'draft.txt'), 'draft\n');
      const archived = daemon.sessions.archive(session.id, 'archive');
      await cleanup.started;
      await expect(daemon.sessions.openInEditor(session.id)).rejects.toThrow(
        'the session is archived',
      );
      cleanup.release();
      await archived;
      await expect(
        client.request('sessions.openInEditor', { sessionId: session.id }),
      ).rejects.toMatchObject({ code: 'invalid' });
      expect(spawn).not.toHaveBeenCalled();
      expect(existsSync(join(created.path, 'edited'))).toBe(false);
    });

    it('opens the editor in a worktree under cleanup only after the cleanup ended', async () => {
      const cleanup = await holdCleanup();
      await setConfig({ editor: `sh -c "touch '{dir}/edited'"` });
      const created = sessionWorktree('editor0r');
      const archivedSession = await client.request('sessions.create', { cwd: created.path });
      const other = await client.request('sessions.create', { cwd: created.path });
      daemon.store.updateSession(archivedSession.id, { createdWorktree: created });
      const archived = daemon.sessions.archive(archivedSession.id, 'archive');
      await cleanup.started;
      const opened = daemon.sessions.openInEditor(other.id);
      await cleanup.releaseWhenBlocked(opened);
      await archived;
      await opened;
      await waitFor(() => existsSync(join(created.path, 'edited')));
    });

    it('reopens a session in a worktree under cleanup only after the cleanup ended', async () => {
      const cleanup = await holdCleanup();
      const created = sessionWorktree('reopen0s');
      const archivedSession = await client.request('sessions.create', { cwd: created.path });
      const other = await client.request('sessions.create', { cwd: created.path });
      await daemon.sessions.stop(other.id);
      daemon.store.updateSession(archivedSession.id, { createdWorktree: created });
      const archived = daemon.sessions.archive(archivedSession.id, 'archive');
      await cleanup.started;
      const reopened = daemon.sessions.reopen(other.id);
      await cleanup.releaseWhenBlocked(reopened);
      await archived;
      expect(await reopened).toMatchObject({ id: other.id, cwd: created.path });
    });

    /**
     * Starts an archive of a new session with a session worktree, held before its removal,
     * and another live session that starts first in the worktree when `inWorktree` is true,
     * or in the main checkout.
     */
    const heldArchive = async (name: string, holdsWork: boolean, inWorktree = false) => {
      const cleanup = await holdCleanup();
      const created = sessionWorktree(name);
      const session = await client.request('sessions.create', { cwd: created.path });
      const other = await client.request('sessions.create', {
        cwd: inWorktree ? created.path : repo,
      });
      daemon.store.updateSession(session.id, { createdWorktree: created });
      if (holdsWork) writeFileSync(join(created.path, 'draft.txt'), 'draft\n');
      const archived = daemon.sessions.archive(session.id, 'archive');
      await cleanup.started;
      return { created, other, archived, ...cleanup };
    };

    it.each([true, false])(
      'waits for enclosing cleanup before registering a nested destination (kept %s)',
      async (kept) => {
        const { created, other, archived, release } = await heldArchive('outer0aa', kept);
        const path = join(created.path, 'new', 'checkout');
        await setConfig({
          worktrees: { startSessionsInWorktree: true, path, copyFiles: [], repositories: {} },
        });
        const ready = gate();
        const registered = vi.fn();
        const create = sessionWorktrees.createSessionWorktree;
        const spy = vi
          .spyOn(sessionWorktrees, 'createSessionWorktree')
          .mockImplementationOnce((options) =>
            create({
              ...options,
              recordRegistration(registration) {
                registered();
                options.recordRegistration!(registration);
              },
              reservePath(destination) {
                const reservation = options.reservePath!(destination);
                ready.release();
                return reservation;
              },
            }),
          );
        const start = daemon.sessions.create({ cwd: repo }, 'agent', { siblingOf: other.id });
        try {
          await expectBlocked(start, ready.held);
          expect(registered).not.toHaveBeenCalled();
          expect(existsSync(path)).toBe(false);
          // The fake process scan finds no processes even while Windows holds the folder open.
          await waitFor(() => !folderUse.isHeldOpen(created.path));
        } finally {
          spy.mockRestore();
          release();
        }
        await archived;
        if (kept) {
          expect((await start).cwd).toBe(path);
          expect(readFileSync(join(created.path, 'draft.txt'), 'utf8')).toBe('draft\n');
          expect(registered).toHaveBeenCalled();
        } else {
          await expect(start).rejects.toMatchObject({ code: 'worktree_failed' });
          expect(registered).not.toHaveBeenCalled();
          expect(existsSync(created.path)).toBe(false);
        }
      },
    );

    it('keeps the enclosing checkout while a nested destination awaits registration', async () => {
      const created = sessionWorktree('outer0bb');
      const owner = await daemon.sessions.create({ cwd: created.path });
      daemon.store.updateSession(owner.id, { createdWorktree: created });
      const caller = await daemon.sessions.create({ cwd: repo });
      const path = join(created.path, 'new', 'checkout');
      await setConfig({
        worktrees: { startSessionsInWorktree: true, path, copyFiles: [], repositories: {} },
      });
      const registration = gate();
      const ready = gate();
      const git = gitCommands.git;
      const spy = vi.spyOn(gitCommands, 'git').mockImplementation(async (dir, args, ...rest) => {
        if (args[0] === 'update-ref' && args.includes('--create-reflog')) {
          ready.release();
          await registration.held;
        }
        return git(dir, args, ...rest);
      });
      const start = daemon.sessions.create({ cwd: repo }, 'agent', { siblingOf: caller.id });
      try {
        await expectBlocked(start, ready.held);
        await daemon.sessions.archive(owner.id, 'archive');
        expect(existsSync(join(created.path, '.git'))).toBe(true);
        expect(branchExists(created.branch)).toBe(true);
      } finally {
        spy.mockRestore();
        registration.release();
        await start;
      }
      expect((await start).cwd).toBe(path);
    });

    it('refuses a sibling launch when another session claims the workspace during cleanup', async () => {
      const cleanup = await holdCleanup();
      const created = sessionWorktree('claim0aa');
      const owner = await daemon.sessions.create({ cwd: created.path });
      daemon.store.updateSession(owner.id, { createdWorktree: created });
      await daemon.sessions.stop(owner.id);
      const caller = await daemon.sessions.create({ cwd: repo });
      const archived = daemon.sessions.archive(owner.id, 'archive');
      await cleanup.started;
      const start = daemon.sessions.create(
        { cwd: created.path, warnIfWorktreeInUse: true },
        'agent',
        { siblingOf: caller.id },
      );
      try {
        await expectBlocked(start, cleanup.waiting);
        daemon.store.updateSession(caller.id, { workspaces: [created.path] });
      } finally {
        cleanup.release();
      }
      await archived;
      await expect(start).rejects.toMatchObject({ code: 'worktree_in_use' });
      const marker = join(repo, '.git/worktrees/claim0aa', MARKER_FILE);
      expect(readFileSync(marker, 'utf8').trim()).toBe(owner.id);
    });

    it('fails a workspace declaration that waited for a cleanup that removed the folder', async () => {
      const { created, other, archived, releaseWhenBlocked } = await heldArchive('declare0', false);
      const declared = client.request('mcp.call', {
        caller: { sessionEnv: other.id, parentPid: 0 },
        tool: 'declare_workspace',
        args: { path: created.path },
      });
      await releaseWhenBlocked(declared);
      await archived;
      await expect(declared).rejects.toMatchObject({
        code: 'invalid',
        message: `${created.path} is not a folder`,
      });
      expect(existsSync(created.path)).toBe(false);
    });

    it('records a workspace declaration that waited for a cleanup that kept the folder', async () => {
      const { created, other, archived, releaseWhenBlocked } = await heldArchive('declare1', true);
      const declared = client.request('mcp.call', {
        caller: { sessionEnv: other.id, parentPid: 0 },
        tool: 'declare_workspace',
        args: { path: created.path },
      });
      await releaseWhenBlocked(declared);
      await archived;
      expect(await declared).toEqual({ text: `Recorded ${created.path}.` });
      expect(daemon.sessions.get(other.id).workspaces).toContain(created.path);
    });

    it('fails a file editor that waited for a cleanup that removed its folder', async () => {
      await setConfig({ editor: `sh -c "touch '{dir}/edited'"` });
      const { created, other, archived, releaseWhenBlocked } = await heldArchive('files0t0', false);
      const opened = client.request('files.openInEditor', {
        sessionId: other.id,
        root: created.path,
        path: 'restore.go',
        line: 1,
      });
      await releaseWhenBlocked(opened);
      await archived;
      await expect(opened).rejects.toMatchObject({
        code: 'invalid',
        message: `${created.path} is not a folder`,
      });
    });

    it('opens a worktree in the editor only after a cleanup that kept it', async () => {
      await setConfig({ editor: `sh -c "touch '{dir}/edited'"` });
      const { created, other, archived, releaseWhenBlocked } = await heldArchive(
        'trees0u0',
        false,
        true,
      );
      const opened = client.request('worktrees.openInEditor', {
        sessionId: other.id,
        path: created.path,
      });
      await releaseWhenBlocked(opened);
      await archived;
      await opened;
      await waitFor(() => existsSync(join(created.path, 'edited')));
    });

    it('fails a worktree editor that waited for a cleanup that removed the worktree', async () => {
      await setConfig({ editor: `sh -c "touch '{dir}/edited'"` });
      const { created, other, archived, releaseWhenBlocked } = await heldArchive('trees1v0', false);
      // The marker says that the other session made the worktree, so its Worktrees tab
      // lists it, but the other session does not work in it.
      writeFileSync(join(repo, '.git', 'worktrees', 'trees1v0', MARKER_FILE), `${other.id}\n`);
      const opened = client.request('worktrees.openInEditor', {
        sessionId: other.id,
        path: created.path,
      });
      await releaseWhenBlocked(opened);
      await archived;
      await expect(opened).rejects.toMatchObject({
        code: 'invalid',
        message: `${created.path} is not a folder`,
      });
    });

    it('keeps a worktree that a file editor reserved while it looked up the file', async () => {
      await setConfig({ editor: `sh -c "touch '{dir}/edited'"` });
      const created = sessionWorktree('lookup0w');
      const session = await client.request('sessions.create', { cwd: repo });
      daemon.store.updateSession(session.id, { createdWorktree: created });
      const lookup = gate();
      const resolveFile = daemon.changes.resolveFile.bind(daemon.changes);
      let lookingUp = false;
      vi.spyOn(daemon.changes, 'resolveFile').mockImplementation(async (...args) => {
        lookingUp = true;
        await lookup.held;
        return resolveFile(...args);
      });
      const other = await client.request('sessions.create', { cwd: repo });
      writeFileSync(join(repo, '.git', 'worktrees', 'lookup0w', MARKER_FILE), `${other.id}\n`);
      const opened = client.request('files.openInEditor', {
        sessionId: other.id,
        root: created.path,
        path: 'restore.go',
        line: 1,
      });
      await waitFor(() => lookingUp);
      await daemon.sessions.archive(session.id, 'archive');
      expect(existsSync(created.path)).toBe(true);
      expect(activity(session.id)).toContain(
        `Kept the worktree ${created.path} and its branch ${created.branch}, because sessionhub was opening it`,
      );
      lookup.release();
      await opened;
      await waitFor(() => existsSync(join(created.path, 'edited')));
    });

    it('keeps a worktree that the worktree editor reserved while it looked up the worktree', async () => {
      await setConfig({ editor: `sh -c "touch '{dir}/edited'"` });
      const created = sessionWorktree('lookup1x');
      const session = await client.request('sessions.create', { cwd: repo });
      daemon.store.updateSession(session.id, { createdWorktree: created });
      const other = await client.request('sessions.create', { cwd: repo });
      writeFileSync(join(repo, '.git', 'worktrees', 'lookup1x', MARKER_FILE), `${other.id}\n`);
      const lookup = gate();
      const openInEditor = daemon.worktrees.openInEditor.bind(daemon.worktrees);
      let lookingUp = false;
      vi.spyOn(daemon.worktrees, 'openInEditor').mockImplementation(async (...args) => {
        lookingUp = true;
        await lookup.held;
        return openInEditor(...args);
      });
      const opened = client.request('worktrees.openInEditor', {
        sessionId: other.id,
        path: created.path,
      });
      await waitFor(() => lookingUp);
      await daemon.sessions.archive(session.id, 'archive');
      expect(existsSync(created.path)).toBe(true);
      lookup.release();
      await opened;
      await waitFor(() => existsSync(join(created.path, 'edited')));
    });

    it('keeps a worktree that a declaration recorded as an archive began its cleanup', async () => {
      const created = sessionWorktree('decl2y0y');
      const session = await client.request('sessions.create', { cwd: repo });
      daemon.store.updateSession(session.id, { createdWorktree: created });
      const other = await client.request('sessions.create', { cwd: repo });
      const exited = gate();
      const stopped = gate();
      const waitForExit = daemon.host.waitForExit.bind(daemon.host);
      vi.spyOn(daemon.host, 'waitForExit').mockImplementation(async (id, timeoutMs) => {
        await waitForExit(id, timeoutMs);
        exited.release();
        await stopped.held;
      });
      const archived = daemon.sessions.archive(session.id, 'archive');
      try {
        await expectBlocked(archived, exited.held);
      } finally {
        stopped.release();
      }
      const declared = daemon.mcp.call(
        { sessionEnv: other.id, parentPid: 0 },
        'declare_workspace',
        {
          path: created.path,
        },
      );
      await archived;
      expect(await declared).toBe(`Recorded ${created.path}.`);
      expect(existsSync(created.path)).toBe(true);
    });

    it('tells the Overview and Changes views after the cleanup line is in the activity', async () => {
      const created = sessionWorktree('notify0n');
      const parent = await client.request('sessions.create', { cwd: repo });
      const child = await daemon.sessions.create({
        cwd: created.path,
        prompt: 'A',
        parentId: parent.id,
      });
      daemon.store.updateSession(child.id, { createdWorktree: created });
      const line = `Removed the unused worktree ${created.path} and its branch ${created.branch}`;
      const seen: string[] = [];
      const changed = daemon.notifier.changed.bind(daemon.notifier);
      vi.spyOn(daemon.notifier, 'changed').mockImplementation((topic, id) => {
        if (activity(child.id).includes(line)) seen.push(`${topic} ${id}`);
        changed(topic, id);
      });
      await client.request('sessions.archive', {
        sessionId: parent.id,
        running: 'archive',
      });
      expect(seen).toEqual(
        expect.arrayContaining([
          `overview ${child.id}`,
          `overview ${parent.id}`,
          `changes ${child.id}`,
          `changes ${parent.id}`,
        ]),
      );
    });

    it('logs that the branch stayed when git removed the folder but not the branch', async () => {
      const created = sessionWorktree('locked0f');
      // The session runs in the main checkout, so that no process of its agent can be in the
      // worktree when the cleanup reads the process folders.
      const session = await client.request('sessions.create', { cwd: repo });
      daemon.store.updateSession(session.id, { createdWorktree: created });
      writeFileSync(join(repo, '.git', 'refs', 'heads', `${created.branch}.lock`), '');
      await client.request('sessions.archive', {
        sessionId: session.id,
        running: 'archive',
      });
      expect(activity(session.id)).toContain(
        `Removed the unused worktree ${created.path}, but git did not delete its branch ${created.branch}`,
      );
      expect(existsSync(created.path)).toBe(false);
      expect(branchExists(created.branch)).toBe(true);
      expect(daemon.store.getSession(session.id)!.createdWorktree).toBeNull();
    });

    it('logs nothing about the worktree on a second archive', async () => {
      const created = sessionWorktree('twice0k0');
      const session = await client.request('sessions.create', { cwd: repo });
      daemon.store.updateSession(session.id, { createdWorktree: created });
      writeFileSync(join(repo, '.git', 'refs', 'heads', `${created.branch}.lock`), '');
      await client.request('sessions.archive', {
        sessionId: session.id,
        running: 'archive',
      });
      const before = activity(session.id);
      expect(before).toContain(
        `Removed the unused worktree ${created.path}, but git did not delete its branch ${created.branch}`,
      );
      await client.request('sessions.archive', {
        sessionId: session.id,
        running: 'archive',
      });
      expect(activity(session.id)).toEqual(before);
    });

    it('ending a session removes nothing', async () => {
      const created = sessionWorktree('ended0e0');
      const session = await client.request('sessions.create', { cwd: created.path });
      daemon.store.updateSession(session.id, { createdWorktree: created });
      await client.request('sessions.stop', { sessionId: session.id });
      expect(daemon.sessions.get(session.id).state).toBe('ended');
      expect(existsSync(created.path)).toBe(true);
      expect(branchExists(created.branch)).toBe(true);
    });
  });
});
