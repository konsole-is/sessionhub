import {
  existsSync,
  mkdirSync,
  readdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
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
import { timeouts, waitTimeout } from '../../../test/timeouts.ts';
import { prepareMcpLaunch } from '../src/agents/mcp-launch.ts';
import { Daemon } from '../src/daemon.ts';
import { installCodex } from '../src/install/codex-install.ts';
import { fakeAgentCommand, testDaemonPaths } from './helpers.ts';
import { waitFor, waitForAgentArgs, waitForAgentOutput } from './review-daemon.ts';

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
      writeFileSync(
        file,
        [
          '#!/bin/sh',
          'umask 077',
          'printf \'%s\' "$SESSIONHUB_MCP_TOKEN" > "$SESSIONHUB_SESSION.token"',
          'exec ' + fakeAgentCommand + ' "$@"',
        ].join('\n') + '\n',
        { mode: 0o755 },
      );
      const command = shellQuote(slashed(file));
      return [
        name,
        { command, resume: command + (name === 'codex' ? ' resume {id}' : ' --resume {id}') },
      ];
    }),
  );
  writeFileSync(
    paths.config,
    JSON.stringify({
      agents,
      worktrees: { startSessionsInWorktree: false },
      hosts: { github: { enabled: false } },
    }),
  );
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

it('retries an unavailable Git Bash marker and refuses a different job', () => {
  const marker = join(home, 'shell.state');
  const launch = prepareMcpLaunch(
    {
      command: 'claude',
      shell: 'bash',
      env: { CLAUDE_CONFIG_DIR: claudeDir() },
      cli: { command: 'sessionhub', args: [] },
      url: 'http://127.0.0.1:1234/mcp',
      configDir: null,
      model: '',
      prompt: '',
      instructions: ' --append-system-prompt "instructions"',
    },
    'claude',
    join(home, 'launches'),
    'terminal',
    marker,
  )!;
  try {
    expect(launch.matches(null)).toBeNull();
    writeFileSync(marker, 'mcp');
    expect(launch.matches(null)).toBe(true);
    for (const other of ['busy', 'idle']) {
      writeFileSync(marker, other);
      expect(launch.matches(null)).toBe(false);
    }
  } finally {
    launch.remove();
  }
});

async function spawnedTerminal(id: string) {
  await waitFor(
    () => envs.has(daemon.sessions.agentTerminal(id)?.id ?? ''),
    undefined,
    () => 'the agent terminal to spawn',
  );
  return daemon.sessions.agentTerminal(id)!;
}

