import { expect, it } from 'vitest';
import {
  agentScript,
  gitRepo,
  saveLogOnFailure,
  startScriptSession,
  startTestDaemon,
} from './harness.ts';

it('keeps only independent work running when the owner archives the original tree', async ({
  task,
}) => {
  const daemon = await startTestDaemon();
  try {
    const { client } = daemon;
    const cwd = gitRepo(daemon, 'widgets');
    const parent = await startScriptSession(daemon, { cwd });
    const child = await client.request('sessions.create', { cwd, parentId: parent.id });
    const agent = await agentScript(daemon, child.id);
    try {
      await agent.call('spawn_sibling_session', {
        cwd: '.',
        placement: 'parent',
        title: 'Guide',
        prompt: 'Write the guide',
      });
      await agent.call('spawn_sibling_session', {
        cwd: '.',
        placement: 'root',
        title: 'Search',
        prompt: 'Improve search',
      });
    } finally {
      await agent.close();
    }
    const before = await client.request('sessions.list', {});
    expect(before.find((s) => s.title === 'Guide')?.parentId).toBe(parent.id);
    const independent = before.find((s) => s.title === 'Search')!;
    expect(independent.parentId).toBeNull();
    await client.request('sessions.archive', { sessionId: parent.id, running: 'archive' });
    const after = await client.request('sessions.list', {});
    expect(
      after.filter((s) => s.state !== 'archived' && s.state !== 'ended').map((s) => s.id),
    ).toEqual([independent.id]);
  } finally {
    saveLogOnFailure(daemon, task);
    await daemon.stop();
  }
});
