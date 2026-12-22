import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { connectToDaemon, shellQuote } from '@sessionhub/protocol/node';
import type { RpcClient } from '@sessionhub/protocol';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { parse, stringify } from 'smol-toml';
import { slashed } from '../../../test/platform.ts';
import { Daemon } from '../src/daemon.ts';
import { installCodex } from '../src/install/codex-install.ts';
import { fakeAgentCommand, testDaemonPaths } from './helpers.ts';
import { waitFor, waitForAgentArgs } from './review-daemon.ts';

let home: string;
let paths: ReturnType<typeof testDaemonPaths>;
let daemon: Daemon;
let rpc: RpcClient;
const clients: Client[] = [];
const envs = new Map<string, Record<string, string>>();
const claudeDir = () => join(home, 'profile');
const codexDir = () => join(home, '.codex');

async function start(env: NodeJS.ProcessEnv = {}) {
  daemon = new Daemon({
    paths,
    pollHosts: false,
    env: {
      PATH: process.env.PATH,
      HOME: home,
      SHELL: '/bin/sh',
      CLAUDE_CONFIG_DIR: claudeDir(),
      SESSIONHUB_MCP_TOKEN: 'inherited',
      ...env,
    },
  });
  const spawn = daemon.host.spawn.bind(daemon.host);
  vi.spyOn(daemon.host, 'spawn').mockImplementation((options) => {
    envs.set(options.id, options.env);
    spawn(options);
  });
  await daemon.start();
  rpc = await connectToDaemon(paths, 2000);
}

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'sessionhub-mcp-'));
  paths = testDaemonPaths(home);
  mkdirSync(paths.configDir, { recursive: true });
  mkdirSync(claudeDir());
  writeFileSync(
    join(claudeDir(), '.claude.json'),
    JSON.stringify({
      mcpServers: { sessionhub: { type: 'stdio', command: 'sessionhub', args: ['mcp'], env: {} } },
    }),
  );
  installCodex(codexDir(), { command: 'sessionhub', args: [] }, home);
  const agents = Object.fromEntries(
    ['codex', 'claude'].map((name) => {
      const file = join(home, name);
      writeFileSync(file, '#!/bin/sh\nexec ' + fakeAgentCommand + ' "$@"\n', { mode: 0o755 });
      const command = shellQuote(slashed(file));
      return [
        name,
        { command, resume: command + (name === 'codex' ? ' resume {id}' : ' --resume {id}') },
      ];
    }),
  );
  writeFileSync(paths.config, JSON.stringify({ agents, hosts: { github: { enabled: false } } }));
  await start();
});

afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
  rpc.close();
  await daemon.stop();
  envs.clear();
  vi.restoreAllMocks();
  for (const path of [home, paths.runtimeDir])
    rmSync(path, { recursive: true, force: true, maxRetries: 10 });
});

async function launched(id: string) {
  await waitFor(() => envs.has(daemon.sessions.agentTerminal(id)?.id ?? ''));
  const terminal = daemon.sessions.agentTerminal(id)!;
  const args = await waitForAgentArgs(() => daemon.host.buffer(terminal.id));
  const token = envs.get(terminal.id)!.SESSIONHUB_MCP_TOKEN;
  return { args, token, terminal };
}