async function launched(id: string) {
  const terminal = await spawnedTerminal(id);
  const args = await waitForAgentArgs(() => daemon.host.buffer(terminal.id));
  const file = join(home, id + '.token');
  const token = existsSync(file) ? readFileSync(file, 'utf8') || undefined : undefined;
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

const clientBin = process.env.SESSIONHUB_MCP_CLIENTS;

function clientScript(agent: 'claude' | 'codex') {
  const executable = shellQuote(slashed(join(clientBin!, agent)));
  const claude = agent === 'claude';
  const args = claude
    ? '--print --input-format stream-json --output-format stream-json --verbose'
    : 'app-server';
  const init = claude
    ? [{ type: 'control_request', request_id: '1', request: { subtype: 'initialize' } }]
    : [
        {
          method: 'initialize',
          id: 1,
          params: { clientInfo: { name: 'sessionhub', version: '1' } },
        },
        { method: 'initialized', params: {} },
      ];
  const input = init.map((message) => shellQuote(JSON.stringify(message))).join(' ');
  return `#!/bin/sh
export CODEX_HOME=${shellQuote(slashed(codexDir()))} CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
export OPENAI_BASE_URL=http://127.0.0.1:1 ANTHROPIC_BASE_URL=http://127.0.0.1:1
echo client-started
{
  printf '%s\\n' ${input}
  while IFS= read -r line && [ -n "$line" ]; do printf '%s\\n' "$line"; done
} | ${executable} "$@" ${args} | while IFS= read -r response; do
  case "$response" in *report_status*) echo tools-ready ;; esac
done
`;
}

it.runIf(clientBin)(
  'revokes each foreground credential with real Claude Code and Codex clients',
  async () => {
    const lookup = vi.spyOn(daemon.sessions, 'mcpSession');
    const launch = async (agent: 'claude' | 'codex') => {
      writeFileSync(join(home, agent), clientScript(agent));
      const { id } = await rpc.request('sessions.create', { agent, cwd: home });
      const terminal = daemon.sessions.agentTerminal(id)!;
      await waitFor(() => daemon.host.buffer(terminal.id).includes('client-started'), 20000);
      let requestId = 1;
      await vi.waitFor(
        () => {
          if (daemon.host.buffer(terminal.id).includes('tools-ready')) return;
          const status =
            agent === 'claude'
              ? {
                  type: 'control_request',
                  request_id: String(++requestId),
                  request: { subtype: 'mcp_status' },
                }
              : { method: 'mcpServerStatus/list', id: ++requestId, params: {} };
          daemon.host.write(terminal.id, JSON.stringify(status) + '\r');
          throw new Error(agent + ' did not list the Sessionhub tools');
        },
        { timeout: 20000, interval: 500 },
      );
      const call = lookup.mock.settledResults.findIndex(
        (r) => r.type === 'fulfilled' && r.value === id,
      );
      expect(call, agent + ' did not authenticate').toBeGreaterThanOrEqual(0);
      return { id, token: lookup.mock.calls[call]![0], terminal };
    };
    const claude = await launch('claude');
    const codex = await launch('codex');
    expect(claude.token === codex.token).toBe(false);
    for (const job of [claude, codex]) {
      expect(await daemon.sessions.mcpSession(job.token)).toBe(job.id);
      daemon.host.write(job.terminal.id, '\r');
      await vi.waitFor(
        async () => {
          await daemon.sessions.refreshAgents();
          expect(daemon.sessions.agentRunning(job.id)).toBe(false);
        },
        { timeout: 10000 },
      );
      daemon.host.write(
        job.terminal.id,
        'test -z "$SESSIONHUB_MCP_TOKEN" && ' + fakeAgentCommand + '\r',
      );
      await waitFor(() => daemon.host.buffer(job.terminal.id).includes('fake agent ready'));
      await daemon.sessions.refreshAgents();
      expect(daemon.sessions.agentRunning(job.id)).toBe(true);
      expect(await daemon.sessions.mcpSession(job.token)).toBeNull();
    }
  },
  120000,
);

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

it.each(['direct', 'deferred'])('expires the credential on a %s SessionEnd', async (delivery) => {
  const { url, authorization, sessionId } = await hosted('claude');
  const hook = (event: string, session_id: string, reason?: string) =>
    rpc.request('hooks.event', {
      agent: 'claude',
      event,
      payload: { session_id, reason },
      sessionEnv: sessionId,
      configDir: null,
      ancestors: [process.pid, daemon.sessions.agentShellPid(sessionId)!],
      ancestorNames: ['claude', 'sh'],
      at: Date.now(),
    });
  await hook('SessionStart', 'first');
  await hook('SessionEnd', 'first', 'clear');
  expect(await post(url, { authorization })).toBe(200);
  if (delivery === 'deferred')
    vi.spyOn(daemon.sessions, 'stopScan').mockReturnValueOnce(Promise.resolve('skipped'));
  await hook('SessionEnd', 'first', 'prompt_input_exit');
  expect(daemon.sessions.get(sessionId).state).toBe('ended');
  await hook('SessionStart', 'second');
  expect(daemon.sessions.get(sessionId)).toMatchObject({ state: 'idle', agentSessionId: 'second' });
  expect(await post(url, { authorization })).toBe(401);
});

it('refuses the old bearer in a later job even without an intervening hook or request', async () => {
  const { url, authorization, sessionId } = await hosted('codex');
  const terminal = daemon.sessions.agentTerminal(sessionId)!;
  daemon.host.write(terminal.id, 'quit\r');
  await vi.waitFor(
    async () => {
      await daemon.sessions.refreshAgents();
      expect(daemon.sessions.agentRunning(sessionId)).toBe(false);
    },
    { timeout: 5000 },
  );
  daemon.host.write(terminal.id, shellQuote(slashed(join(home, 'codex'))) + '\r');
  await waitFor(() => daemon.host.buffer(terminal.id).split('fake agent ready').length === 3);
  expect(await post(url, { authorization })).toBe(401);
  expect(readFileSync(join(home, sessionId + '.token'), 'utf8')).toBe('');
});

it('keeps bearer credentials out of the parent shell', async () => {
  const { sessionId } = await hosted('codex');
  const terminal = daemon.sessions.agentTerminal(sessionId)!;
  expect(envs.get(terminal.id)?.SESSIONHUB_MCP_TOKEN).toBeUndefined();
});

async function withProfile(profile: string) {
  rpc.close();
  await daemon.stop();
  writeFileSync(
    join(home, '.bashrc'),
    profile.replace('CONFIG_FILE', shellQuote(slashed(join(codexDir(), 'config.toml')))) + '\n',
  );
  await start({
    SHELL: '/bin/bash',
    ...(process.platform !== 'win32' && { PATH: home + ':' + process.env.PATH }),
  });
}

it.each([
  ['codex', 'export CODEX_HOME="$HOME/without-mcp"'],
  ['claude', 'export CLAUDE_CONFIG_DIR="$HOME/other"'],
  ['codex', 'export http_proxy=http://sensitive.example'],
  ['codex', 'rm -- CONFIG_FILE'],
  ['claude', 'export HTTPS_PROXY=http://sensitive.example'],
])(
  'respects %s shell startup with %s',
  // Allow the daemon restart and the shell to finish before Vitest cancels the launch wait.
  { timeout: timeouts.testTimeout ?? 2 * waitTimeout },
  async (agent, profile) => {
    await withProfile(profile);
    // Record exactly what the shell passed, without starting Node or printing the credential.
    writeFileSync(
      join(home, agent),
      `#!/bin/sh
umask 077
printf '%s\\000' "\${SESSIONHUB_MCP_TOKEN:+present}" "$@" > "$SESSIONHUB_SESSION.launch" || exit 1
echo 'launch recorded'
`,
    );
    const session = await rpc.request('sessions.create', {
      agent,
      cwd: home,
      prompt: 'Build this.',
    });
    const terminal = await spawnedTerminal(session.id);
    await waitForAgentOutput(() => daemon.host.buffer(terminal.id), 'launch recorded');
    const record = readFileSync(join(home, session.id + '.launch'), 'utf8');
    const [credential, ...args] = record.split('\0').slice(0, -1);
    expect(credential).toBe('');
    expect(args).not.toContain('--mcp-config');
    expect(args).not.toContain('-c');
    expect(args.join(' ')).toContain('Build this.');
    expect(record).not.toContain('sensitive.example');
    expect(daemon.host.buffer(terminal.id)).not.toContain('sensitive.example');
  },
);

it.runIf(process.platform !== 'win32').each([
  ['function', 'codex() { CODEX_HOME="$HOME/other" "$HOME/codex" --custom "$@"; }'],
  ['alias', `alias codex='CODEX_HOME="$HOME/other" "$HOME/codex" --custom'`],
])('preserves a shell %s that chooses another Codex home', async (_name, profile) => {
  await withProfile(profile);
  const config = await rpc.request('config.get', {});
  await rpc.request('config.set', {
    config: { ...config, agents: { codex: { command: 'codex', resume: null } } },
  });
  const session = await rpc.request('sessions.create', { agent: 'codex', cwd: home });
  const { token, args } = await launched(session.id);
  expect(args).toContain('--custom');
  expect(args).not.toContain('-c');
  expect(token).toBeUndefined();
});

it.runIf(process.platform !== 'win32')(
  'uses the shell PATH for plain commands without leaving credentials in the runtime folder',
  async () => {
    await withProfile('export PATH="$HOME:$PATH"');
    const config = await rpc.request('config.get', {});
    await rpc.request('config.set', {
      config: { ...config, agents: { codex: { command: 'codex', resume: null } } },
    });
    await hosted('codex');
    expect(
      readdirSync(paths.runtimeDir, { recursive: true }).filter((file) =>
        file.toString().endsWith('.mcp'),
      ),
    ).toEqual([]);
  },
);

it('cleans abandoned launch files on restart without removing unrelated files', async () => {
  rpc.close();
  await daemon.stop();
  const dir = join(paths.runtimeDir, 'shells');
  mkdirSync(dir, { recursive: true });
  const old = join(dir, '8433325e-2b12-4876-b840-f87df9f9e85a.mcp');
  const unrelated = join(dir, 'custom.mcp');
  writeFileSync(old, 'stale');
  writeFileSync(unrelated, 'keep');
  await start();
  expect(existsSync(old)).toBe(false);
  expect(readFileSync(unrelated, 'utf8')).toBe('keep');
});

it.runIf(process.platform !== 'win32')(
  'drops a failed launch file when the agent command exits before connecting',
  async () => {
    writeFileSync(join(home, 'codex'), '#!/bin/sh\necho launch-failed\nexit 1\n');
    const session = await rpc.request('sessions.create', { agent: 'codex', cwd: home });
    const terminal = daemon.sessions.agentTerminal(session.id)!;
    await waitFor(() => daemon.host.buffer(terminal.id).includes('launch-failed'));
    await vi.waitFor(() =>
      expect(existsSync(join(paths.runtimeDir, 'shells', terminal.id + '.mcp'))).toBe(false),
    );
  },
);

it.runIf(process.platform !== 'win32')(
  'does not trust a reused process group after a foreground exit',
  async () => {
    const { url, authorization, sessionId } = await hosted('codex');
    const terminal = daemon.sessions.agentTerminal(sessionId)!;
    const group = daemon.host.foregroundGroup(terminal.id);
    daemon.host.write(terminal.id, 'quit\r');
    await vi.waitFor(
      async () => {
        await daemon.sessions.refreshAgents();
        expect(daemon.sessions.agentRunning(sessionId)).toBe(false);
      },
      { timeout: 5000 },
    );
    daemon.host.write(terminal.id, 'echo foreground-$((2+2)); sleep 30\r');
    await waitFor(() => daemon.host.buffer(terminal.id).includes('foreground-4'));
    vi.spyOn(daemon.host, 'foregroundGroup').mockReturnValue(group);
    expect(await post(url, { authorization })).toBe(401);
  },
);

it.runIf(process.platform !== 'win32').each([
  ['codex', 'CODEX_HOME', '.codex'],
  ['claude', 'CLAUDE_CONFIG_DIR', 'profile'],
] as const)(
  'uses the shell home for the %s profile assignment',
  async (agent, variable, folder) => {
    const alternate = join(home, 'another home');
    mkdirSync(join(alternate, folder), { recursive: true });
    await withProfile('export HOME="$HOME/another home"');
    const config = await rpc.request('config.get', {});
    const program = config.agents[agent]!.command;
    const command = variable + '=~/' + folder + ' ' + program;
    await rpc.request('config.set', {
      config: { ...config, agents: { [agent]: { command, resume: null } } },
    });
    const script = join(home, agent);
    writeFileSync(
      script,
      readFileSync(script, 'utf8').replace('exec ', `echo profile="$${variable}"\nexec `),
    );
    const session = await rpc.request('sessions.create', { agent, cwd: home });
    const { terminal, token, args } = await launched(session.id);
    expect(daemon.host.buffer(terminal.id)).toContain('profile=' + join(alternate, folder));
    expect(token).toBeUndefined();
    expect(args).not.toContain(agent === 'codex' ? '-c' : '--mcp-config');
  },
);

it.runIf(process.platform !== 'win32').each(['claude', 'codex'])(
  'keeps %s on stdio when the interactive shell has job control disabled',
  async (agent) => {
    await withProfile('set +m');
    const session = await rpc.request('sessions.create', {
      agent,
      cwd: home,
      prompt: 'Build this.',
    });
    const { token, args } = await launched(session.id);
    expect(token).toBeUndefined();
    expect(args).not.toContain(agent === 'codex' ? '-c' : '--mcp-config');
    expect(args.join(' ')).toContain('Build this.');
  },
);

it.runIf(process.platform !== 'win32')(
  'shares MCP when the shell expands the assigned home to the installed Codex profile',
  async () => {
    await withProfile('');
    const config = await rpc.request('config.get', {});
    const command = 'CODEX_HOME=~/.codex ' + config.agents.codex!.command;
    await rpc.request('config.set', {
      config: { ...config, agents: { codex: { command, resume: null } } },
    });
    await hosted('codex');
  },
);

it.each(['codex', 'claude'])(
  'keeps stdio when the %s profile is replaced by an older custom file before launch',
  async (agent) => {
    const file =
      agent === 'codex' ? join(codexDir(), 'config.toml') : join(claudeDir(), '.claude.json');
    const original = readFileSync(file, 'utf8');
    const custom = original.replace(/(command(?:":| = ))"sessionhub"/, '$1"custom_mcp"');
    expect(custom).not.toBe(original);
    const saved = file + '.old';
    writeFileSync(saved, custom);
    utimesSync(saved, 1, 1);
    const write = daemon.host.write.bind(daemon.host);
    vi.spyOn(daemon.host, 'write').mockImplementationOnce((id, command) => {
      renameSync(saved, file);
      write(id, command);
    });
    const session = await rpc.request('sessions.create', { agent, cwd: home });
    const { token, args, terminal } = await launched(session.id);
    expect(token).toBeUndefined();
    expect(args).not.toContain(agent === 'codex' ? '-c' : '--mcp-config');
    expect(readFileSync(file, 'utf8')).toBe(custom);
    expect(daemon.host.buffer(terminal.id)).not.toContain('custom_mcp');
  },
);

it('shares MCP when only the profile modification time changes', async () => {
  const future = new Date(Date.now() + 60_000);
  utimesSync(join(codexDir(), 'config.toml'), future, future);
  await hosted('codex');
});

it.runIf(process.platform !== 'win32')(
  'denies an unreadable foreground group without revoking a live agent',
  async () => {
    const { url, authorization } = await hosted('codex');
    const group = vi.spyOn(daemon.host, 'foregroundGroup').mockReturnValue(null);
    expect(await post(url, { authorization })).toBe(401);
    group.mockRestore();
    expect(await post(url, { authorization })).toBe(200);
  },
);

it.runIf(process.platform !== 'win32')(
  'permanently revokes a credential on a confirmed change of foreground group',
  async () => {
    const { url, authorization, sessionId } = await hosted('codex');
    const shell = daemon.sessions.agentShellPid(sessionId)!;
    const group = vi.spyOn(daemon.host, 'foregroundGroup').mockReturnValue(shell);
    expect(await post(url, { authorization })).toBe(401);
    group.mockRestore();
    expect(await post(url, { authorization })).toBe(401);
  },
);
