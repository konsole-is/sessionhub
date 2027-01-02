import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { readProcesses } from '../src/pty/background-commands.ts';
import * as sessionPrograms from '../src/pty/session-programs.ts';
import { ciDelivery } from '../src/review/ci-sender.ts';
import { waitTimeout } from '../../../test/timeouts.ts';
import { fakeAgentCommand, isAlive, oneLine, reviewRecord, sessionRecord } from './helpers.ts';
import { waitFor, waitForAgentArgs } from './review-daemon.ts';
import {
  agentChain,
  client,
  daemon,
  daemonEnv,
  home,
  hookEvent,
  paths,
  repo,
  restartDaemon,
  setConfig,
  startDaemon,
  startSession,
  useDaemon,
} from './daemon-suite.ts';

describe('the life of a session', () => {
  useDaemon();

  it('starts a child session in a folder relative to the folder of its parent', async () => {
    mkdirSync(join(repo, 'web'));
    const parent = await client.request('sessions.create', { cwd: repo });
    const child = await daemon.sessions.create({
      cwd: 'web',
      prompt: 'Build the page.',
      parentId: parent.id,
    });
    expect(child.cwd).toBe(join(repo, 'web'));
  });

  it('tells the Changes view of the parent which folder has a file that is marked reviewed', async () => {
    const parent = await client.request('sessions.create', { cwd: repo });
    const child = await daemon.sessions.create({ cwd: '.', prompt: 'A', parentId: parent.id });
    const changed = vi.spyOn(daemon.notifier, 'changed');
    await client.request('files.setReviewed', {
      sessionId: child.id,
      root: repo,
      path: 'a.txt',
      reviewed: true,
    });
    expect(changed).toHaveBeenCalledWith('changes', child.id, repo);
    expect(changed).toHaveBeenCalledWith('changes', parent.id, repo);
  });

  it('tells the Worktrees tab of a session and its parent when a shell starts or ends', async () => {
    const parent = await client.request('sessions.create', { cwd: repo });
    const child = await daemon.sessions.create({ cwd: '.', prompt: 'A', parentId: parent.id });
    const changed = vi.spyOn(daemon.notifier, 'changed');
    const shell = await client.request('terminals.openShell', { sessionId: child.id });
    expect(changed).toHaveBeenCalledWith('worktrees', child.id);
    expect(changed).toHaveBeenCalledWith('worktrees', parent.id);
    changed.mockClear();
    await client.request('terminals.close', { terminalId: shell.id });
    expect(changed).toHaveBeenCalledWith('worktrees', child.id);
    expect(changed).toHaveBeenCalledWith('worktrees', parent.id);
  });

  it('keeps artifacts in their own session and archives every descendant', async () => {
    const parent = await client.request('sessions.create', { cwd: repo });
    const child = await daemon.sessions.create({ cwd: '.', prompt: 'A', parentId: parent.id });
    const grandchild = await daemon.sessions.create({ cwd: '.', prompt: 'B', parentId: child.id });
    daemon.store.addArtifact(child.id, {
      kind: 'file',
      title: 'Plan',
      path: join(repo, 'plan.md'),
    });
    daemon.store.addArtifact(grandchild.id, {
      kind: 'issue',
      title: 'app #3',
      url: 'https://github.com/acme/app/issues/3',
    });
    const overview = await client.request('overview.get', { sessionId: parent.id });
    expect(overview.children.map((session) => session.id)).toEqual([child.id]);
    expect(overview.artifacts).toEqual([]);
    const childView = await client.request('overview.get', { sessionId: child.id });
    expect(childView.artifacts.map((artifact) => artifact.title)).toEqual(['Plan']);
    const grandchildView = await client.request('overview.get', { sessionId: grandchild.id });
    expect(grandchildView.artifacts.map((artifact) => artifact.title)).toEqual(['app #3']);
    await daemon.sessions.archive(parent.id, 'archive');
    for (const session of [parent, child, grandchild])
      expect(daemon.sessions.get(session.id).state).toBe('archived');
  });

  describe('an archive that keeps the sessions that still run', () => {
    const activity = (sessionId: string) =>
      daemon.store.activityOf([sessionId]).map((entry) => entry.text);
    const isLive = (sessionId: string) =>
      !['ended', 'archived'].includes(daemon.sessions.get(sessionId).state);

    /** A parent with a live child, an ended child, and a live session below the ended child. */
    const family = async () => {
      const parent = await client.request('sessions.create', { cwd: repo });
      const live = await daemon.sessions.create({ cwd: '.', prompt: 'A', parentId: parent.id });
      const ended = await daemon.sessions.create({ cwd: '.', prompt: 'B', parentId: parent.id });
      const below = await daemon.sessions.create({ cwd: '.', prompt: 'C', parentId: ended.id });
      await daemon.sessions.stop(ended.id);
      return { parent, live, ended, below };
    };

    it('archives the session and the ended sessions below it, and leaves the live ones', async () => {
      const { parent, live, ended, below } = await family();
      await client.request('sessions.archive', {
        sessionId: parent.id,
        running: 'keep',
      });
      expect(daemon.sessions.get(parent.id).state).toBe('archived');
      expect(daemon.sessions.get(ended.id).state).toBe('archived');
      expect(isLive(live.id)).toBe(true);
      expect(isLive(below.id)).toBe(true);
      for (const kept of [live, below])
        expect(daemon.sessions.terminals(kept.id).filter((terminal) => terminal.alive)).not.toEqual(
          [],
        );
    });

    it('tells each kept session which parent was archived', async () => {
      const { parent, live, ended, below } = await family();
      await client.request('sessions.archive', {
        sessionId: parent.id,
        running: 'keep',
      });
      const line = (title: string) => `The parent session "${title}" was archived`;
      expect(activity(live.id)).toContain(line(daemon.sessions.get(parent.id).title));
      expect(activity(below.id)).toContain(line(daemon.sessions.get(ended.id).title));
      for (const archived of [parent, ended])
        expect(
          activity(archived.id).filter((text) => text.startsWith('The parent session')),
        ).toEqual([]);
    });

    it('tells a kept session one time when its parent is archived two times', async () => {
      const { parent, live } = await family();
      await daemon.sessions.archive(parent.id, 'keep');
      await daemon.sessions.archive(parent.id, 'keep');
      expect(
        activity(live.id).filter((text) => text.startsWith('The parent session')),
      ).toHaveLength(1);
    });

    it('lets a kept session start a session', async () => {
      const { parent, live } = await family();
      await client.request('sessions.archive', {
        sessionId: parent.id,
        running: 'keep',
      });
      const started = await daemon.sessions.create({ cwd: '.', prompt: 'D', parentId: live.id });
      expect(isLive(started.id)).toBe(true);
    });

    it('leaves an ended session below that a reopen sent first made live again', async () => {
      const { parent, ended } = await family();
      const reopen = daemon.sessions.reopen(ended.id);
      const archive = daemon.sessions.archive(parent.id, 'keep');
      await Promise.all([reopen, archive]);
      expect(daemon.sessions.get(parent.id).state).toBe('archived');
      expect(isLive(ended.id)).toBe(true);
      const agent = daemon.sessions
        .terminals(ended.id)
        .find((terminal) => terminal.kind === 'agent')!;
      await waitFor(() => daemon.host.buffer(agent.id).includes('fake agent ready'));
    });

    it('releases a child that becomes live during overlapping archives', async () => {
      const { parent, live } = await family();
      daemon.store.updateSession(live.id, { state: 'ended' });
      const track = sessionPrograms.trackSessionPrograms;
      const scan = vi
        .spyOn(sessionPrograms, 'trackSessionPrograms')
        .mockImplementation(async (...args) => {
          if (args[0] === live.id) daemon.store.updateSession(live.id, { state: 'idle' });
          return track(...args);
        });
      try {
        await Promise.all([
          daemon.sessions.archive(parent.id, 'keep'),
          daemon.sessions.archiveEnded([live.id]),
        ]);
        expect(isLive(live.id)).toBe(true);
        await expect(daemon.sessions.openShell(live.id)).resolves.toMatchObject({ kind: 'shell' });
      } finally {
        scan.mockRestore();
      }
    });

    it('refuses new descendants while a child archive outlasts a failed parent archive', async () => {
      const { parent, ended } = await family();
      const scanning = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const track = sessionPrograms.trackSessionPrograms;
      let first = true;
      const scan = vi
        .spyOn(sessionPrograms, 'trackSessionPrograms')
        .mockImplementation(async (...args) => {
          if (args[0] === ended.id) {
            if (first) {
              first = false;
              throw new Error('child scan failed');
            }
            scanning.resolve();
            await release.promise;
          }
          return track(...args);
        });
      const keeping = daemon.sessions.archive(parent.id, 'keep');
      const archiving = daemon.sessions.archive(ended.id, 'archive');
      try {
        await expect(keeping).rejects.toThrow('child scan failed');
        await scanning.promise;
        await expect(
          daemon.sessions.create({ cwd: '.', prompt: 'D', parentId: ended.id }),
        ).rejects.toThrow('the parent session is archived');
      } finally {
        release.resolve();
        scan.mockRestore();
        await archiving;
      }
      expect(daemon.sessions.get(ended.id).state).toBe('archived');
    });

    it('archives a session below that a stop sent first ended', async () => {
      const { parent, live } = await family();
      const stop = daemon.sessions.stop(live.id);
      const archive = daemon.sessions.archive(parent.id, 'keep');
      await Promise.all([stop, archive]);
      expect(daemon.sessions.get(live.id).state).toBe('archived');
    });

    it('refuses to reopen an ended session below while the archive runs', async () => {
      const { parent, ended } = await family();
      const archive = daemon.sessions.archive(parent.id, 'keep');
      await expect(
        client.request('sessions.reopen', { sessionId: ended.id }),
      ).rejects.toMatchObject({ code: 'invalid' });
      await archive;
      expect(daemon.sessions.get(ended.id).state).toBe('archived');
    });

    it('stops every session below for a client that does not send the choice', async () => {
      const { parent, live, below } = await family();
      const old = { sessionId: parent.id } as { sessionId: string; running: 'archive' };
      await client.request('sessions.archive', old);
      for (const session of [parent, live, below])
        expect(daemon.sessions.get(session.id).state).toBe('archived');
    });

    it('writes no line about the parent when the archive stops every session below', async () => {
      const { parent, live, below } = await family();
      await client.request('sessions.archive', {
        sessionId: parent.id,
        running: 'archive',
      });
      for (const session of [live, below]) {
        expect(daemon.sessions.get(session.id).state).toBe('archived');
        expect(
          activity(session.id).filter((text) => text.startsWith('The parent session')),
        ).toEqual([]);
      }
    });
  });

  it('deletes the saved CI logs of each session that it archives', async () => {
    const parent = await client.request('sessions.create', { cwd: repo });
    const plain = join(home, 'plain');
    mkdirSync(plain);
    const child = await daemon.sessions.create({ cwd: plain, prompt: 'A', parentId: parent.id });
    for (const dir of [repo, realpathSync(plain)])
      mkdirSync(join(dir, '.sessionhub', 'ci-logs', '5-abcdef1'), { recursive: true });
    await daemon.sessions.archive(parent.id, 'archive');
    expect(existsSync(join(repo, '.sessionhub'))).toBe(false);
    expect(existsSync(join(daemon.sessions.get(child.id).cwd, '.sessionhub'))).toBe(false);
  });

  it('keeps the saved CI logs that a live session in the same folder needs', async () => {
    const parent = await client.request('sessions.create', { cwd: repo });
    const child = await daemon.sessions.create({ cwd: '.', prompt: 'A', parentId: parent.id });
    expect(daemon.sessions.get(child.id).cwd).toBe(daemon.sessions.get(parent.id).cwd);
    mkdirSync(join(repo, '.sessionhub', 'ci-logs', '5-abcdef1'), { recursive: true });
    await daemon.sessions.archive(child.id, 'archive');
    expect(existsSync(join(repo, '.sessionhub', 'ci-logs', '5-abcdef1'))).toBe(true);
  });

  it('deletes the saved CI logs of an ended session that it clears', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    mkdirSync(join(repo, '.sessionhub', 'ci-logs', '5-abcdef1'), { recursive: true });
    await daemon.sessions.stop(session.id);
    await client.request('sessions.archiveEnded', { sessionIds: [session.id] });
    expect(existsSync(join(repo, '.sessionhub'))).toBe(false);
  });

  it('clears only the sessions that still ended, and keeps a live session that one of them started', async () => {
    const ended = await client.request('sessions.create', { cwd: repo });
    const child = await daemon.sessions.create({ cwd: '.', prompt: 'A', parentId: ended.id });
    const live = await client.request('sessions.create', { cwd: repo });
    await daemon.sessions.stop(ended.id);
    const cleared = await client.request('sessions.archiveEnded', {
      sessionIds: [ended.id, ended.id, live.id, 'gone'],
    });
    expect(cleared).toBe(1);
    expect(daemon.sessions.get(ended.id).state).toBe('archived');
    expect(daemon.sessions.get(child.id).state).not.toBe('archived');
    expect(daemon.sessions.get(child.id).state).not.toBe('ended');
    expect(daemon.sessions.get(live.id).state).not.toBe('archived');
  });

  it('moves done sessions to the Ended group on Clear, stops the open ones, and keeps the report', async () => {
    const report = { delivered: [], leftOut: [], summary: 'All done.', at: 1, clearedAt: null };
    const ended = await client.request('sessions.create', { cwd: repo });
    const open = await client.request('sessions.create', { cwd: repo });
    const plain = await client.request('sessions.create', { cwd: repo });
    const working = await client.request('sessions.create', { cwd: repo });
    await daemon.sessions.stop(ended.id);
    await daemon.sessions.stop(plain.id);
    daemon.store.updateSession(ended.id, { done: report });
    daemon.store.updateSession(open.id, { state: 'idle', done: report });
    daemon.store.updateSession(working.id, { state: 'working', done: report });
    const moved = await client.request('sessions.clearDone', {
      sessionIds: [ended.id, ended.id, open.id, plain.id, working.id, 'gone'],
    });
    expect(moved).toBe(2);
    expect(daemon.sessions.get(ended.id).done).toMatchObject({ summary: 'All done.' });
    expect(daemon.sessions.get(ended.id).done!.clearedAt).toEqual(expect.any(Number));
    expect(daemon.sessions.get(open.id).state).toBe('ended');
    expect(daemon.sessions.get(open.id).done!.clearedAt).toEqual(expect.any(Number));
    expect(daemon.sessions.get(working.id).state).toBe('working');
    expect(daemon.sessions.get(working.id).done!.clearedAt).toBeNull();
    expect(daemon.sessions.get(plain.id).done).toBeNull();
  });

  describe('Clear of a review whose pull request ended', () => {
    const createReview = async (state: 'open' | 'merged', endedAt: number | null = null) => {
      const session = await client.request('sessions.create', { cwd: repo });
      daemon.store.insertReview(reviewRecord({ sessionId: session.id, state, endedAt }));
      return session;
    };

    it('stops an idle one that has no done report', async () => {
      const merged = await createReview('merged');
      const open = await createReview('open');
      for (const { id } of [merged, open]) daemon.store.updateSession(id, { state: 'idle' });
      const sessionIds = [merged.id, open.id];
      expect(await client.request('sessions.clearDone', { sessionIds })).toBe(1);
      expect(daemon.sessions.get(merged.id).state).toBe('ended');
      expect(daemon.sessions.get(open.id).state).toBe('idle');
    });

    it('stops one that the owner reopened after an earlier Clear', async () => {
      const { id } = await createReview('merged');
      const done = { delivered: [], leftOut: [], summary: 'Done.', at: 1, clearedAt: 2 };
      daemon.store.updateSession(id, { state: 'idle', done });
      expect(await client.request('sessions.clearDone', { sessionIds: [id] })).toBe(1);
      expect(daemon.sessions.get(id).state).toBe('ended');
    });

    it('leaves one that works, and one that ended already', async () => {
      const working = await createReview('merged');
      const ended = await createReview('merged');
      await daemon.sessions.stop(ended.id);
      daemon.store.updateSession(working.id, { state: 'working' });
      const sessionIds = [working.id, ended.id];
      expect(await client.request('sessions.clearDone', { sessionIds })).toBe(0);
      expect(daemon.sessions.get(working.id).state).toBe('working');
    });

    it('stops one whose agent waited since before the end, and leaves one that waits since after it', async () => {
      const end = Date.now();
      const before = await createReview('merged', end);
      const after = await createReview('merged', end);
      daemon.store.updateSession(before.id, { state: 'waiting', waitingSince: end - 1000 });
      daemon.store.updateSession(after.id, { state: 'waiting', waitingSince: end + 1000 });
      const sessionIds = [before.id, after.id];
      expect(await client.request('sessions.clearDone', { sessionIds })).toBe(1);
      expect(daemon.sessions.get(before.id).state).toBe('ended');
      expect(daemon.sessions.get(after.id).state).toBe('waiting');
    });

    it('stops one whose agent asked before the end, and leaves one that asked after it', async () => {
      const asked = async (endedAt: number) => {
        const { id } = await createReview('merged', endedAt);
        const attention = 'Which one?';
        daemon.store.addActivity(id, attention, 'attention');
        daemon.store.updateSession(id, {
          state: 'needs_you',
          attention,
          attentionKind: 'question',
        });
        return id;
      };
      const before = await asked(Date.now() + 60_000);
      const after = await asked(Date.now() - 60_000);
      expect(await client.request('sessions.clearDone', { sessionIds: [before, after] })).toBe(1);
      expect(daemon.sessions.get(before).state).toBe('ended');
      expect(daemon.sessions.get(after).state).toBe('needs_you');
    });
  });

  it('does not stop a done session that started outside sessionhub on Clear', async () => {
    const report = { delivered: [], leftOut: [], summary: 'All done.', at: 1, clearedAt: null };
    const session = await client.request('sessions.create', { cwd: repo });
    daemon.store.updateSession(session.id, { state: 'idle', outside: true, done: report });
    expect(await client.request('sessions.clearDone', { sessionIds: [session.id] })).toBe(0);
    expect(daemon.sessions.get(session.id).state).toBe('idle');
    expect(daemon.sessions.get(session.id).done!.clearedAt).toBeNull();
  });

  it('does not stop a done session on Clear when work queued before it makes the session work again', async () => {
    const report = { delivered: [], leftOut: [], summary: 'All done.', at: 1, clearedAt: null };
    const session = await client.request('sessions.create', { cwd: repo });
    daemon.store.updateSession(session.id, { state: 'idle', done: report });
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    // Queued work, such as a reopen or a new prompt, that runs before the stop of Clear.
    const queued = (
      daemon.sessions as unknown as {
        inTurn: (id: string, work: () => Promise<void>) => Promise<void>;
      }
    ).inTurn(session.id, async () => {
      await held;
      daemon.store.updateSession(session.id, { state: 'working', done: null });
    });
    const cleared = client.request('sessions.clearDone', { sessionIds: [session.id] });
    await new Promise((resolve) => setTimeout(resolve, 20));
    release();
    await queued;
    expect(await cleared).toBe(0);
    expect(daemon.sessions.get(session.id).state).toBe('working');
  });

  it('stops each done session on Clear without waiting for the stop of another', async () => {
    const report = { delivered: [], leftOut: [], summary: 'All done.', at: 1, clearedAt: null };
    const slow = await client.request('sessions.create', { cwd: repo });
    const fast = await client.request('sessions.create', { cwd: repo });
    for (const { id } of [slow, fast])
      daemon.store.updateSession(id, { state: 'idle', done: report });
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    // Work in the queue of the first session, such as a stop that waits for its terminal.
    const queued = (
      daemon.sessions as unknown as {
        inTurn: (id: string, work: () => Promise<void>) => Promise<void>;
      }
    ).inTurn(slow.id, () => held);
    const cleared = client.request('sessions.clearDone', { sessionIds: [slow.id, fast.id] });
    const checkOrder = async () => {
      try {
        await waitFor(() => daemon.sessions.get(fast.id).state === 'ended');
        expect(daemon.sessions.get(slow.id).state).toBe('idle');
      } finally {
        release();
      }
    };
    const [count] = await Promise.all([cleared, queued, checkOrder()]);
    expect(count).toBe(2);
  });

  it.each(['SessionStart', 'SessionEnd'])(
    'keeps the session open until the last terminal finishes closing after %s',
    async (hook) => {
      await setConfig({
        defaultAgent: 'claude',
        agents: { claude: { command: fakeAgentCommand, resume: null } },
      });
      const { session } = await startSession();
      daemon.store.updateSession(session.id, { state: 'idle' });
      const shell = await daemon.sessions.openShell(session.id);
      const wait = daemon.host.waitForExit.bind(daemon.host);
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      let closing = false;
      vi.spyOn(daemon.host, 'waitForExit').mockImplementation(async (id, timeout) => {
        await wait(id, timeout);
        if (id === shell.id) {
          closing = true;
          await held;
        }
      });
      const stop = daemon.sessions.stop(session.id);
      try {
        await waitFor(() => closing && daemon.sessions.agentShellPid(session.id) === null);
        await client.request(
          'hooks.event',
          hookEvent(hook, { session_id: 'new-id' }, { sessionEnv: session.id }),
        );
        expect(daemon.sessions.get(session.id).agentSessionId).toBe('new-id');
        await client.request(
          'hooks.event',
          hookEvent('UserPromptSubmit', { prompt: 'Check the ports' }, { sessionEnv: session.id }),
        );
        expect(daemon.store.activityShown(session.id, [], 0).map((entry) => entry.text)).toContain(
          'Check the ports',
        );
        await client.request(
          'hooks.event',
          hookEvent('SessionEnd', {}, { sessionEnv: session.id }),
        );
        await client.request('hooks.event', hookEvent('SessionEnd', { session_id: 'new-id' }));
        expect(daemon.sessions.get(session.id).state).not.toBe('ended');
        await expect(daemon.sessions.openShell(session.id)).rejects.toMatchObject({
          code: 'invalid',
        });
      } finally {
        release();
        await stop;
      }
      expect(daemon.sessions.get(session.id).state).toBe('ended');
      expect(daemon.store.activityOf([session.id], 1)).toMatchObject([{ text: 'Stopped' }]);
    },
  );

  it.skipIf(process.platform === 'win32')('stops a job that cleared its environment', async () => {
    const { session } = await startSession();
    const shell = await daemon.sessions.openShell(session.id);
    daemon.host.write(
      shell.id,
      `env -i /bin/sh -c 'trap "" HUP TERM; echo $$ > job.pid; exec sleep 30'\r`,
    );
    const file = join(repo, 'job.pid');
    await waitFor(() => existsSync(file) && readFileSync(file, 'utf8').trim() !== '');
    const pid = Number(readFileSync(file, 'utf8'));
    await daemon.sessions.stop(session.id);
    await expectStopped(pid);
  });

  it.skipIf(process.platform === 'win32')(
    'keeps a failed stop retryable after a late SessionEnd and a skipped Clear',
    async () => {
      const { session } = await startSession();
      const shell = await daemon.sessions.openShell(session.id);
      daemon.host.write(
        shell.id,
        `env -i /bin/sh -c 'trap "" HUP TERM; echo $$ > job.pid; exec sleep 30'\r`,
      );
      const file = join(repo, 'job.pid');
      await waitFor(() => existsSync(file) && readFileSync(file, 'utf8').trim() !== '');
      const pid = Number(readFileSync(file, 'utf8'));
      const kill = process.kill.bind(process);
      const signal = vi.spyOn(process, 'kill').mockImplementation((target, name) => {
        if (target === pid && name) throw Object.assign(new Error('denied'), { code: 'EPERM' });
        return kill(target, name);
      });
      try {
        await expect(daemon.sessions.stop(session.id)).rejects.toThrow();
        const lateEnd = () =>
          client.request('hooks.event', hookEvent('SessionEnd', {}, { sessionEnv: session.id }));
        await lateEnd();
        expect(isAlive(pid)).toBe(true);
        expect(daemon.sessions.get(session.id).state).not.toBe('ended');
        signal.mockRestore();
        const done = { delivered: [], leftOut: [], summary: 'All done.', at: 1, clearedAt: null };
        daemon.store.updateSession(session.id, { state: 'idle', done });
        const track = sessionPrograms.trackSessionPrograms;
        const scan = vi
          .spyOn(sessionPrograms, 'trackSessionPrograms')
          .mockImplementationOnce(async (...args) => {
            daemon.store.updateSession(session.id, { done: null });
            return track(...args);
          });
        try {
          expect(await daemon.sessions.clearDone([session.id])).toBe(0);
        } finally {
          scan.mockRestore();
        }
        await lateEnd();
        expect(daemon.sessions.get(session.id).state).not.toBe('ended');
        await daemon.sessions.stop(session.id);
        await expectStopped(pid);
        expect(daemon.sessions.get(session.id).state).toBe('ended');
      } finally {
        signal.mockRestore();
      }
    },
  );

  it('keeps interactive job control in a tracked session shell', async () => {
    await restartDaemon(undefined, { env: { ...daemonEnv(), SHELL: '/bin/bash' } });
    const { session } = await startSession();
    const { id } = await daemon.sessions.openShell(session.id);
    const { host } = daemon;
    await host.waitForOutput(id, 20_000);
    const expectBusy = (busy: boolean) =>
      vi.waitFor(
        async () => {
          await host.refreshForeground();
          expect(host.runsJob(id), host.buffer(id)).toBe(busy);
        },
        { timeout: waitTimeout },
      );
    const output = (file: string) => {
      const path = join(repo, file);
      return existsSync(path) ? readFileSync(path, 'utf8').trim() : '';
    };
    host.write(
      id,
      `bash -c 'echo ready > job; read line; echo "$line" > resumed; exec sleep 60'\r`,
    );
    await waitFor(() => output('job') === 'ready');
    await expectBusy(true);
    host.write(id, '\x1a');
    await expectBusy(false);
    host.write(id, 'jobs -sp > stopped\r');
    await waitFor(() => /^\d+$/.test(output('stopped')));
    await expectBusy(false);
    host.write(id, 'fg\r');
    await expectBusy(true);
    host.write(id, 'continued\r');
    await waitFor(() => output('resumed') === 'continued');
    host.write(id, '\x03');
    await expectBusy(false);
    host.write(id, 'echo ready > prompt\r');
    await waitFor(() => output('prompt') === 'ready');
    expect(daemon.sessions.agentRunning(session.id)).toBe(true);
  });

  function writeServerLauncher(unmarked: boolean) {
    writeFileSync(
      join(repo, 'server.cjs'),
      `
      process.on('SIGHUP', () => {});
      process.on('SIGTERM', () => {});
      setTimeout(() => process.exit(), 30000);
      const server = require('node:net').createServer();
      server.listen(0, '127.0.0.1', () => {
        require('node:fs').writeFileSync(process.argv[2], String(server.address().port));
      });
    `,
    );
    writeFileSync(
      join(repo, 'launch.cjs'),
      `
      const child = require('node:child_process').spawn(process.execPath, ['server.cjs', process.argv[2]], {
        detached: true, stdio: 'ignore', env: ${unmarked ? '{}' : 'process.env'},
      });
      child.unref();
    `,
    );
  }

  async function launchServer(id: string, name: string, agent = false) {
    if (!agent) {
      const shell = await daemon.sessions.openShell(id);
      daemon.host.write(shell.id, `node launch.cjs ${name} && echo launched > ${name}.done\r`);
    }
    await waitFor(
      () => (agent || existsSync(join(repo, name + '.done'))) && existsSync(join(repo, name)),
    );
    const file = join(repo, name);
    await waitFor(() => readFileSync(file, 'utf8').trim() !== '');
    return Number(readFileSync(file, 'utf8'));
  }

  async function expectPortFree(port: number) {
    const probe = createServer();
    await new Promise<void>((resolve, reject) => {
      probe.once('error', reject);
      probe.listen(port, '127.0.0.1', () => probe.close(() => resolve()));
    });
  }

  it.runIf(process.platform === 'win32')(
    'frees a detached server port opened by a Windows shell profile before its first prompt',
    async () => {
      const { session } = await startSession();
      writeServerLauncher(true);
      writeFileSync(
        join(home, '.bash_profile'),
        'node launch.cjs startup && echo done > launched\n',
      );
      const attach = vi
        .spyOn(sessionPrograms.ProcessFamily.prototype, 'attachWindowsShell')
        .mockReturnValue(false);
      try {
        await daemon.sessions.openShell(session.id);
        await waitFor(() => attach.mock.calls.length >= 2);
        expect(existsSync(join(repo, 'launched'))).toBe(false);
      } finally {
        attach.mockRestore();
      }
      const portFile = join(repo, 'startup');
      await waitFor(
        () =>
          existsSync(join(repo, 'launched')) &&
          existsSync(portFile) &&
          !!readFileSync(portFile, 'utf8'),
      );
      const port = Number(readFileSync(portFile, 'utf8'));
      await client.request('sessions.stop', { sessionId: session.id });
      expect(daemon.sessions.get(session.id).state).toBe('ended');
      await expectPortFree(port);
    },
  );

  it
    .skipIf(process.platform === 'win32')
    .each(['restart after a failed scan', 'Stop after closing the tab'])(
    'frees a server port when an unmarked shell ignores SIGHUP during %s',
    async (action) => {
      writeServerLauncher(true);
      const { session } = await startSession();
      const host = daemon.host;
      const spawn = host.spawn.bind(host);
      // On macOS the shell is a direct child of the daemon. Exercise that path on Linux too.
      const direct = vi
        .spyOn(host, 'spawn')
        .mockImplementationOnce((options) =>
          spawn(process.platform === 'linux' ? { ...options, family: undefined } : options),
        );
      const shell = await daemon.sessions.openShell(session.id).finally(() => direct.mockRestore());
      const identity = host.shellIdentity(shell.id)!;
      host.write(shell.id, 'exec env -i "$(command -v node)" server.cjs own\r');
      const file = join(repo, 'own');
      await waitFor(() => existsSync(file) && !!readFileSync(file, 'utf8'));
      const port = Number(readFileSync(file, 'utf8'));
      const scan = vi.spyOn(sessionPrograms, 'trackSessionPrograms');
      try {
        if (action === 'restart after a failed scan') {
          scan.mockRejectedValueOnce(new Error('scan failed'));
          client.close();
          await daemon.stop();
        } else {
          await client.request('terminals.close', { terminalId: shell.id });
          await client.request('sessions.stop', { sessionId: session.id });
          expect(daemon.sessions.get(session.id).state).toBe('ended');
        }
        await expectPortFree(port);
      } finally {
        scan.mockRestore();
        const cleanup = await sessionPrograms.trackSessionPrograms(
          session.id,
          [identity],
          new sessionPrograms.ProcessFamily(),
        );
        await cleanup();
      }
    },
  );

  it.each(['scan', 'cleanup'])(
    'frees a detached server port and finishes shutdown when another session fails during %s',
    async (failure) => {
      writeServerLauncher(true);
      const { session: broken } = await startSession();
      const { session: other } = await startSession();
      const port = await launchServer(other.id, 'other');
      const track = sessionPrograms.trackSessionPrograms;
      const close = vi.spyOn(sessionPrograms.ProcessFamily.prototype, 'close');
      const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      const error = new Error(`${failure} failed`);
      let scans = 0;
      const stop = vi.fn(async () => {
        throw error;
      });
      const scan = vi
        .spyOn(sessionPrograms, 'trackSessionPrograms')
        .mockImplementation(async (...args) => {
          if (args[0] !== broken.id) return track(...args);
          // Let a regression finish shutdown so the test can report the extra attempts.
          if (++scans > 2) return track(...args);
          if (failure === 'scan') throw error;
          return stop;
        });
      try {
        client.close();
        await daemon.stop();
        expect(scans).toBeLessThanOrEqual(2);
        expect(stop).toHaveBeenCalledTimes(failure === 'cleanup' ? 1 : 0);
        expect(stderr).toHaveBeenCalledWith(
          expect.stringContaining(`could not stop programs for ${broken.id}: ${error}`),
        );
        expect(close).toHaveBeenCalledTimes(2);
        await expectPortFree(port);
      } finally {
        scan.mockRestore();
        close.mockRestore();
        stderr.mockRestore();
      }
    },
  );

  it.each(['normal', 'failed initial scan'])(
    'frees a detached server port before daemon restart (%s)',
    async (scanResult) => {
      writeServerLauncher(true);
      const { session } = await startSession();
      const port = await launchServer(session.id, 'own');
      const scan = vi.spyOn(sessionPrograms, 'trackSessionPrograms');
      if (scanResult === 'failed initial scan')
        scan.mockRejectedValueOnce(new Error('scan failed'));
      try {
        client.close();
        await daemon.stop();
        await expectPortFree(port);
      } finally {
        scan.mockRestore();
      }
      await startDaemon();
      await waitFor(() => daemon.sessions.agentRunning(session.id));
      expect(daemon.sessions.get(session.id).state).not.toBe('ended');
    },
  );

  it.each(['agent', 'shell', 'shell without a marker'])(
    'frees a detached server port from the %s and keeps another session in the same folder running',
    async (source) => {
      writeServerLauncher(source === 'shell without a marker');
      const second = await startSession();
      try {
        const other = await launchServer(second.session.id, 'other');
        if (source === 'agent') {
          await setConfig({
            agents: {
              fake: { command: `node launch.cjs own && ${fakeAgentCommand}`, resume: null },
            },
          });
        }
        const first = await startSession();
        const own = await launchServer(first.session.id, 'own', source === 'agent');
        await client.request('sessions.stop', { sessionId: first.session.id });
        await expectPortFree(own);
        await new Promise<void>((resolve, reject) => {
          const socket = connect(other, '127.0.0.1', () => {
            socket.destroy();
            resolve();
          });
          socket.once('error', reject);
        });
      } finally {
        await daemon.sessions.stop(second.session.id);
      }
    },
  );

  it.skipIf(process.platform === 'win32')(
    'frees a detached server port inherited from a launcher during SIGHUP',
    async () => {
      const { session } = await startSession();
      const shell = await daemon.sessions.openShell(session.id);
      writeFileSync(
        join(repo, 'shutdown.cjs'),
        `
        const fs = require('node:fs');
        const server = require('node:net').createServer();
        process.once('SIGHUP', () => {
          const child = require('node:child_process').spawn(process.execPath, ['-e',
            'setTimeout(() => {}, 15000)'], {
            env: {}, detached: true, stdio: ['ignore', 'ignore', 'ignore', server._handle.fd],
          });
          fs.writeFileSync('spawned', String(child.pid));
          child.unref();
          process.exit();
        });
        server.listen(0, '127.0.0.1', () => fs.writeFileSync('port', String(server.address().port)));
        `,
      );
      daemon.host.write(shell.id, 'exec node shutdown.cjs\r');
      const portFile = join(repo, 'port');
      await waitFor(() => existsSync(portFile) && !!readFileSync(portFile, 'utf8'));
      const port = Number(readFileSync(portFile, 'utf8'));
      await client.request('sessions.stop', { sessionId: session.id });
      expect(daemon.sessions.get(session.id).state).toBe('ended');
      const pid = Number(readFileSync(join(repo, 'spawned'), 'utf8'));
      expect(pid).toBeGreaterThan(1);
      await expectStopped(pid);
      await expectPortFree(port);
    },
  );

  it.each(['running', 'gone'])(
    'stops a detached child with a filtered environment when its launcher is %s',
    async (launcher) => {
      const { session } = await startSession();
      const shell = await daemon.sessions.openShell(session.id);
      writeFileSync(
        join(repo, 'parent.cjs'),
        `
      const env = { ...process.env };
      delete env.SESSIONHUB_PROCESS_OWNER;
      const child = require('node:child_process').spawn(process.execPath, ['child.cjs'], {
        detached: true, stdio: 'ignore', env,
      });
      if (${launcher === 'gone'}) child.unref();
    `,
      );
      writeFileSync(
        join(repo, 'child.cjs'),
        `
      process.on('SIGTERM', () => {});
      setTimeout(() => process.exit(), 30000);
      require('node:fs').writeFileSync('ready', String(process.pid));
    `,
      );
      const replaceShell = launcher === 'gone' && process.platform !== 'win32';
      daemon.host.write(
        shell.id,
        replaceShell ? 'exec node parent.cjs\r' : 'node parent.cjs && echo done > parent.done\r',
      );
      const ready = join(repo, 'ready');
      await waitFor(() => existsSync(ready) && readFileSync(ready, 'utf8').trim() !== '');
      const pid = Number(readFileSync(ready, 'utf8'));
      if (launcher === 'gone')
        await waitFor(() =>
          replaceShell ? !daemon.host.isAlive(shell.id) : existsSync(join(repo, 'parent.done')),
        );
      await daemon.sessions.stop(session.id);
      await expectStopped(pid);
    },
  );

  async function expectStopped(pid: number) {
    if (!isAlive(pid)) return;
    const processes = await readProcesses();
    expect(processes.some((row) => row.pid === process.pid)).toBe(true);
    expect(processes.some((row) => row.pid === pid && !row.zombie)).toBe(false);
  }

  it('moves a done session to the Ended group when the owner stops it, and keeps the report', async () => {
    const report = { delivered: [], leftOut: [], summary: 'All done.', at: 1, clearedAt: null };
    const session = await client.request('sessions.create', { cwd: repo });
    daemon.store.updateSession(session.id, { state: 'idle', done: report });
    await client.request('sessions.stop', { sessionId: session.id });
    expect(daemon.sessions.get(session.id).state).toBe('ended');
    expect(daemon.sessions.get(session.id).done).toMatchObject({ summary: 'All done.' });
    expect(daemon.sessions.get(session.id).done!.clearedAt).toEqual(expect.any(Number));
  });

  it('does not clear an ended session that a reopen sent first starts again', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    await daemon.sessions.stop(session.id);
    const reopen = daemon.sessions.reopen(session.id);
    const cleared = client.request('sessions.archiveEnded', { sessionIds: [session.id] });
    await reopen;
    expect(await cleared).toBe(0);
    expect(daemon.sessions.get(session.id).state).not.toBe('archived');
  });

  it('reports a missing folder, not a missing command, when the external terminal cannot start', async () => {
    await setConfig({ externalTerminal: 'sh -c true' });
    const folder = join(home, 'gone');
    mkdirSync(folder);
    const session = await client.request('sessions.create', { cwd: folder });
    // Windows keeps a folder while a program works in it.
    await daemon.sessions.stop(session.id);
    rmSync(folder, { recursive: true, maxRetries: 10, retryDelay: 100 });
    await expect(
      client.request('terminals.openExternal', { sessionId: session.id }),
    ).rejects.toMatchObject({ message: `${session.cwd} is not a folder` });
    writeFileSync(folder, '');
    await expect(
      client.request('terminals.openExternal', { sessionId: session.id }),
    ).rejects.toMatchObject({ message: `${session.cwd} is not a folder` });
  });

  it('refuses to reopen a session while it is being archived', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const archived = client.request('sessions.archive', {
      sessionId: session.id,
      running: 'archive',
    });
    await expect(
      client.request('sessions.reopen', { sessionId: session.id }),
    ).rejects.toMatchObject({ code: 'invalid' });
    await archived;
    expect(daemon.sessions.get(session.id).state).toBe('archived');
  });

  it('archives a session after a stop and a reopen that were sent first', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    await daemon.sessions.openShell(session.id);
    const stop = daemon.sessions.stop(session.id);
    const reopen = daemon.sessions.reopen(session.id);
    const archive = daemon.sessions.archive(session.id, 'archive');
    await Promise.all([stop, reopen, archive]);
    expect(daemon.sessions.get(session.id).state).toBe('archived');
    expect(daemon.sessions.terminals(session.id).filter((terminal) => terminal.alive)).toEqual([]);
  });

  it('refuses an independent launch while its caller has an archive queued behind a reopen', async () => {
    const caller = await daemon.sessions.create({ cwd: repo });
    const release = Promise.withResolvers<void>();
    const refresh = vi.spyOn(daemon.sessions, 'refreshAgents').mockReturnValueOnce(release.promise);
    const reopen = daemon.sessions.reopen(caller.id);
    const archive = daemon.sessions.archive(caller.id, 'archive');
    try {
      await expect(
        daemon.sessions.create({ cwd: repo }, 'agent', { siblingOf: caller.id }),
      ).rejects.toThrow('The calling session has stopped.');
    } finally {
      release.resolve();
      refresh.mockRestore();
      await Promise.all([reopen, archive]);
    }
  });

  it('finishes a reopen when a queued archive cannot scan processes', async () => {
    const { session } = await startSession();
    await daemon.sessions.stop(session.id);
    const scan = vi
      .spyOn(sessionPrograms, 'trackSessionPrograms')
      .mockRejectedValueOnce(new Error('scan failed'));
    const writes = vi.spyOn(daemon.host, 'write');
    try {
      const reopen = daemon.sessions.reopen(session.id);
      await expect(daemon.sessions.archive(session.id, 'archive')).rejects.toThrow('scan failed');
      await reopen;
      const id = daemon.sessions.agentTerminal(session.id)!.id;
      expect(writes).toHaveBeenCalledWith(id, expect.stringContaining('fake-agent.mjs'));
    } finally {
      writes.mockRestore();
      scan.mockRestore();
    }
  });

  it('refuses to reopen an archived session, also between two archives', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const first = daemon.sessions.archive(session.id, 'archive');
    const second = daemon.sessions.archive(session.id, 'archive');
    await first;
    await Promise.all([
      second,
      expect(daemon.sessions.reopen(session.id)).rejects.toMatchObject({ code: 'invalid' }),
    ]);
    expect(daemon.sessions.get(session.id).state).toBe('archived');
  });

  it('stops a session after a reopen that was sent first', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    await daemon.sessions.openShell(session.id);
    await daemon.sessions.stop(session.id);
    const reopen = daemon.sessions.reopen(session.id);
    const stop = daemon.sessions.stop(session.id);
    await Promise.all([reopen, stop]);
    expect(daemon.sessions.get(session.id).state).toBe('ended');
    expect(daemon.sessions.terminals(session.id).filter((terminal) => terminal.alive)).toEqual([]);
  });

  it('rejects control characters in the title and the folder of a session', async () => {
    await expect(
      client.request('sessions.create', { cwd: repo, title: 'Restore\x1b[2J loop' }),
    ).rejects.toMatchObject({ code: 'invalid' });
    await expect(client.request('sessions.create', { cwd: `${repo}\r` })).rejects.toMatchObject({
      code: 'invalid',
    });
    await expect(
      client.request('sessions.create', { cwd: repo, title: 'Restore\nloop' }),
    ).rejects.toMatchObject({ code: 'invalid' });
    const session = await client.request('sessions.create', { cwd: repo, title: 'Restore loop\n' });
    expect(session.title).toBe('Restore loop');
    for (const title of ['a\x07b', 'a\tb']) {
      await expect(
        client.request('sessions.rename', { sessionId: session.id, title }),
      ).rejects.toMatchObject({ code: 'invalid' });
    }
  });

  it('ends the session when its agent terminal exits', async () => {
    const { session, terminal } = await startSession();
    const shell = await daemon.sessions.openShell(session.id);
    await client.request('terminals.write', { terminalId: terminal.id, data: 'quit\r' });
    await waitFor(() => daemon.host.runsJob(terminal.id) === false);
    await client.request('terminals.write', { terminalId: terminal.id, data: 'exit\r' });
    await waitFor(() => daemon.sessions.get(session.id).state === 'ended');
    expect(daemon.host.isAlive(shell.id)).toBe(false);
    expect(daemon.sessions.get(session.id).endedAt).toEqual(expect.any(Number));
    expect(daemon.store.activityOf([session.id], 1)).toMatchObject([{ text: 'Ended' }]);
  });

  it.each(['PR hook', 'PR tool', 'prompt'])(
    'a new %s invalidates Done during agent exit',
    async (source) => {
      const { session, terminal } = await startSession();
      const done = { delivered: [], leftOut: [], summary: 'All done.', at: 1, clearedAt: null };
      daemon.store.updateSession(session.id, { state: 'idle', done });
      const closing = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      vi.spyOn(daemon.host, 'waitForExit').mockImplementationOnce(async () => {
        closing.resolve();
        await release.promise;
      });
      daemon.host.write(terminal.id, 'quit\rexit\r');
      await closing.promise;
      const url = 'https://github.com/acme/widgets/pull/42';
      try {
        if (source === 'prompt') {
          await client.request(
            'hooks.event',
            hookEvent(
              'UserPromptSubmit',
              { prompt: 'Check the ports' },
              { sessionEnv: session.id },
            ),
          );
        } else if (source === 'PR hook') {
          await client.request(
            'hooks.event',
            hookEvent(
              'PostToolUse',
              {
                tool_name: 'Bash',
                tool_input: { command: 'gh pr create --fill' },
                tool_response: { stdout: url },
              },
              { sessionEnv: session.id },
            ),
          );
        } else {
          await client.request('mcp.call', {
            caller: { sessionEnv: session.id, parentPid: 0 },
            tool: 'add_artifact',
            args: { kind: 'pr', title: 'PR', url },
          });
        }
      } finally {
        release.resolve();
        await daemon.sessions.settleStops();
      }
      expect(daemon.sessions.get(session.id)).toMatchObject({ state: 'ended', done: null });
    },
  );

  it('clears the same done report when agent exit finishes before Clear runs', async () => {
    const { session, terminal } = await startSession();
    const done = { delivered: [], leftOut: [], summary: 'All done.', at: 1, clearedAt: null };
    daemon.store.updateSession(session.id, { state: 'idle', done });
    const closing = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    vi.spyOn(daemon.host, 'waitForExit').mockImplementationOnce(async () => {
      closing.resolve();
      await release.promise;
    });
    daemon.host.write(terminal.id, 'quit\rexit\r');
    await closing.promise;
    const cleared = daemon.sessions.clearDone([session.id]);
    release.resolve();
    expect(await cleared).toBe(1);
    expect(daemon.sessions.get(session.id).done?.clearedAt).toEqual(expect.any(Number));
  });

  it('starts the agent and the shell tabs again when a reopen follows a stop at once', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    await client.request('terminals.openShell', { sessionId: session.id });
    // The reopen request is sent before the stop answers.
    const stopped = client.request('sessions.stop', { sessionId: session.id });
    await client.request('sessions.reopen', { sessionId: session.id });
    await stopped;
    const terminals = await client.request('terminals.list', { sessionId: session.id });
    expect(terminals.map((terminal) => [terminal.kind, terminal.alive])).toEqual([
      ['shell', true],
      ['agent', true],
    ]);
    const agent = terminals.find((terminal) => terminal.kind === 'agent')!;
    await waitFor(() => daemon.host.buffer(agent.id).includes('fake agent ready'));
    expect(daemon.sessions.get(session.id).state).not.toBe('ended');
  });

  it('ignores a stale reopen flag on an ended session after a restart', async () => {
    const { session } = await startSession();
    await daemon.sessions.stop(session.id);
    const { endedAt } = daemon.sessions.get(session.id);
    daemon.store.updateSession(session.id, { needsReopen: true });
    await restartDaemon();
    expect(daemon.sessions.get(session.id)).toMatchObject({
      state: 'ended',
      endedAt,
      needsReopen: false,
    });
    expect(await daemon.sessions.reopenAll()).toBe(0);
  });

  it('finishes an accepted stop before the daemon restarts', async () => {
    const { session } = await startSession();
    const closing = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const wait = daemon.host.waitForExit.bind(daemon.host);
    vi.spyOn(daemon.host, 'waitForExit').mockImplementation(async (id, timeout) => {
      await wait(id, timeout);
      closing.resolve();
      await release.promise;
    });
    const stop = daemon.sessions.stop(session.id);
    await closing.promise;
    const restarting = restartDaemon();
    setTimeout(release.resolve, 100);
    await Promise.all([stop, restarting]);
    expect(daemon.sessions.get(session.id).state).toBe('ended');
    expect(daemon.sessions.agentShellPid(session.id)).toBeNull();
  });

  it('archives a failed start when shutdown begins during its launch hook', async () => {
    const scan = vi
      .spyOn(sessionPrograms, 'trackSessionPrograms')
      .mockRejectedValue(new Error('scan failed'));
    const starting = Promise.withResolvers<string>();
    const release = Promise.withResolvers<void>();
    const start = daemon.sessions.create({ cwd: repo }, 'owner', {
      beforeLaunch: async ({ id }) => {
        starting.resolve(id);
        await release.promise;
        throw new Error('pin failed');
      },
    });
    const id = await starting.promise;
    const restarting = restartDaemon();
    release.resolve();
    try {
      await Promise.all([expect(start).rejects.toThrow('pin failed'), restarting]);
      expect(scan).not.toHaveBeenCalled();
    } finally {
      scan.mockRestore();
    }
    expect(daemon.sessions.get(id).state).toBe('archived');
  });

  it('keeps a permission request when Stop cannot read the process list', async () => {
    const { session } = await startSession();
    vi.spyOn(daemon.host, 'runsJob').mockReturnValue(true);
    const scanning = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const scan = vi
      .spyOn(sessionPrograms, 'trackSessionPrograms')
      .mockImplementationOnce(async () => {
        scanning.resolve();
        await release.promise;
        throw new Error('scan failed');
      });
    const stop = daemon.sessions.stop(session.id);
    await scanning.promise;
    try {
      expect(daemon.sessions.agentRunning(session.id)).toBe(true);
      await client.request(
        'hooks.event',
        hookEvent(
          'PermissionRequest',
          {
            tool_name: 'Bash',
            tool_use_id: 'one',
            tool_input: { command: 'print' },
          },
          { sessionEnv: session.id },
        ),
      );
    } finally {
      release.resolve();
      scan.mockRestore();
      await expect(stop).rejects.toThrow('scan failed');
    }
    expect(daemon.sessions.get(session.id).state).toBe('needs_you');
  });

  it('keeps Stop retryable when SessionEnd arrives during a failed scan', async () => {
    const { session, terminal } = await startSession();
    const shell = await daemon.sessions.openShell(session.id);
    const env = { sessionEnv: session.id, ...agentChain(session.id) };
    await client.request('hooks.event', hookEvent('SessionStart', { session_id: 'claude-1' }, env));
    const scan = vi
      .spyOn(sessionPrograms, 'trackSessionPrograms')
      .mockImplementationOnce(async () => {
        await client.request(
          'hooks.event',
          hookEvent('SessionEnd', { session_id: 'claude-1' }, env),
        );
        expect(daemon.sessions.get(session.id).state).not.toBe('ended');
        throw new Error('scan failed');
      });
    try {
      await expect(daemon.sessions.stop(session.id)).rejects.toThrow('scan failed');
      expect(daemon.sessions.get(session.id).state).not.toBe('ended');
      await client.request('hooks.event', hookEvent('SessionEnd', { session_id: 'claude-1' }, env));
      expect(daemon.sessions.get(session.id).state).not.toBe('ended');
      expect(daemon.host.isAlive(terminal.id)).toBe(true);
      expect(daemon.host.isAlive(shell.id)).toBe(true);
      await daemon.sessions.stop(session.id);
      expect(daemon.sessions.get(session.id).state).toBe('ended');
      expect(daemon.host.isAlive(terminal.id)).toBe(false);
      expect(daemon.host.isAlive(shell.id)).toBe(false);
    } finally {
      scan.mockRestore();
    }
  });

  it('handles an agent exit during a failed process scan', async () => {
    const { session, terminal } = await startSession();
    const shell = await daemon.sessions.openShell(session.id);
    const scan = vi
      .spyOn(sessionPrograms, 'trackSessionPrograms')
      .mockImplementationOnce(async () => {
        daemon.host.kill(terminal.id);
        await daemon.host.waitForExit(terminal.id, 2000);
        throw new Error('scan failed');
      });
    try {
      await expect(daemon.sessions.stop(session.id)).rejects.toThrow('scan failed');
      await daemon.sessions.settleStops();
      expect(daemon.sessions.get(session.id).state).toBe('ended');
      expect(daemon.host.isAlive(shell.id)).toBe(false);
    } finally {
      scan.mockRestore();
    }
  });

  it('finishes an agent exit queued behind a reopen before a daemon restart', async () => {
    const { session } = await startSession();
    await daemon.sessions.stop(session.id);
    const exited = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    vi.spyOn(daemon.host, 'waitForOutput').mockImplementationOnce(async (id) => {
      daemon.host.kill(id);
      await daemon.host.waitForExit(id, 2000);
      exited.resolve();
      await release.promise;
    });
    const reopen = daemon.sessions.reopen(session.id);
    await exited.promise;
    const restarting = restartDaemon();
    release.resolve();
    await Promise.all([reopen, restarting]);
    expect(daemon.sessions.get(session.id).state).toBe('ended');
  });

  it.each(['stop', 'clear'])(
    'handles a new prompt during the process scan for %s',
    async (action) => {
      const { session } = await startSession();
      const done = { delivered: [], leftOut: [], summary: 'All done.', at: 1, clearedAt: null };
      daemon.store.updateSession(session.id, { state: 'idle', done });
      const track = sessionPrograms.trackSessionPrograms;
      const scan = vi
        .spyOn(sessionPrograms, 'trackSessionPrograms')
        .mockImplementationOnce(async (...args) => {
          await client.request(
            'hooks.event',
            hookEvent('UserPromptSubmit', { prompt: 'More work' }, { sessionEnv: session.id }),
          );
          if (action === 'clear')
            await client.request('mcp.call', {
              caller: { sessionEnv: session.id, parentPid: 0 },
              tool: 'end_turn',
              args: { waiting_for: 'nothing' },
            });
          return track(...args);
        });
      try {
        if (action === 'clear') {
          expect(await daemon.sessions.clearDone([session.id])).toBe(0);
          expect(daemon.sessions.agentShellPid(session.id)).not.toBeNull();
          await client.request(
            'hooks.event',
            hookEvent('SessionEnd', {}, { sessionEnv: session.id }),
          );
          expect(daemon.sessions.get(session.id).state).toBe('ended');
        } else {
          await daemon.sessions.stop(session.id);
          expect(daemon.sessions.get(session.id).state).toBe('ended');
        }
        expect(daemon.sessions.get(session.id).done).toBeNull();
      } finally {
        scan.mockRestore();
      }
    },
  );

  it('ends a session that became live during the initial scan for Stop', async () => {
    const { session } = await startSession();
    daemon.store.updateSession(session.id, { state: 'ended' });
    const track = sessionPrograms.trackSessionPrograms;
    const scan = vi
      .spyOn(sessionPrograms, 'trackSessionPrograms')
      .mockImplementationOnce(async (...args) => {
        daemon.store.updateSession(session.id, { state: 'idle' });
        return track(...args);
      });
    try {
      await daemon.sessions.stop(session.id);
      expect(daemon.sessions.get(session.id).state).toBe('ended');
    } finally {
      scan.mockRestore();
    }
  });

  it.each(['stop', 'archive'])(
    'launches the agent when %s fails as the first shell prompt arrives',
    async (action) => {
      const prompt = Promise.withResolvers<string>();
      const ready = Promise.withResolvers<void>();
      const wait = daemon.host.waitForOutput.bind(daemon.host);
      vi.spyOn(daemon.host, 'waitForOutput').mockImplementationOnce(async (id, timeout) => {
        await wait(id, timeout);
        prompt.resolve(id);
        await ready.promise;
      });
      const start = daemon.sessions.create({ cwd: repo });
      const terminal = await prompt.promise;
      const writes = vi.spyOn(daemon.host, 'write');
      const scan = vi
        .spyOn(sessionPrograms, 'trackSessionPrograms')
        .mockImplementationOnce(async () => {
          ready.resolve();
          await new Promise((resolve) => setImmediate(resolve));
          throw new Error('scan failed');
        });
      try {
        const id = daemon.store.getTerminal(terminal)!.sessionId;
        const stopping =
          action === 'stop' ? daemon.sessions.stop(id) : daemon.sessions.archive(id, 'archive');
        await expect(stopping).rejects.toThrow('scan failed');
        await start;
        expect(writes).toHaveBeenCalledWith(terminal, expect.stringContaining('fake-agent.mjs'));
      } finally {
        scan.mockRestore();
      }
    },
  );

  it('keeps a session that the owner stopped in Ended after a restart', async () => {
    const { session } = await startSession();
    await client.request('sessions.stop', { sessionId: session.id });
    await restartDaemon();
    expect(daemon.sessions.get(session.id)).toMatchObject({ state: 'ended', needsReopen: false });
  });

  it('resumes the other sessions when one cannot be resumed', async () => {
    const broken = await client.request('sessions.create', { cwd: repo });
    const session = await client.request('sessions.create', { cwd: repo });
    // A reopen refuses an archived session.
    daemon.store.updateSession(broken.id, { state: 'archived', needsReopen: true });
    daemon.store.updateSession(session.id, { needsReopen: true });
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    await daemon.sessions.resumeAfterStart();
    expect(stderr).toHaveBeenCalledWith(
      expect.stringContaining(`could not resume session ${broken.id}`),
    );
    stderr.mockRestore();
    expect(daemon.sessions.get(session.id)).toMatchObject({ needsReopen: false });
    expect(daemon.sessions.get(broken.id)).toMatchObject({ needsReopen: true });
  });

  it('recovers a Claude check-in when the hook could read only its parent PID', async () => {
    const { session } = await startSession();
    const start = (pid: number) =>
      client.request(
        'hooks.event',
        hookEvent(
          'SessionStart',
          { session_id: 'original' },
          {
            sessionEnv: session.id,
            ancestors: [pid],
            ancestorNames: [''],
          },
        ),
      );
    await start(process.pid);
    expect(daemon.sessions.get(session.id).hooksSeen).toBe(false);
    await start(agentChain(session.id).ancestors[1]!);
    expect(daemon.sessions.get(session.id).hooksSeen).toBe(true);
  });

  it.each(['idle', 'waiting'] as const)(
    'keeps a resumed %s session out of Starting before its first hook',
    async (state) => {
      await setConfig({
        agents: {
          fake: { command: fakeAgentCommand, resume: `${fakeAgentCommand} --resume {id}` },
        },
      });
      const { session } = await startSession();
      const wait = state === 'waiting' ? { attention: 'CI on #5', waitingSince: Date.now() } : {};
      daemon.store.updateSession(session.id, {
        state,
        agentSessionId: 'original',
        hooksSeen: true,
        ...wait,
      });
      await restartDaemon();
      await waitFor(() => !daemon.sessions.get(session.id).needsReopen);
      const [agent] = await client.request('terminals.list', { sessionId: session.id });
      await waitForAgentArgs(() => daemon.host.buffer(agent!.id));
      expect(oneLine(daemon.host.buffer(agent!.id))).toContain('args: ["--resume","original"]');
      expect(daemon.sessions.get(session.id)).toMatchObject({ state, ...wait });
      await client.request(
        'hooks.event',
        hookEvent(
          'Notification',
          { session_id: 'original', notification_type: 'auth_success' },
          { sessionEnv: session.id },
        ),
      );
      const signingIn = daemon.sessions.get(session.id);
      expect(ciDelivery(signingIn, 'now')).toBe('keep');
      expect(ciDelivery(signingIn, 'idle')).toBe('keep');
      await client.request(
        'hooks.event',
        hookEvent('SessionStart', { session_id: 'original' }, { sessionEnv: session.id }),
      );
      expect(daemon.sessions.get(session.id)).toMatchObject({ state, ...wait, hooksSeen: true });
      await client.request(
        'hooks.event',
        hookEvent(
          'Notification',
          { session_id: 'original', notification_type: 'idle_prompt' },
          { sessionEnv: session.id },
        ),
      );
      const current = daemon.sessions.get(session.id);
      expect(current).toMatchObject({ state, ...wait });
      expect(ciDelivery(current, 'idle')).toBe('send');
    },
  );

  it('accepts a fresh conversation when the profile has no resume command', async () => {
    const { session } = await startSession();
    daemon.store.updateSession(session.id, {
      state: 'idle',
      agentSessionId: 'old',
      hooksSeen: true,
    });
    await restartDaemon();
    await waitFor(() => daemon.sessions.agentRunning(session.id));
    await client.request(
      'hooks.event',
      hookEvent(
        'SessionStart',
        { session_id: 'fresh', source: 'startup' },
        { sessionEnv: session.id },
      ),
    );
    expect(daemon.sessions.get(session.id)).toMatchObject({
      state: 'idle',
      agentSessionId: 'fresh',
      hooksSeen: true,
    });
  });

  it('reports a queued saved prompt as not sent when a reopen replaces the agent terminal', async () => {
    const { session, terminal } = await startSession();
    const refresh = daemon.sessions.refreshAgents.bind(daemon.sessions);
    await refresh();
    const first = daemon.sessions.deliverToAgent(session.id, 'first', {
      label: { from: 'sessionhub', purpose: 'test' },
    });
    const sent = daemon.sessions.sendPrompt(session.id, 'second', false);
    vi.spyOn(daemon.sessions, 'refreshAgents').mockImplementationOnce(async () => {
      await daemon.sessions.stop(session.id);
      await daemon.sessions.reopen(session.id);
      for (;;) {
        await refresh();
        if (daemon.sessions.agentRunning(session.id)) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    });
    expect(await sent).toBe(false);
    // The prompt can be refused as soon as Stop begins, before the old terminal exits.
    expect(await first).toBe(false);
    expect(daemon.host.isAlive(terminal.id)).toBe(false);
    expect(daemon.sessions.agentRunning(session.id)).toBe(true);
    vi.restoreAllMocks();
  });

  it('takes the new id of a clear from the spool while it runs', async () => {
    await restartDaemon(() => {}, { spoolDrainMs: 100 });
    const { session } = await startSession();
    const agent = { sessionEnv: session.id, ...agentChain(session.id) };
    await client.request(
      'hooks.event',
      hookEvent('SessionStart', { session_id: 'claude-1' }, agent),
    );
    const clear = hookEvent('SessionStart', { session_id: 'claude-2', source: 'clear' }, agent);
    writeFileSync(paths.spool, JSON.stringify(clear) + '\n');
    await waitFor(() => daemon.sessions.get(session.id).agentSessionId === 'claude-2');
  });

  it('applies no spooled event older than one that came over the socket', async () => {
    await restartDaemon(() => {}, { spoolDrainMs: 100 });
    const { session } = await startSession();
    const env = { sessionEnv: session.id };
    const at = Date.now();
    await client.request(
      'hooks.event',
      hookEvent('Stop', { session_id: 'claude-1' }, { ...env, at }),
    );
    const end = hookEvent('SessionEnd', { session_id: 'claude-1' }, { ...env, at: at - 1000 });
    const prompt = hookEvent('UserPromptSubmit', { session_id: 'claude-1', prompt: 'Fix it' }, env);
    writeFileSync(paths.spool, JSON.stringify(end) + '\n' + JSON.stringify(prompt) + '\n');
    await waitFor(() => daemon.sessions.get(session.id).state === 'working');
    expect(daemon.store.activityOf([session.id]).map((entry) => entry.text)).not.toContain('Ended');
  });

  it('brings an ended session back, and keeps its agent on a reopen, when Claude runs again', async () => {
    const { session, terminal } = await startSession();
    const env = { sessionEnv: session.id, ...agentChain(session.id) };
    await client.request('hooks.event', hookEvent('SessionStart', { session_id: 'claude-1' }, env));
    await client.request('hooks.event', hookEvent('SessionEnd', { session_id: 'claude-1' }, env));
    expect(daemon.sessions.get(session.id).state).toBe('ended');
    await client.request('sessions.reopen', { sessionId: session.id });
    expect(daemon.sessions.agentTerminal(session.id)!.id).toBe(terminal.id);
    expect(daemon.host.isAlive(terminal.id)).toBe(true);
    await client.request(
      'hooks.event',
      hookEvent('SessionStart', { session_id: 'claude-2', source: 'startup' }, env),
    );
    expect(daemon.sessions.get(session.id)).toMatchObject({
      state: 'idle',
      agentSessionId: 'claude-2',
    });
  });

  it('reattaches a restarted independent session on its next prompt after a slot opens', async () => {
    const { session } = await startSession();
    const origin = await daemon.sessions.create({ cwd: repo });
    daemon.store.updateSession(session.id, { independentOrigin: origin.id });
    const env = { sessionEnv: session.id, ...agentChain(session.id) };
    const send = (event: string, id: string) =>
      daemon.claude.handle(hookEvent(event, { session_id: id }, env));
    send('SessionStart', 'claude-1');
    send('SessionEnd', 'claude-1');
    for (let i = 0; i < 9; i++)
      daemon.store.insertSession(sessionRecord({ id: `other-${i}`, independentOrigin: origin.id }));
    const pending = daemon.sessions.create({ cwd: repo }, 'agent', { siblingOf: origin.id });
    send('SessionStart', 'claude-2');
    const replacement = await pending;
    expect(daemon.sessions.get(session.id)).toMatchObject({
      state: 'ended',
      agentSessionId: 'claude-1',
    });
    const transcript = join(home, 'new.jsonl');
    daemon.claude.handle(
      hookEvent('SessionStart', { session_id: 'claude-2', transcript_path: transcript }, env),
    );
    send('UserPromptSubmit', 'claude-2');
    expect(daemon.sessions.get(session.id).state).toBe('ended');
    expect(daemon.store.activityOf([session.id]).map((entry) => entry.text)).toContainEqual(
      expect.stringMatching(/independent session limit.*prompt/i),
    );
    await daemon.sessions.stop(replacement.id);
    send('UserPromptSubmit', 'unrelated');
    daemon.claude.handle(
      hookEvent(
        'UserPromptSubmit',
        { session_id: 'claude-2' },
        {
          ...env,
          ancestors: env.ancestors.map((pid, index) => (index === 1 ? pid + 1 : pid)),
        },
      ),
    );
    expect(daemon.sessions.get(session.id).state).toBe('ended');
    send('UserPromptSubmit', 'claude-2');
    expect(daemon.sessions.get(session.id)).toMatchObject({
      state: 'working',
      agentSessionId: 'claude-2',
      transcriptPath: transcript,
    });
    expect(daemon.store.liveIndependentCount(origin.id)).toBe(10);
  });

  it('reconnects an independent session from a fresh queued prompt after a slot opens', async () => {
    await restartDaemon(() => {}, { spoolDrainMs: 100 });
    const { session } = await startSession();
    const env = { sessionEnv: session.id, ...agentChain(session.id) };
    daemon.store.updateSession(session.id, { independentOrigin: 'original' });
    daemon.claude.handle(hookEvent('SessionStart', { session_id: 'first' }, env));
    daemon.claude.handle(hookEvent('SessionEnd', { session_id: 'first' }, env));
    for (let i = 0; i < 10; i++)
      daemon.store.insertSession(
        sessionRecord({ id: `other-${i}`, independentOrigin: 'original' }),
      );
    const restart = hookEvent('SessionStart', { session_id: 'second' }, env);
    daemon.claude.handle(restart);
    const prompt = hookEvent('UserPromptSubmit', { session_id: 'second', prompt: 'Continue' }, env);
    daemon.claude.handle(prompt, true);
    expect(daemon.sessions.get(session.id).state).toBe('ended');
    daemon.store.updateSession('other-0', { state: 'ended' });
    daemon.claude.handle({ ...prompt, at: restart.at - 1 }, true);
    expect(daemon.sessions.get(session.id).state).toBe('ended');
    writeFileSync(paths.spool, JSON.stringify({ ...prompt, at: Date.now() }) + '\n');
    await waitFor(() => !existsSync(paths.spool));
    expect(daemon.sessions.get(session.id).state).toBe('working');
    expect(daemon.sessions.get(session.id).agentSessionId).toBe('second');
    expect(daemon.store.liveIndependentCount('original')).toBe(10);
  });

  it('remembers a fresh queued restart of an independent session at capacity', async () => {
    const { session } = await startSession();
    const env = { sessionEnv: session.id, ...agentChain(session.id) };
    daemon.store.updateSession(session.id, {
      state: 'ended',
      independentOrigin: 'tree',
      agentSessionId: 'original',
    });
    for (let i = 0; i < 10; i++)
      daemon.store.insertSession(sessionRecord({ id: `other-${i}`, independentOrigin: 'tree' }));
    const start = hookEvent('SessionStart', { session_id: 'next' }, env);
    const notices = () =>
      daemon.store.activityOf([session.id]).filter((a) => /limit is full/.test(a.text));
    daemon.claude.handle({ ...start, at: 1 }, true);
    daemon.claude.handle(
      { ...start, ancestors: env.ancestors.map((pid, i) => (i === 1 ? 2 ** 22 + 5 : pid)) },
      true,
    );
    expect(notices()).toHaveLength(0);
    daemon.claude.handle(start, true);
    expect(notices()).toHaveLength(1);
    expect(daemon.sessions.get(session.id).state).toBe('ended');
    daemon.store.updateSession('other-0', { state: 'ended' });
    daemon.claude.handle(
      hookEvent('UserPromptSubmit', { session_id: 'next', prompt: 'Continue' }, env),
      true,
    );
    expect(daemon.sessions.get(session.id)).toMatchObject({
      state: 'working',
      agentSessionId: 'next',
    });
    expect(daemon.store.liveIndependentCount('tree')).toBe(10);
  });

  it('links only verified late results from before a denied independent restart', async () => {
    const { session } = await startSession();
    const restarted = { sessionEnv: session.id, ...agentChain(session.id) };
    const env = {
      ...restarted,
      ancestors: restarted.ancestors.map((pid, i) => (i === 1 ? 2 ** 22 + 5 : pid)),
    };
    daemon.store.updateSession(session.id, { independentOrigin: 'tree' });
    const at = Date.now();
    daemon.claude.handle(hookEvent('SessionStart', { session_id: 'first' }, { ...env, at }));
    daemon.claude.handle(hookEvent('SessionEnd', { session_id: 'first' }, { ...env, at: at + 2 }));
    for (let i = 0; i < 10; i++)
      daemon.store.insertSession(sessionRecord({ id: `other-${i}`, independentOrigin: 'tree' }));
    daemon.claude.handle(
      hookEvent('SessionStart', { session_id: 'second' }, { ...restarted, at: at + 3 }),
    );
    const url = 'https://github.com/acme/app/pull/7';
    const result = (id: string, time: number, ancestors = env.ancestors) =>
      daemon.claude.handle(
        hookEvent(
          'PostToolUse',
          {
            session_id: id,
            tool_name: 'Bash',
            tool_input: { command: 'gh pr create --fill' },
            tool_response: { stdout: url },
          },
          { ...env, ancestors, at: time },
        ),
        true,
      );
    result('second', at + 1);
    result('first', at + 4);
    result('first', at + 1, restarted.ancestors);
    expect(daemon.store.artifactsOf([session.id])).toEqual([]);
    result('first', at + 1);
    expect(daemon.store.artifactsOf([session.id])).toMatchObject([{ kind: 'pr', url }]);
    expect(daemon.sessions.get(session.id)).toMatchObject({
      state: 'ended',
      agentSessionId: 'first',
    });
  });

  it('keeps a queued PR link from an ended independent session at capacity', () => {
    const url = 'https://github.com/acme/app/pull/7';
    const done = { delivered: [], leftOut: [], summary: 'Complete', at: 30, clearedAt: null };
    daemon.store.insertSession(
      sessionRecord({
        id: 'previous',
        state: 'ended',
        endedAt: 40,
        agentSessionId: 'original',
        independentOrigin: 'tree',
        done,
      }),
    );
    for (let i = 0; i < 10; i++)
      daemon.store.insertSession(sessionRecord({ id: `other-${i}`, independentOrigin: 'tree' }));
    const result = (id: string) =>
      daemon.claude.handle(
        hookEvent(
          'PostToolUse',
          {
            session_id: id,
            tool_name: 'Bash',
            tool_input: { command: 'gh pr create --fill' },
            tool_response: { stdout: url },
          },
          { sessionEnv: 'previous', at: 20 },
        ),
        true,
        true,
      );
    result('unrelated');
    expect(daemon.store.artifactsOf(['previous'])).toEqual([]);
    result('original');
    expect(daemon.store.artifactsOf(['previous'])).toMatchObject([{ kind: 'pr', url }]);
    expect(daemon.sessions.get('previous')).toMatchObject({ state: 'ended', endedAt: 40, done });
    expect(daemon.store.liveIndependentCount('tree')).toBe(10);
  });

  it('releases the independent session slot when terminal startup fails on create or reopen', async () => {
    const origin = await daemon.sessions.create({ cwd: repo });
    const spawn = vi.spyOn(daemon.host, 'spawn').mockImplementationOnce(() => {
      throw new Error('terminal allocation failed');
    });
    await expect(
      daemon.sessions.create({ cwd: repo }, 'agent', { siblingOf: origin.id }),
    ).rejects.toThrow('terminal allocation failed');
    const failed = daemon.store.listSessions().find((s) => s.independentOrigin === origin.id)!;
    expect(failed.state).toBe('ended');
    expect(daemon.sessions.agentTerminal(failed.id)).toBeNull();
    expect(daemon.store.liveIndependentCount(origin.id)).toBe(0);

    daemon.store.updateSession(failed.id, { state: 'idle', needsReopen: true });
    vi.spyOn(daemon.host, 'waitForOutput').mockRejectedValueOnce(new Error('shell failed'));
    await expect(daemon.sessions.reopen(failed.id)).rejects.toThrow('shell failed');
    expect(daemon.host.isAlive(spawn.mock.calls.at(-1)![0].id)).toBe(false);
    expect(daemon.sessions.get(failed.id)).toMatchObject({ state: 'ended', needsReopen: true });
    expect(daemon.sessions.agentTerminal(failed.id)).toBeNull();
    expect(daemon.store.liveIndependentCount(origin.id)).toBe(0);
    await daemon.sessions.reopen(failed.id);
    expect(daemon.sessions.agentTerminal(failed.id)).not.toBeNull();
    expect(daemon.store.liveIndependentCount(origin.id)).toBe(1);
  });

  it('leaves no ended session of an owner launch whose terminal fails to open', async () => {
    const project = daemon.projects.create({ name: 'Export' });
    vi.spyOn(daemon.host, 'spawn').mockImplementationOnce(() => {
      throw new Error('terminal allocation failed');
    });
    const start = { cwd: repo, projectId: project.id, startId: 'start:a' };
    await expect(client.request('sessions.create', start)).rejects.toMatchObject({
      message: 'terminal allocation failed',
      code: 'launch_failed',
    });
    const [failed, ...others] = await client.request('sessions.list', {});
    expect(others).toEqual([]);
    expect(failed).toMatchObject({ state: 'archived' });
    expect(failed).not.toHaveProperty('startId');
    const { id } = await client.request('sessions.create', start);
    const shown = (await client.request('sessions.list', {})).filter(
      ({ state }) => state !== 'archived',
    );
    expect(shown.map((session) => session.id)).toEqual([id]);
  });

  it('releases the process handles of an owner launch whose terminal fails to open', async () => {
    const close = vi.spyOn(sessionPrograms.ProcessFamily.prototype, 'close');
    vi.spyOn(daemon.host, 'spawn').mockImplementationOnce(() => {
      throw new Error('terminal allocation failed');
    });
    await expect(client.request('sessions.create', { cwd: repo })).rejects.toThrow(
      'terminal allocation failed',
    );
    expect(close).toHaveBeenCalledOnce();
  });

  it('reports the launch failure also when the failed session cannot be archived', async () => {
    vi.spyOn(daemon.host, 'spawn').mockImplementationOnce(() => {
      throw new Error('terminal allocation failed');
    });
    vi.spyOn(
      daemon.sessions as unknown as { archiveNow: () => Promise<void> },
      'archiveNow',
    ).mockRejectedValueOnce(new Error('archive failed'));
    await expect(client.request('sessions.create', { cwd: repo })).rejects.toThrow(
      'terminal allocation failed',
    );
    expect(await client.request('sessions.list', {})).toMatchObject([{ state: 'ended' }]);
  });

  it('keeps the ended session of a child that an agent failed to launch', async () => {
    const parent = await daemon.sessions.create({ cwd: repo });
    vi.spyOn(daemon.host, 'spawn').mockImplementationOnce(() => {
      throw new Error('terminal allocation failed');
    });
    await expect(
      daemon.sessions.create({ cwd: repo, parentId: parent.id }, 'agent'),
    ).rejects.toThrow('terminal allocation failed');
    expect(daemon.store.childrenOf(parent.id)).toMatchObject([{ state: 'ended' }]);
  });

  it('reserves an independent session slot before closing the agent shell on reopen', async () => {
    const { session, terminal } = await startSession();
    const origin = await daemon.sessions.create({ cwd: repo });
    daemon.store.updateSession(session.id, { independentOrigin: origin.id, state: 'ended' });
    vi.spyOn(daemon.sessions, 'agentProcessRunning').mockReturnValue(false);
    for (let i = 0; i < 10; i++)
      daemon.store.insertSession(sessionRecord({ id: `other-${i}`, independentOrigin: origin.id }));
    const kill = vi.spyOn(daemon.host, 'kill');
    await expect(daemon.sessions.reopen(session.id)).rejects.toThrow(/10 independent/);
    expect(kill).not.toHaveBeenCalledWith(terminal.id);
    expect(daemon.host.isAlive(terminal.id)).toBe(true);
    daemon.store.updateSession('other-0', { state: 'ended' });
    const wait = daemon.host.waitForExit.bind(daemon.host);
    vi.spyOn(daemon.host, 'waitForExit').mockImplementationOnce(async (id, timeout) => {
      await expect(
        daemon.sessions.create({ cwd: repo }, 'agent', { siblingOf: origin.id }),
      ).rejects.toThrow(/10 independent/);
      return wait(id, timeout);
    });
    await daemon.sessions.reopen(session.id);
    expect(daemon.store.liveIndependentCount(origin.id)).toBe(10);
    await daemon.sessions.stop(session.id);
    await expect(daemon.sessions.reopen(session.id)).resolves.toMatchObject({ id: session.id });
  });

  it('holds a live independent session slot through SessionEnd during reopen', async () => {
    const { session } = await startSession();
    const origin = await daemon.sessions.create({ cwd: repo });
    const env = { sessionEnv: session.id, ...agentChain(session.id) };
    daemon.claude.handle(hookEvent('SessionStart', { session_id: 'original' }, env));
    daemon.store.updateSession(session.id, { independentOrigin: origin.id });
    for (let i = 0; i < 8; i++)
      daemon.store.insertSession(sessionRecord({ id: `other-${i}`, independentOrigin: origin.id }));
    vi.spyOn(daemon.sessions, 'agentProcessRunning').mockReturnValue(false);
    const wait = daemon.host.waitForExit.bind(daemon.host);
    vi.spyOn(daemon.host, 'waitForExit').mockImplementationOnce(async (id, timeout) => {
      expect(daemon.sessions.hasIndependentSlot(origin.id)).toBe(true);
      daemon.claude.handle(hookEvent('SessionEnd', { session_id: 'original' }, env));
      expect(daemon.sessions.get(session.id).state).toBe('ended');
      await daemon.sessions.create({ cwd: repo }, 'agent', { siblingOf: origin.id });
      await expect(
        daemon.sessions.create({ cwd: repo }, 'agent', { siblingOf: origin.id }),
      ).rejects.toThrow(/10 independent/);
      return wait(id, timeout);
    });
    await daemon.sessions.reopen(session.id);
    expect(daemon.store.liveIndependentCount(origin.id)).toBe(10);
    await daemon.sessions.stop(session.id);
    expect(daemon.sessions.hasIndependentSlot(origin.id)).toBe(true);
  });

  it('starts a new agent when a reopen finds only the shell of an agent that exited', async () => {
    const { session, terminal } = await startSession();
    await client.request('terminals.write', { terminalId: terminal.id, data: 'quit\r' });
    await waitFor(() => !daemon.sessions.agentRunning(session.id));
    await client.request('sessions.reopen', { sessionId: session.id });
    const [agent] = await client.request('terminals.list', { sessionId: session.id });
    expect(agent!.id).not.toBe(terminal.id);
    await waitFor(() => daemon.host.buffer(agent!.id).includes('fake agent ready'));
    expect(daemon.host.isAlive(terminal.id)).toBe(false);
  });

  it('refuses a child session of an archived parent, too deep or past the live limit', async () => {
    const top = await client.request('sessions.create', { cwd: repo });
    let parent = top.id;
    for (let level = 1; level <= 3; level++)
      parent = (await daemon.sessions.create({ cwd: repo, parentId: parent })).id;
    await expect(daemon.sessions.create({ cwd: repo, parentId: parent })).rejects.toThrow(
      /at most 3 levels below a top-level session/,
    );

    const busy = await client.request('sessions.create', { cwd: repo });
    for (let i = 0; i < 10; i++)
      daemon.store.insertSession(
        sessionRecord({ id: `child-${i}`, parentId: busy.id, state: i === 0 ? 'ended' : 'idle' }),
      );
    daemon.store.insertSession(sessionRecord({ id: 'child-10', parentId: busy.id }));
    await expect(daemon.sessions.create({ cwd: repo, parentId: busy.id })).rejects.toThrow(
      /at most 10 child sessions/,
    );

    await client.request('sessions.archive', {
      sessionId: top.id,
      running: 'archive',
    });
    await expect(daemon.sessions.create({ cwd: repo, parentId: top.id })).rejects.toThrow(
      /archived/,
    );
  });
});