async function hosted(agent: 'codex' | 'claude', id?: string) {
  const sessionId =
    id ?? (await rpc.request('sessions.create', { agent, cwd: home, prompt: 'Build this.' })).id;
  const { args, token, terminal } = await launched(sessionId);
  expect(token).toMatch(/^[\w-]{32,}$/);
  expect(daemon.host.buffer(terminal.id)).not.toContain(token!);
  let url: string;
  if (agent === 'claude') {
    const server = JSON.parse(args[args.indexOf('--mcp-config') + 1]!).mcpServers.sessionhub;
    expect(server).toMatchObject({
      type: 'http',
      headers: { Authorization: 'Bearer ${SESSIONHUB_MCP_TOKEN}' },
    });
    expect(args).not.toContain('--strict-mcp-config');
    if (!id) expect(args).toContain('Build this.');
    url = server.url;
  } else {
    const overrides = args.filter((_, i) => args[i - 1] === '-c');
    const tables = parse(overrides.join('\n')).mcp_servers as Record<
      string,
      Record<string, unknown>
    >;
    expect(tables).toMatchObject({
      sessionhub: { enabled: false },
      sessionhub_hosted: {
        enabled: true,
        bearer_token_env_var: 'SESSIONHUB_MCP_TOKEN',
        tool_timeout_sec: 120,
      },
    });
    url = tables.sessionhub_hosted!.url as string;
    expect(args).toContain('--no-daemon');
  }
  expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
  const authorization = 'Bearer ' + token;
  const client = new Client({ name: agent, version: '1' });
  clients.push(client);
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { authorization } },
    }),
  );
  return { client, url, authorization, sessionId };
}

it('shares a loopback listener and routes concurrent calls by launch credential alone', async () => {
  const [claude, codex] = await Promise.all([hosted('claude'), hosted('codex')]);
  expect(claude.url).toBe(codex.url);
  expect(claude.authorization).not.toBe(codex.authorization);
  expect(claude.client.getInstructions()).toContain('reply_to_comment');
  expect((await codex.client.listTools()).tools.map((t) => t.name)).toContain('report_status');
  await Promise.all(
    [claude, codex].map(async ({ client, sessionId }, i) => {
      const summary = i ? 'Codex update' : 'Claude update';
      const result = await client.callTool({
        name: 'report_status',
        arguments: { summary, caller: { sessionEnv: i ? claude.sessionId : codex.sessionId } },
      });
      expect(result.isError).not.toBe(true);
      expect((await rpc.request('overview.get', { sessionId })).status?.summary).toBe(summary);
    }),
  );
  expect(
    (await codex.client.callTool({ name: 'end_turn', arguments: { waiting_for: 'answer' } }))
      .isError,
  ).toBe(true);
  const shell = await rpc.request('terminals.openShell', { sessionId: claude.sessionId });
  expect(envs.get(shell.id)?.SESSIONHUB_MCP_TOKEN).toBeUndefined();
});

it('applies an HTTP end_turn on the stop hook of its own session', async () => {
  const { sessionId, client } = await hosted('claude');
  const hook = (event: string, payload: Record<string, unknown>) =>
    rpc.request('hooks.event', {
      agent: 'claude',
      event,
      payload,
      sessionEnv: sessionId,
      configDir: null,
      ancestors: [],
      at: Date.now(),
    });
  await hook('UserPromptSubmit', { prompt: 'Ship' });
  await client.callTool({
    name: 'end_turn',
    arguments: { waiting_for: 'answer', question: 'Which branch?' },
  });
  await hook('Stop', { stop_hook_active: true });
  expect((await rpc.request('sessions.list', {}))[0]).toMatchObject({
    state: 'needs_you',
    attention: 'Which branch?',
  });
});

function post(url: string, headers: Record<string, string>) {
  return new Promise<number>((resolve, reject) => {
    const req = request(
      url,
      {
        method: 'POST',
        headers: {
          accept: 'application/json, text/event-stream',
          'content-type': 'application/json',
          ...headers,
        },
      },
      (res) => {
        res.resume();
        resolve(res.statusCode!);
      },
    );
    req.on('error', reject);
    req.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
  });
}

it('rejects invalid credentials, foreign hosts and origins, and other routes', async () => {
  const { url, authorization } = await hosted('claude');
  expect(await post(url, {})).toBe(401);
  expect(await post(url, { authorization: 'Bearer inherited' })).toBe(401);
  expect(await post(url, { authorization, host: 'remote.example' })).toBe(403);
  expect(await post(url, { authorization, origin: 'https://remote.example' })).toBe(403);
  expect(await post(url.replace('/mcp', '/daemon.stop'), { authorization })).toBe(404);
});

