import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RpcClient } from '@sessionhub/protocol';
import { connectToDaemon, resolvePaths } from '@sessionhub/protocol/node';
import { Daemon } from '../src/daemon.ts';

const fakeAgent = fileURLToPath(new URL('./fixtures/fake-agent.mjs', import.meta.url));

function waitFor(check: () => boolean, timeoutMs = 5000): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      if (check()) return resolve();
      if (Date.now() - started > timeoutMs) return reject(new Error('timed out'));
      setTimeout(tick, 25);
    };
    tick();
  });
}

function gitRepo(dir: string): void {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  writeFileSync(join(dir, 'restore.go'), 'package app\n\nfunc restore() {\n\treturn\n}\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
}

describe('daemon over its socket', () => {
  let home: string;
  let repo: string;
  let daemon: Daemon;
  let client: RpcClient;

  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), 'sessionhub-daemon-'));
    repo = join(home, 'repo');
    mkdirSync(repo);
    gitRepo(repo);
    const paths = resolvePaths({ HOME: home, SESSIONHUB_RUNTIME_DIR: join(home, 'run') });
    mkdirSync(paths.configDir, { recursive: true });
    writeFileSync(
      paths.config,
      JSON.stringify({
        agents: { fake: { command: `${process.execPath} ${fakeAgent}`, resume: null } },
        defaultAgent: 'fake',
        github: { enabled: false },
      }),
    );
    daemon = new Daemon({
      paths,
      env: { PATH: process.env.PATH, HOME: home, SHELL: '/bin/sh' },
      pollGithub: false,
    });
    await daemon.start();
    client = await connectToDaemon(paths.socket, 2000);
  });

  afterEach(async () => {
    client.close();
    await daemon.stop();
  });

  it('starts an agent in a terminal and streams its output to an attached client', async () => {
    const session = await client.request('sessions.create', { cwd: repo, title: 'Restore loop' });
    expect(session).toMatchObject({
      title: 'Restore loop',
      cwd: repo,
      agent: 'fake',
      outside: false,
    });

    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    let output = (await client.request('terminals.attach', { terminalId: terminal!.id })).buffer;
    client.on('terminal.data', ({ terminalId, data }) => {
      if (terminalId === terminal!.id) output += data;
    });
    await waitFor(() => output.includes('fake agent ready'));

    await client.request('terminals.write', { terminalId: terminal!.id, data: 'hello\r' });
    await waitFor(() => output.includes('got: hello'));
  });

  it('types a comment into the agent with a reference it can answer', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    let output = '';
    client.on('terminal.data', ({ data }) => (output += data));
    await client.request('terminals.attach', { terminalId: terminal!.id });
    await waitFor(() => daemon.host.buffer(terminal!.id).includes('fake agent ready'));

    const thread = await client.request('threads.create', {
      sessionId: session.id,
      root: repo,
      path: 'restore.go',
      fromLine: 3,
      toLine: 4,
      body: 'Return the error here.',
    });
    expect(thread.messages).toMatchObject([{ author: 'you', body: 'Return the error here.' }]);
    await waitFor(() =>
      output.includes(`got: [sessionhub comment ${thread.id} · restore.go lines 3-4]`),
    );
  });

  it('lets the agent report through MCP and shows it in the overview', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const caller = { sessionEnv: session.id, parentPid: 0 };
    const { text } = await client.request('mcp.call', {
      caller,
      tool: 'report_status',
      args: { summary: 'The restore loop works.', phases: [{ title: 'Restore', state: 'done' }] },
    });
    expect(text).toBe('Status recorded.');

    const overview = await client.request('overview.get', { sessionId: session.id });
    expect(overview.status).toMatchObject({
      summary: 'The restore loop works.',
      phases: [{ title: 'Restore', state: 'done' }],
    });
  });

  it('rejects MCP arguments that do not match the tool schema', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    await expect(
      client.request('mcp.call', {
        caller: { sessionEnv: session.id, parentPid: 0 },
        tool: 'report_status',
        args: {},
      }),
    ).rejects.toMatchObject({ code: 'invalid' });
  });

  it('groups changed files as the agent explained them, with unclaimed files first', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    writeFileSync(
      join(repo, 'restore.go'),
      'package app\n\nfunc restore() error {\n\treturn nil\n}\n',
    );
    writeFileSync(join(repo, 'notes.md'), '# Notes\n');
    await client.request('mcp.call', {
      caller: { sessionEnv: session.id, parentPid: 0 },
      tool: 'explain_changes',
      args: {
        changes: [
          {
            title: 'Return errors',
            summary: 'restore returns an error.',
            files: [{ path: 'restore.go', note: 'New signature.' }],
          },
        ],
      },
    });

    const view = await client.request('changes.get', { sessionId: session.id });
    const [workspace] = view.workspaces;
    expect(workspace).toMatchObject({ root: realpathSync(repo), isGit: true });
    expect(
      workspace!.changes.map((change) => [change.title, change.files.map((file) => file.path)]),
    ).toEqual([
      ['Not explained', ['notes.md']],
      ['Return errors', ['restore.go']],
    ]);
    expect(workspace!.changes[1]!.files[0]).toMatchObject({ note: 'New signature.' });
  });

  it('accepts a folder of the session by another name, through a symlink', async () => {
    const link = join(home, 'link');
    symlinkSync(repo, link);
    const session = await client.request('sessions.create', { cwd: link });
    const { content } = await client.request('files.read', {
      sessionId: session.id,
      root: link,
      path: 'restore.go',
    });
    expect(content).toContain('func restore()');
  });

  it('reads files only inside the folders of the session', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const { content } = await client.request('files.read', {
      sessionId: session.id,
      root: repo,
      path: 'restore.go',
    });
    expect(content).toContain('func restore()');
    await expect(
      client.request('files.read', { sessionId: session.id, root: home, path: 'repo/restore.go' }),
    ).rejects.toMatchObject({
      code: 'invalid',
    });
    await expect(
      client.request('files.read', { sessionId: session.id, root: repo, path: '../run/x' }),
    ).rejects.toMatchObject({
      code: 'invalid',
    });
  });

  it('registers a session started outside sessionhub from its hooks', async () => {
    await client.request('hooks.event', {
      agent: 'claude',
      event: 'SessionStart',
      payload: { session_id: 'abc', cwd: repo },
      sessionEnv: null,
      configDir: null,
      ancestors: [],
      at: Date.now(),
    });
    const sessions = await client.request('sessions.list', {});
    expect(sessions).toMatchObject([{ outside: true, cwd: repo, agentSessionId: 'abc' }]);
  });

  it('applies a change to the configuration file without a restart', async () => {
    const paths = resolvePaths({ HOME: home, SESSIONHUB_RUNTIME_DIR: join(home, 'run') });
    writeFileSync(
      paths.config,
      JSON.stringify({ editor: 'zed {file}:{line}', github: { enabled: false } }),
    );
    daemon.reloadConfig();
    expect((await client.request('config.get', {})).editor).toBe('zed {file}:{line}');
  });

  it('keeps the configuration when the file does not parse', async () => {
    const paths = resolvePaths({ HOME: home, SESSIONHUB_RUNTIME_DIR: join(home, 'run') });
    writeFileSync(paths.config, '{ not json');
    daemon.reloadConfig();
    expect((await client.request('config.get', {})).defaultAgent).toBe('fake');
  });

  it('answers an unknown method with an error instead of closing the connection', async () => {
    await expect(client.request('nope' as never, {} as never)).rejects.toMatchObject({
      code: 'unknown_method',
    });
    expect(await client.request('hello', { client: 'test' })).toMatchObject({ pid: process.pid });
  });
});
