import { execFileSync } from 'node:child_process';
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { gitRepo, saveLogOnFailure, startScriptSession, startTestDaemon } from './harness.ts';

it('reviews a leftover worktree and removes only its folder after the owner saves a draft', async ({
  task,
}) => {
  const daemon = await startTestDaemon();
  try {
    const { client } = daemon;
    const cwd = gitRepo(daemon, 'widgets');
    const config = await client.request('config.get', {});
    await client.request('config.set', {
      config: { ...config, worktrees: { ...config.worktrees, startSessionsInWorktree: true } },
    });
    const session = await startScriptSession(daemon, { cwd });
    expect(session.cwd).not.toBe(cwd);
    const draft = join(session.cwd, 'draft');
    writeFileSync(draft, 'local');
    await client.request('sessions.archive', { sessionId: session.id, running: 'archive' });
    const [target] = await client.request('worktrees.archived', {});
    expect(target).toEqual({ sessionId: session.id, path: session.cwd });
    const check = () => client.request('worktrees.checkArchived', { sessionId: session.id });
    expect((await check()).eligible).toBe(false);
    unlinkSync(draft);
    const selection = await check();
    expect(selection.eligible).toBe(true);
    expect((await client.request('worktrees.removeArchived', { selection })).removed).toBe(true);
    expect(existsSync(session.cwd)).toBe(false);
    expect(await client.request('worktrees.archived', {})).toEqual([]);
    const head = execFileSync('git', ['rev-parse', '--verify', 'refs/heads/' + selection.branch], {
      cwd,
      env: daemon.env,
      encoding: 'utf8',
    });
    expect(head.trim()).toBe(selection.head);
  } finally {
    saveLogOnFailure(daemon, task);
    await daemon.stop();
  }
});