it('expires credentials at stop, reopen and daemon restart', async () => {
  const first = await hosted('codex');
  const sessionId = first.sessionId;
  await rpc.request('sessions.stop', { sessionId });
  expect(await post(first.url, { authorization: first.authorization })).toBe(401);
  daemon.store.updateSession(sessionId, { agentSessionId: 'native' });
  await rpc.request('sessions.reopen', { sessionId });
  const reopened = await hosted('codex', sessionId);
  expect(await post(reopened.url, { authorization: first.authorization })).toBe(401);
  rpc.close();
  await daemon.stop();
  await start();
  const resumed = await hosted('codex', sessionId);
  expect(await post(resumed.url, { authorization: reopened.authorization })).toBe(401);
  expect(await post(resumed.url, { authorization: resumed.authorization })).toBe(200);
});

it('keeps installed stdio when the launch cannot take an override safely', async () => {
  const config = await rpc.request('config.get', {});
  const command = config.agents.codex!.command;
  const claude = config.agents.claude!.command;
  await rpc.request('config.set', {
    config: {
      ...config,
      agents: {
        remote: { command: command + ' --remote ws://127.0.0.1:42', resume: null },
        other: { command: claude + ' --mcp-config other.json', resume: null },
        wrapper: { command: fakeAgentCommand, resume: null },
      },
    },
  });
  for (const agent of ['remote', 'other', 'wrapper']) {
    const session = await rpc.request('sessions.create', { agent, cwd: home });
    expect((await launched(session.id)).token, agent).toBeUndefined();
  }
});

it('leaves customized Codex profiles untouched', async () => {
  const file = join(codexDir(), 'config.toml');
  const custom = readFileSync(file, 'utf8').replace('command = "sessionhub"', 'command = "custom"');
  writeFileSync(file, custom);
  const session = await rpc.request('sessions.create', { agent: 'codex', cwd: home });
  expect((await launched(session.id)).token).toBeUndefined();
  expect(readFileSync(file, 'utf8')).toBe(custom);
});

it('keeps a legacy Codex profile on stdio until repair', async () => {
  const file = join(codexDir(), 'config.toml');
  const registered = parse(readFileSync(file, 'utf8')).mcp_servers as Record<string, unknown>;
  const legacy = stringify({ mcp_servers: { sessionhub: registered.sessionhub } });
  writeFileSync(file, legacy);
  const session = await rpc.request('sessions.create', { agent: 'codex', cwd: home });
  const { args, token } = await launched(session.id);
  expect(token).toBeUndefined();
  expect(args).not.toContain('-c');
  expect(readFileSync(file, 'utf8')).toBe(legacy);
});

it('refuses a credential after the foreground agent has exited even when its shell stays open', async () => {
  const { url, authorization, sessionId } = await hosted('claude');
  const terminal = daemon.sessions.agentTerminal(sessionId)!;
  daemon.host.write(terminal.id, 'quit\r');
  await vi.waitFor(
    async () => {
      await daemon.sessions.refreshAgents();
      expect(daemon.sessions.agentRunning(sessionId)).toBe(false);
    },
    { timeout: 5000 },
  );
  expect(await post(url, { authorization })).toBe(401);
});

it('does not pass the credential to a repository-local executable with the agent name', async () => {
  const config = await rpc.request('config.get', {});
  await rpc.request('config.set', {
    config: { ...config, agents: { local: { command: './claude', resume: null } } },
  });
  const session = await rpc.request('sessions.create', { agent: 'local', cwd: home });
  expect((await launched(session.id)).token).toBeUndefined();
});

it('keeps bearer credentials out of configured proxies', async () => {
  rpc.close();
  await daemon.stop();
  await start({ HTTP_PROXY: 'http://proxy.example' });
  const session = await rpc.request('sessions.create', { agent: 'codex', cwd: home });
  expect((await launched(session.id)).token).toBeUndefined();
});

it('does not expose socket methods to a valid MCP credential', async () => {
  const { url, authorization } = await hosted('claude');
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      authorization,
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'sessions.list', params: {} }),
  });
  expect(await response.json()).toMatchObject({ error: { code: -32601 } });
});
