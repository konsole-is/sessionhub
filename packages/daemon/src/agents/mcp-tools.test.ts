import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultConfig } from '@sessionhub/protocol';
import { memoryStore, quietNotifier, sessionRecord } from '../../test/helpers.ts';
import { ChangesService } from '../changes/changes-service.ts';
import { GithubService } from '../github/github-service.ts';
import { TerminalHost } from '../pty/terminal-host.ts';
import { SessionService } from '../sessions/session-service.ts';
import { ThreadService } from '../sessions/thread-service.ts';
import { McpTools } from './mcp-tools.ts';

function setup() {
  const store = memoryStore();
  const notifier = quietNotifier();
  const config = () => defaultConfig();
  const sessions = new SessionService({ store, host: new TerminalHost(), notifier, config });
  const github = new GithubService({ store, notifier, config, graphql: async () => ({}) });
  const threads = new ThreadService({ store, sessions, github, notifier });
  const tools = new McpTools({
    store,
    sessions,
    threads,
    changes: new ChangesService(store),
    notifier,
  });
  return { store, tools };
}

describe('McpTools.resolveCaller', () => {
  it('prefers the session named in the environment', () => {
    const { store, tools } = setup();
    store.insertSession(sessionRecord({ id: 'a', ancestors: [77] }));
    store.insertSession(sessionRecord({ id: 'b' }));
    expect(tools.resolveCaller({ sessionEnv: 'b', parentPid: 77 }).id).toBe('b');
  });

  it('finds an outside session by the agent process that started the MCP server', () => {
    const { store, tools } = setup();
    store.insertSession(sessionRecord({ id: 'a', ancestors: [10, 1] }));
    store.insertSession(sessionRecord({ id: 'b', ancestors: [77, 10] }));
    expect(tools.resolveCaller({ sessionEnv: null, parentPid: 77 }).id).toBe('b');
  });

  it('explains that the session is not known yet when nothing matches', () => {
    const { tools } = setup();
    expect(() => tools.resolveCaller({ sessionEnv: null, parentPid: 5 })).toThrow(
      /does not know this session yet/,
    );
  });
});

describe('McpTools.call', () => {
  const caller = { sessionEnv: 'a', parentPid: 0 };

  it('refuses an unknown tool', async () => {
    const { store, tools } = setup();
    store.insertSession(sessionRecord({ id: 'a' }));
    await expect(tools.call(caller, 'drop_tables', {})).rejects.toMatchObject({ code: 'invalid' });
  });

  it('lists an artifact once, however often the agent adds it', async () => {
    const { store, tools } = setup();
    store.insertSession(sessionRecord({ id: 'a' }));
    const args = { kind: 'pr', title: 'app #7', url: 'https://github.com/acme/app/pull/7' };
    expect(await tools.call(caller, 'add_artifact', args)).toBe('Artifact added.');
    expect(await tools.call(caller, 'add_artifact', args)).toBe('The artifact was already listed.');
    expect(store.artifactsOf(['a'])).toHaveLength(1);
  });

  it('records the agent reply on a comment and resolves it when asked', async () => {
    const { store, tools } = setup();
    store.insertSession(sessionRecord({ id: 'a' }));
    const threadId = store.createThread({
      sessionId: 'a',
      root: '/r',
      path: 'a.go',
      fromLine: 1,
      toLine: 1,
    });
    await tools.call(caller, 'reply_to_comment', {
      comment_id: threadId,
      text: 'Done.',
      resolved: true,
    });
    expect(store.getThread(threadId)).toMatchObject({
      resolved: true,
      messages: [{ author: 'agent', authorName: 'Claude', body: 'Done.' }],
    });
  });

  it('refuses a reply to a comment of another session', async () => {
    const { store, tools } = setup();
    store.insertSession(sessionRecord({ id: 'a' }));
    store.insertSession(sessionRecord({ id: 'b' }));
    const threadId = store.createThread({
      sessionId: 'b',
      root: '/r',
      path: 'a.go',
      fromLine: 1,
      toLine: 1,
    });
    await expect(
      tools.call(caller, 'reply_to_comment', { comment_id: threadId, text: 'Done.' }),
    ).rejects.toThrow(/another session/);
  });

  it('reads a coverage report relative to the repository root', async () => {
    const { store, tools } = setup();
    const root = mkdtempSync(join(tmpdir(), 'sessionhub-cov-'));
    writeFileSync(join(root, 'a.ts'), 'x');
    writeFileSync(join(root, 'lcov.info'), 'SF:a.ts\nDA:1,1\nend_of_record\n');
    store.insertSession(sessionRecord({ id: 'a', cwd: root }));
    expect(await tools.call(caller, 'report_coverage', { root, path: 'lcov.info' })).toBe(
      'Read a lcov report with 1 files.',
    );
    expect(store.latestCoverage('a', root)?.lines).toEqual({ 'a.ts': { ran: [1], missed: [] } });
  });

  it('adds another folder to the session once', async () => {
    const { store, tools } = setup();
    store.insertSession(sessionRecord({ id: 'a', cwd: '/home/me/app' }));
    await tools.call(caller, 'declare_workspace', { path: '../charts' });
    await tools.call(caller, 'declare_workspace', { path: '../charts' });
    expect(store.getSession('a')!.workspaces).toEqual(['/home/me/charts']);
  });
});
