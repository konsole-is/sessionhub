import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { reviewProposeMessage, reviewUpdateMessage, type RpcClient } from '@sessionhub/protocol';
import { connectToDaemon } from '@sessionhub/protocol/node';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { slashed } from '../../../../test/platform.ts';
import { waitTimeout } from '../../../../test/timeouts.ts';
import { FakeCodeHost, prRead } from '../../test/fake-code-host.ts';
import { RateLimitError } from '../hosts/code-host.ts';
import { GithubHost } from '../hosts/github/github-host.ts';
import { HostRegistry } from '../hosts/registry.ts';
import { writeProgram } from '../../test/fake-program.ts';
import { fakeAgentCommand, isAlive, reviewRecord, testDaemonPaths } from '../../test/helpers.ts';
import { waitFor, waitForAgentArgs } from '../../test/review-daemon.ts';
import { gitTestEnv, testRepo } from '../worktrees/test-repo.ts';
import * as geminiInbox from './gemini-inbox.ts';
import * as geminiExit from './gemini-exit.ts';
import { GeminiQueue } from './gemini-queue.ts';
import { labelled } from './message-label.ts';
import { geminiSettings, geminiStatusReport } from './gemini-status.ts';
import { transcriptEntries } from './transcript.ts';
import { TurnReports } from './turn-reports.ts';
import { Daemon } from '../daemon.ts';

let home: string;
let daemon: Daemon;
let host: FakeCodeHost;
let shellEnv: NodeJS.ProcessEnv;
let rpc: RpcClient;
let paths: ReturnType<typeof testDaemonPaths>;
const cli = slashed(fileURLToPath(new URL('../../../cli/bin/sessionhub.js', import.meta.url)));
const env = () => ({
  HOME: home,
  USERPROFILE: home,
  SESSIONHUB_RUNTIME_DIR: paths.runtimeDir,
  PATH: home + delimiter + process.env.PATH,
});
const settings = () => join(home, '.gemini', 'antigravity-cli', 'settings.json');
const cwd = () => join(home, 'work');
function spyNoteTool() {
  const spy = vi.spyOn(TurnReports.prototype, 'noteTool');
  onTestFinished(() => spy.mockRestore());
  return spy;
}

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'sh-agy-'));
  paths = testDaemonPaths(home);
  mkdirSync(paths.configDir, { recursive: true });
  mkdirSync(cwd());
  writeProgram(
    home,
    'agy',
    `
if [ "$1" = server ]; then printf 'Status: running\\nMode: local\\nVersion: 1.6.3\\nAuth: ok\\n'; exit; fi
if [ "$1" = --version ]; then echo 1.6.3; exit; fi
if [ "$2" = "--conversation" ] && [ "$4" = "--prompt-interactive" ]; then
  test -z "$SESSIONHUB_SESSION" || exit 1
  exec node -e 'require("node:fs").appendFileSync(process.env.HOME+"/"+process.argv[1]+".jsonl",JSON.stringify({type:"USER_INPUT",source:"USER_EXPLICIT",status:"DONE",content:"<USER_REQUEST>\\n"+process.argv[2]+"\\n</USER_REQUEST>"})+"\\n")' "$3" "$5"
fi
exec ${fakeAgentCommand} "$@"`,
  );
  writeFileSync(
    paths.config,
    JSON.stringify({
      agents: {
        gemini: {
          command: 'agy --server',
          resume: 'agy --server --conversation {id}',
          prompt: '--prompt-interactive {prompt}',
          model: '--model {model}',
        },
      },
      defaultAgent: 'gemini',
      agentInstructions: 'Act in this session.',
      hosts: { github: { enabled: false } },
    }),
  );
  host = new FakeCodeHost();
  host.login = null;
  shellEnv = { ...env(), SHELL: '/bin/sh' };
  await boot();
});

async function boot() {
  daemon = new Daemon({
    hosts: new HostRegistry([host]),
    paths,
    pollHosts: false,
    env: shellEnv,
    cliCommand: { command: slashed(process.execPath), args: [cli] },
  });
  await daemon.start();
  rpc = await connectToDaemon(paths, 2000);
}

afterEach(async () => {
  rpc.close();
  await daemon.stop();
  for (const path of [paths.runtimeDir, home])
    rmSync(path, { force: true, recursive: true, maxRetries: 10 });
});

async function start() {
  const { id } = await rpc.request('sessions.create', { cwd: cwd() });
  return waitForLaunch(id);
}

async function waitForLaunch(id: string) {
  const terminal = daemon.sessions.agentTerminal(id)!;
  const args = await waitForAgentArgs(() => daemon.host.buffer(terminal.id));
  expect(args).toContain('--settings');
  const { statusLine } = JSON.parse(args[args.indexOf('--settings') + 1]!);
  const rawStatus = (input: string, overrides = {}) =>
    new Promise<string>((done, fail) => {
      const child = spawn(statusLine.command, {
        shell: true,
        cwd: cwd(),
        env: { ...process.env, ...env(), SESSIONHUB_SESSION: id, ...overrides },
      });
      let output = '';
      child.stdout.on('data', (data) => {
        output += data;
      });
      child.once('error', fail);
      child.once('close', (code) =>
        code === 0 ? done(output) : fail(new Error('status exited ' + code)),
      );
      child.stdin.end(input);
    });
  const statusInput = (conversation_id: string, patch = {}) =>
    JSON.stringify({
      conversation_id,
      agent_state: 'idle',
      transcript_path: resolve(home, conversation_id + '.jsonl'),
      ...patch,
    });
  return {
    id,
    args,
    status: (conversationId: string, patch = {}) =>
      rpc.request('gemini.status', {
        sessionId: id,
        launchId: terminal.id,
        ...geminiStatusReport(statusInput(conversationId, patch), env().PATH),
      }),
    cliStatus: (conversationId: string, patch = {}) =>
      rawStatus(statusInput(conversationId, patch)),
    rawStatus,
    terminal,
    statusLine,
    session: () => daemon.store.getSession(id)!,
  };
}

const hook = (conversationId: string, event: string, patch = {}, at = Date.now()) =>
  rpc.request('hooks.event', {
    agent: 'gemini',
    event,
    sessionEnv: null,
    configDir: null,
    ancestors: [],
    at,
    payload: { hookEventName: event, conversationId, rootConversationId: conversationId, ...patch },
  });
const invoke = (id: string) =>
  hook(id, 'PreInvocation', { lastUserInput: 'Inspect this folder', invocationNum: 0 });
const stop = (id: string, patch = {}) =>
  hook(id, 'Stop', {
    fullyIdle: true,
    terminationReason: 'NO_TOOL_CALL',
    continuationActive: false,
    ...patch,
  });
const call = (id: string, tool: string, args: unknown) =>
  rpc.request('mcp.call', {
    caller: {
      sessionEnv: null,
      parentPid: 0,
      gemini: { rootConversationId: id, conversationId: id },
    },
    tool,
    args,
  });

it('routes each call from a shared MCP process to its own conversation in one folder', async () => {
  const a = await start();
  const b = await start();
  await a.status('a');
  await b.status('b');
  const client = new Client({ name: 'agy', version: '1' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [cli, 'mcp', '--agent', 'gemini'],
      env: { ...env(), SESSIONHUB_SESSION: a.id },
    }),
  );
  try {
    const report = (summary: string, conversation?: string, root = conversation) =>
      client.callTool({
        name: 'report_status',
        arguments: { summary },
        _meta: {
          'antigravity.google/root_conversation_id': root,
          'antigravity.google/conversation_id': conversation,
        },
      });
    expect((await report('Second', 'b')).isError).toBeFalsy();
    expect((await report('First', 'a')).isError).toBeFalsy();
    expect((await report('No ID')).isError).toBe(true);
    expect((await report('Child', 'child', 'a')).isError).toBe(true);
    expect(daemon.store.getStatus(a.id)?.summary).toBe('First');
    expect(daemon.store.getStatus(b.id)?.summary).toBe('Second');
  } finally {
    await client.close();
  }
});

it('binds Gemini to the launching daemon when the shell changes its runtime folder', async () => {
  const a = await start();
  await a.rawStatus('{"conversation_id":"a","agent_state":"idle"}', {
    SESSIONHUB_RUNTIME_DIR: join(home, 'elsewhere'),
    SESSIONHUB_STATE_DIR: join(home, 'other-state'),
  });
  expect(a.session().agentSessionId).toBe('a');
});

it('keeps the existing status command and passes its input through unchanged', async () => {
  mkdirSync(join(home, '.gemini', 'antigravity-cli'), { recursive: true });
  const original = JSON.stringify({
    statusLine: {
      type: 'command',
      command: 'node -e "process.stdin.pipe(process.stdout)"',
      stack_with_default: false,
    },
  });
  writeFileSync(settings(), original);
  const a = await start();
  expect(a.statusLine.stack_with_default).toBe(false);
  expect(JSON.parse(await a.cliStatus('a', { email: 'personal@example.com' })).email).toBe(
    'personal@example.com',
  );
  expect(a.session().agentSessionId).toBe('a');
  expect(daemon.sessions.geminiStatus(a.id)).not.toHaveProperty('email');
  expect(readFileSync(settings(), 'utf8')).toBe(original);
});

it('waits briefly for status and gives instructions once to the first confirmed invocation', async () => {
  const a = await start();
  const early = await delayRefresh(
    () => invoke('a'),
    () => a.status('a'),
  );
  expect(JSON.parse(early!.stdout).injectSteps[0].systemMessage.systemMessage).toContain(
    'Act in this session.',
  );
  expect(a.session().state).toBe('working');
  expect(await hook('a', 'PreInvocation', { invocationNum: 1 })).toBeNull();
  const noteTool = spyNoteTool();
  await hook('a', 'PreToolUse', { toolCall: { name: 'run_command', id: '1', args: {} } });
  expect(noteTool).toHaveBeenCalledWith(a.id, 'run_command', {});
  expect(daemon.store.activityOf([a.id]).some((row) => row.text.includes('run_command'))).toBe(
    false,
  );
  await hook('child', 'Stop', { rootConversationId: 'a', fullyIdle: true });
  expect(a.session().state).toBe('working');
});

it('waits for the first Gemini status while the foreground check is pending', async () => {
  const a = await start();
  let lookup: ReturnType<typeof daemon.sessions.gemini.waitFor> | undefined;
  await delayRefresh(
    () => a.status('a'),
    async () => {
      const foreground = daemon.host.refreshForeground();
      vi.mocked(daemon.sessions.refreshAgents).mockReturnValueOnce(foreground);
      lookup = daemon.sessions.gemini.waitFor('a', 'a');
      await foreground;
    },
  );
  expect((await lookup)?.sessionId).toBe(a.id);
});

it('rejects the old status command when Gemini reconnects to its saved conversation', async () => {
  if (process.platform === 'darwin') shellEnv.SHELL = '/bin/zsh';
  const first = await start();
  await first.cliStatus('original');
  expect(first.session().agentSessionId).toBe('original');

  await daemon.sessions.stop(first.id);
  await daemon.sessions.reopen(first.id);
  const resumed = await waitForLaunch(first.id);
  expect(resumed.terminal.id).not.toBe(first.terminal.id);
  expect(resumed.args).toContain('--conversation');
  expect(resumed.args[resumed.args.indexOf('--conversation') + 1]).toBe('original');

  const pending = { agent_state: 'tool_use', tool_confirmation_pending: true };
  await first.cliStatus('original', pending);
  expect(daemon.sessions.geminiStatus(first.id)).toBeUndefined();
  await resumed.cliStatus('original', pending);
  expect(resumed.session().attentionKind).toBe('permission');
  await first.cliStatus('original');
  expect(daemon.sessions.geminiStatus(first.id)?.toolConfirmationPending).toBe(true);
  expect(resumed.session().attentionKind).toBe('permission');

  await resumed.cliStatus('original');
  expect(resumed.session().attention).toBeNull();
  await call('original', 'report_status', { summary: 'Reconnected' });
  expect(daemon.store.getStatus(first.id)?.summary).toBe('Reconnected');
});

it('ignores stale launches, forks, unknown conversations and duplicate claims', async () => {
  const a = await start();
  await a.status('a');
  const b = await start();
  await b.status('b');
  await a.status('b');
  expect(daemon.sessions.geminiStatus(a.id)).toBeUndefined();
  expect(daemon.sessions.geminiStatus(b.id)).toBeUndefined();
  await expect(call('b', 'read_status', {})).rejects.toMatchObject({ code: 'unknown_session' });
  await a.status('fork');
  expect(a.session().agentSessionId).toBe('a');
  await expect(call('fork', 'read_status', {})).rejects.toMatchObject({ code: 'unknown_session' });
  await a.status('a');
  expect(daemon.sessions.geminiStatus(a.id)?.conversationId).toBe('a');
  await rpc.request('gemini.status', {
    sessionId: a.id,
    launchId: 'old',
    conversationId: 'fork',
    agentState: 'idle',
    taskCount: 0,
    toolConfirmationPending: false,
    transcriptPath: null,
    searchPath: '',
  });
  expect(daemon.sessions.geminiStatus(a.id)?.conversationId).toBe('a');
});

it.each(['working', 'permission', 'missed Stop'])(
  'shows idle after %s without waiting for a Stop hook',
  async (mode) => {
    const a = await start();
    await a.status('a');
    if (mode === 'missed Stop') await invoke('a');
    await a.status('a', {
      agent_state: 'working',
      tool_confirmation_pending: mode === 'permission',
    });
    expect(a.session().state).toBe(mode === 'permission' ? 'needs_you' : 'working');
    await a.status('a');
    expect(a.session()).toMatchObject({ state: 'idle', attention: null });
    expect((await daemon.sessions.restartStatus()).midTurn).toHaveLength(0);
    await a.status('a', { agent_state: 'working' });
    expect(a.session().state).toBe('working');
  },
);

it.each([
  ['subagent', { subagents: [{ status: 'running' }] }],
  ['background task', { task_count: 1 }],
] as const)('keeps the turn active while a %s runs for an idle parent', async (_, background) => {
  const a = await start();
  await a.status('a');
  await invoke('a');
  await call('a', 'end_turn', { waiting_for: 'external', waiting_on: 'the build' });
  await a.status('a');
  await stop('a', { fullyIdle: false });
  await a.status('a', background);
  const listed = await rpc.request('sessions.list', {});
  expect(listed.find((s) => s.id === a.id)?.state).toBe('working');

  await a.status('a', { agent_state: 'working' });
  await stop('a');
  expect(a.session()).toMatchObject({ state: 'waiting', attention: 'the build' });
});

it('shows work until the last Gemini subagent finishes, even without hooks', async () => {
  const a = await start();
  const subagents = [{ status: 'completed' }, { status: 'running' }];
  await a.cliStatus('a', { subagents });
  expect(a.session().state).toBe('working');
  await a.cliStatus('a', { subagents, tool_confirmation_pending: true });
  expect(a.session()).toMatchObject({ state: 'needs_you', attentionKind: 'permission' });
  await a.cliStatus('a', { subagents });
  expect(a.session()).toMatchObject({ state: 'working', attention: null });
  await a.cliStatus('a', { subagents: [{ status: 'completed' }] });
  expect(a.session().state).toBe('idle');
});

it.each([
  ['USER_CANCELED', 'before'],
  ['USER_CANCELED', 'after'],
  ['ERROR', 'before'],
  ['ERROR', 'after'],
])(
  'shows a surviving subagent and its permission request with %s reported %s the subagent',
  async (terminationReason, order) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    const subagents = [{ status: 'running' }];
    if (order === 'before') await stop('a', { terminationReason });
    await a.status('a', { subagents });
    if (order === 'after') await stop('a', { terminationReason, fullyIdle: false });
    expect(a.session().state).toBe('working');
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    await a.status('a', { subagents, tool_confirmation_pending: true });
    expect(a.session()).toMatchObject({ state: 'needs_you', attentionKind: 'permission' });
    await a.status('a', { subagents: [{ status: 'completed' }] });
    expect(a.session().state).toBe('idle');
  },
);

it.each([false, true])(
  'keeps a subagent permission prompt when only the parent stops (already shown %s)',
  async (shown) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    const subagents = [{ status: 'running' }];
    await a.status('a', { subagents, tool_confirmation_pending: shown });
    await delayRefresh(
      () => a.status('a', { subagents, tool_confirmation_pending: true }),
      () => stop('a', { terminationReason: 'USER_CANCELED', fullyIdle: false }),
    );
    expect(daemon.sessions.gemini.awaitsPermission(a.terminal.id)).toBe(true);
    expect(a.session()).toMatchObject({ state: 'needs_you', attentionKind: 'permission' });
    await a.status('a', { subagents });
    expect(a.session()).toMatchObject({ state: 'working', attention: null });
  },
);

it.each(['first after cancellation', 'none', 'before', 'during', 'pending'])(
  'ends surviving work only at the final Stop (status timing %s)',
  async (repeat) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await call('a', 'end_turn', { waiting_for: 'answer', question: 'Continue?' });
    const running = () => a.status('a', { subagents: [{ status: 'running' }] });
    if (repeat !== 'first after cancellation') await running();
    const canceledAt = Date.now();
    await hook('a', 'Stop', { terminationReason: 'USER_CANCELED', fullyIdle: false }, canceledAt);
    expect(a.session().state).toBe('working');
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    await hook('a', 'Stop', { fullyIdle: true }, canceledAt - 1);
    expect(a.session().state).toBe('working');
    const delayedAt = canceledAt + 1;
    const delayed = () => hook('a', 'Stop', { fullyIdle: true }, delayedAt);
    await waitFor(() => Date.now() > delayedAt);
    if (repeat === 'before' || repeat === 'first after cancellation') {
      await running();
      await delayed();
    } else if (repeat === 'during') await delayRefresh(delayed, running);
    else if (repeat === 'pending') await delayRefresh(running, delayed);
    expect(a.session().state).toBe('working');
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    await stop('a');
    expect(a.session()).toMatchObject({ state: 'idle', attention: null });
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it('accepts a new prompt without hooks while a canceled turn’s subagent still runs', async () => {
  const a = await start();
  await a.status('a');
  await invoke('a');
  const subagents = [{ status: 'running' }];
  await a.status('a', { subagents });
  await stop('a', { terminationReason: 'USER_CANCELED', fullyIdle: false });
  daemon.sessions.ownerTypes(a.terminal.id, 'Run the tests\r');
  await a.status('a', { agent_state: 'working', subagents });
  await call('a', 'end_turn', { waiting_for: 'answer', question: 'Where next?' });
  await stop('a');
  expect(a.session()).toMatchObject({ state: 'needs_you', attention: 'Where next?' });
});

it.each(['same launch', 'reconnect'])(
  'clears an old Done report when a subagent runs after the final Stop (%s)',
  async (mode) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await call('a', 'end_turn', completionReport);
    await a.status('a', { agent_state: 'working', subagents: [{ status: 'running' }] });
    await stop('a');
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
    let client = a;
    if (mode === 'reconnect') {
      await detachGemini(a);
      await daemon.sessions.reopen(a.id);
      client = await waitForLaunch(a.id);
    }
    expect(client.session()).toMatchObject({ state: 'idle', done: { summary: 'Finished' } });
    await delayRefresh(
      () => client.status('a', { subagents: [{ status: 'running' }] }),
      async () => expect.soft((await daemon.sessions.restartStatus()).safe).toBe(false),
    );
    expect(client.session()).toMatchObject({ state: 'working', done: null });
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    await client.status('a', { subagents: [{ status: 'completed' }] });
    expect(client.session()).toMatchObject({ state: 'idle', done: null });
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it.each([
  { sample: { subagents: [{ status: 'running' }] }, busy: true },
  { sample: { task_count: 1 }, busy: true },
  { sample: { subagents: [{ status: 'completed' }] }, busy: false },
])(
  'checks background work while the first Gemini status is pending before binding ($sample)',
  async ({ sample, busy }) => {
    const a = await start();
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
    await delayRefresh(
      () => a.status('a', sample),
      async () => {
        expect(a.session()).toMatchObject({ state: 'starting', agentSessionId: null });
        const { safe, midTurn } = await daemon.sessions.restartStatus();
        expect(safe).toBe(!busy);
        expect(midTurn.map((session) => session.id)).toEqual(busy ? [a.id] : []);
      },
    );
    expect(a.session()).toMatchObject({ state: busy ? 'working' : 'idle', agentSessionId: 'a' });
    expect((await daemon.sessions.restartStatus()).safe).toBe(!busy);
    await a.status('a');
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it.each(
  ['starting', 'idle', 'fork'].flatMap((state) =>
    ['approval', 'working', 'tool_use', 'reviewing'].map((activity) => ({ state, activity })),
  ),
)(
  'checks matching parent activity during Gemini status refresh ($state, $activity)',
  async ({ state, activity }) => {
    const a = await start();
    if (state !== 'starting') await a.status('a');
    const fork = state === 'fork';
    const approval = activity === 'approval';
    const sample = approval ? { tool_confirmation_pending: true } : { agent_state: activity };
    await delayRefresh(
      () => a.status(fork ? 'fork' : 'a', sample),
      async () => {
        expect(a.session().state).toBe(fork ? 'idle' : state);
        const { safe, midTurn } = await daemon.sessions.restartStatus();
        expect(safe).toBe(fork);
        expect(midTurn.map((session) => session.id)).toEqual(fork ? [] : [a.id]);
        const job = vi.spyOn(daemon.host, 'runsJob').mockReturnValue(null);
        expect((await daemon.sessions.restartStatus()).safe).toBe(fork);
        job.mockRestore();
      },
    );
    expect(a.session()).toMatchObject({
      state: fork ? 'idle' : approval ? 'needs_you' : 'working',
      attentionKind: !fork && approval ? 'permission' : null,
    });
    expect((await daemon.sessions.restartStatus()).safe).toBe(fork);
    await a.status('a');
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it('keeps startup work through a malformed report until Gemini confirms idle', async () => {
  const a = await start();
  await delayRefresh(
    () => a.status('a', { subagents: [{ status: 'running' }] }),
    async () => {
      await a.status('a', { subagents: null });
      expect(a.session()).toMatchObject({ state: 'starting', agentSessionId: null });
      expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    },
  );
  expect((await daemon.sessions.restartStatus()).safe).toBe(false);
  await a.status('a');
  expect((await daemon.sessions.restartStatus()).safe).toBe(true);
});

it.each(['before the first status', 'during the first refresh'])(
  'protects Gemini input submitted %s until the request finishes',
  async (when) => {
    const a = await start();
    const duringRefresh = when === 'during the first refresh';
    const safe = async () => (await daemon.sessions.restartStatus()).safe;
    daemon.sessions.ownerTypes(a.terminal.id, 'Run the tests');
    expect(await safe()).toBe(true);
    const before = Date.now() - 1;
    const submit = async () => {
      expect(a.session()).toMatchObject({ state: 'starting', agentSessionId: null });
      const job = duringRefresh
        ? vi.spyOn(daemon.host, 'runsJob').mockReturnValue(null)
        : undefined;
      daemon.sessions.ownerTypes(a.terminal.id, '\r');
      expect(await safe()).toBe(false);
      job?.mockRestore();
    };
    if (duringRefresh) await delayRefresh(() => a.status('a'), submit);
    else await submit();
    await a.status('a');
    expect(a.session().agentSessionId).toBe('a');
    expect(await safe()).toBe(false);
    await hook('a', 'Stop', { fullyIdle: true }, before);
    expect(await safe()).toBe(false);
    await expect(daemon.sessions.stop(a.id)).rejects.toThrow(/Antigravity/);
    await expect(daemon.sessions.archive(a.id, 'archive')).rejects.toThrow(/Antigravity/);
    expect(daemon.host.isAlive(a.terminal.id)).toBe(true);
    if (duringRefresh) {
      await a.status('a', { subagents: [{ status: 'running' }] });
      await call('a', 'end_turn', completionReport);
      expect(await safe()).toBe(false);
    }
    await stop('a');
    expect(await safe()).toBe(true);
    if (duringRefresh) expect(a.session().done?.summary).toBe('Finished');
  },
);

it.each(['Stop', 'invocation', 'working status'])(
  'blocks Stop and restart after Enter in an idle session until Gemini handles the request (%s)',
  async (next) => {
    const a = await start();
    await a.status('a');
    const safe = async () => (await daemon.sessions.restartStatus()).safe;
    const current = daemon.sessions.gemini.stopCheck(a.id);
    daemon.sessions.ownerTypes(a.terminal.id, 'Run the tests');
    expect(await safe()).toBe(true);
    expect(current()?.agentState).toBe('idle');

    const before = Date.now() - 1;
    daemon.sessions.ownerTypes(a.terminal.id, '\r');
    const { safe: canRestart, midTurn } = await daemon.sessions.restartStatus();
    expect(canRestart).toBe(false);
    expect(midTurn.map((session) => session.id)).toEqual([a.id]);
    await a.status('a');
    await hook('a', 'Stop', { fullyIdle: true }, before);
    expect(await safe()).toBe(false);
    expect(current()).toBeUndefined();

    if (next === 'Stop') await stop('a');
    else {
      if (next === 'invocation') await invoke('a');
      else await a.status('a', { agent_state: 'working' });
      expect(await safe()).toBe(false);
      await a.status('a');
    }
    expect(await safe()).toBe(true);
  },
);

it.each(['approval', 'running subagent', 'idle'])(
  'waits for confirmation of the first idle report on reconnect before shutdown (%s)',
  async (next) => {
    const a = await start();
    await a.status('a');
    await detachGemini(a);
    await daemon.sessions.reopen(a.id);
    const resumed = await waitForLaunch(a.id);
    const safe = async () => (await daemon.sessions.restartStatus()).safe;
    expect(await safe()).toBe(false);
    await resumed.status('fork');
    await resumed.status('a', { agent_state: 'initializing' });
    await resumed.status('a', { subagents: [{ status: 'completed' }] });
    expect(await safe()).toBe(false);
    await expect(daemon.sessions.stop(a.id)).rejects.toThrow(/Antigravity/);
    expect(daemon.sessions.agentRunning(a.id)).toBe(true);

    if (next === 'approval') {
      await resumed.status('a', { agent_state: 'tool_use', tool_confirmation_pending: true });
      expect(a.session().attentionKind).toBe('permission');
      expect(await safe()).toBe(false);
    } else if (next === 'running subagent') {
      await resumed.status('a', { subagents: [{ status: 'running' }] });
      expect(a.session().state).toBe('working');
      expect(await safe()).toBe(false);
    }
    await resumed.status('a');
    expect(await safe()).toBe(true);
    await daemon.sessions.stop(a.id);
    expect(a.session().state).toBe('ended');
  },
);

it('waits for a separate idle confirmation when the first two reconnect reports overlap', async () => {
  const a = await start();
  await a.status('a');
  await detachGemini(a);
  await daemon.sessions.reopen(a.id);
  const resumed = await waitForLaunch(a.id);
  await delayRefresh(
    () => resumed.status('a'),
    () => resumed.status('a'),
  );
  expect((await daemon.sessions.restartStatus()).safe).toBe(false);
  await expect(daemon.sessions.stop(a.id)).rejects.toThrow(/Antigravity/);
  await resumed.status('a', { subagents: [{ status: 'running' }] });
  expect(a.session().state).toBe('working');
  expect((await daemon.sessions.restartStatus()).safe).toBe(false);
  await resumed.status('a');
  expect((await daemon.sessions.restartStatus()).safe).toBe(true);
});

it.each(['none', 'malformed', 'fork'])(
  'retains the first pending background claim on reconnect after an interruption (%s)',
  async (interruption) => {
    const a = await start();
    await a.status('a');
    await askWhichBranch();
    await detachGemini(a);
    await daemon.sessions.reopen(a.id);
    const resumed = await waitForLaunch(a.id);
    await delayRefresh(
      () => resumed.status('a', { subagents: [{ status: 'running' }] }),
      async () => {
        expect(resumed.session().attentionKind).toBe('question');
        expect(daemon.sessions.geminiStatus(a.id)).toBeUndefined();
        expect((await daemon.sessions.restartStatus()).safe).toBe(false);
        if (interruption === 'malformed') await resumed.status('a', { subagents: null });
        if (interruption === 'fork') await resumed.status('fork');
        expect((await daemon.sessions.restartStatus()).safe).toBe(false);
      },
    );
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    await resumed.status('a');
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
    await delayRefresh(
      () => resumed.status('fork', { subagents: [{ status: 'running' }] }),
      async () => expect((await daemon.sessions.restartStatus()).safe).toBe(true),
    );
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
    expect(resumed.session().attention).toBe('Which branch?');
  },
);

it('keeps a final question when a delayed working update includes a subagent', async () => {
  const a = await start();
  await a.status('a');
  await invoke('a');
  await call('a', 'end_turn', { waiting_for: 'answer', question: 'Continue?' });
  await stop('a');
  await a.status('a', { agent_state: 'working', subagents: [{ status: 'running' }] });
  await a.status('a');
  expect(a.session()).toMatchObject({ state: 'needs_you', attention: 'Continue?' });
});

it.each(
  ['terminal', 'saved prompt', ...(process.platform === 'win32' ? [] : ['follow-up'])].flatMap(
    (source) => ['before', 'during', 'after'].map((timing) => ({ source, timing })),
  ),
)(
  'drops the old report after a missed Stop when a subagent starts $timing new input via $source',
  async ({ source, timing }) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await call(
      'a',
      'end_turn',
      source === 'saved prompt'
        ? completionReport
        : { waiting_for: 'answer', question: 'Old question?' },
    );
    const running = { subagents: [{ status: 'running' }] };
    const submit = async () => {
      if (source === 'terminal') daemon.sessions.ownerTypes(a.terminal.id, 'Run the tests\r');
      else if (source === 'saved prompt')
        expect(await daemon.sessions.sendPrompt(a.id, 'Run the tests', true)).toBe(true);
      else
        expect(
          await daemon.sessions.deliverToAgent(a.id, 'Run the tests', {
            label: { from: 'owner', purpose: 'comment' },
          }),
        ).toBe(true);
    };
    if (timing === 'during') {
      await a.status('a', { agent_state: 'working' });
      await delayRefresh(() => a.status('a', running), submit);
    } else {
      await a.status('a', timing === 'before' ? running : {});
      await submit();
    }
    await a.status('a', running);
    expect(a.session().state).toBe('working');
    await stop('a', { continuationActive: true });
    expect(a.session()).toMatchObject({ state: 'idle', attention: null, done: null });
  },
);

it.each([
  'failed',
  'paused',
  'reassigned',
  'live client',
  'unknown client',
  'saved conversation',
  'uncertain status',
  'normal exit',
  'restart before first check-in',
])(
  'releases an automatic Gemini start only on a confirmed failure before a conversation (%s)',
  async (exit) => {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: cwd(), env: gitTestEnv });
    git('init', '-q', '-b', 'main');
    git('commit', '-q', '--allow-empty', '-m', 'Initial commit');
    const program = join(home, 'agy');
    const original = readFileSync(program, 'utf8');
    if (exit !== 'normal exit')
      writeFileSync(
        program,
        original.replace('exec ' + fakeAgentCommand, fakeAgentCommand) + '\nexit 1\n',
      );
    const { id: projectId } = daemon.projects.create({ name: 'Parser' });
    daemon.projects.request(
      projectId,
      { kind: 'addRepository', path: realpathSync(cwd()), name: 'parser' },
      { sessionId: null, confirmed: [] },
    );
    daemon.projects.changePlan({
      projectId,
      changes: [{ kind: 'add', title: 'Docs', after: null, sessionId: null }],
    });
    const view = () => daemon.projects.get(projectId);
    const step = () => view().steps[0]!;
    const stepId = step().id;
    daemon.projects.changePlan({
      projectId,
      changes: [{ kind: 'declare', stepId, waitsFor: [], repository: null }],
    });
    const enable = () =>
      daemon.projects.setAutopilot({ projectId, enabled: true, prompt: null, limit: 1 });
    const starts = vi.spyOn(daemon.sessions, 'create');
    const watch = vi.spyOn(geminiExit, 'watchGeminiExit');
    onTestFinished(() => watch.mockRestore());
    const agent = async () => {
      await waitFor(
        () =>
          !!view().autopilot?.failures.length ||
          (!!step().sessionId && !!daemon.sessions.agentTerminal(step().sessionId!)),
      );
      expect(view().autopilot!.failures).toEqual([]);
      return waitForLaunch(step().sessionId!);
    };
    enable();
    const first = await agent();
    await daemon.sessions.expireStarts(Date.now() + 60_000);
    expect(step().sessionId).toBe(first.id);
    expect(daemon.host.isAlive(first.terminal.id)).toBe(true);
    if (exit === 'restart before first check-in') {
      rpc.close();
      await daemon.stop();
      await boot();
      expect(step().sessionId).toBe(first.id);
      expect(view().autopilot!.failures).toEqual([]);
      expect(first.session().needsReopen).toBe(true);
      expect(daemon.sessions.agentRunning(first.id)).toBe(false);
      expect(existsSync(join(first.session().cwd, '.git'))).toBe(true);
      const restarted = vi.spyOn(daemon.sessions, 'create');
      daemon.projects.changePlan({
        projectId,
        changes: [{ kind: 'add', title: 'Independent', after: stepId, sessionId: null }],
      });
      const other = view().steps[1]!.id;
      daemon.projects.changePlan({
        projectId,
        changes: [{ kind: 'declare', stepId: other, waitsFor: [], repository: null }],
      });
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
      expect(restarted).not.toHaveBeenCalled();
      expect(daemon.sessions.hasPendingPrompt(first.id)).toBe(true);
      const cancel = daemon.projects.changePlan({
        projectId,
        changes: [{ kind: 'remove', stepId }],
      });
      if (!cancel.applied) await daemon.projects.confirmChange(cancel.pending.id, 'Cancel Docs');
      await waitFor(() => !!step().sessionId && step().id === other);
      expect(daemon.sessions.hasPendingPrompt(first.id)).toBe(false);
      expect(restarted).toHaveBeenCalledOnce();
      expect(existsSync(join(first.session().cwd, '.git'))).toBe(true);
      return;
    }
    if (exit === 'saved conversation') await first.status('first', { agent_state: 'working' });
    if (exit === 'uncertain status') await first.status('');
    if (exit === 'paused')
      daemon.projects.setAutopilot({ projectId, enabled: false, prompt: null, limit: 1 });
    if (exit === 'reassigned') {
      const { id } = await rpc.request('sessions.create', { cwd: cwd(), projectId });
      const change = daemon.projects.changePlan({
        projectId,
        changes: [{ kind: 'assign', stepId, sessionId: id }],
      });
      if (!change.applied) await daemon.projects.confirmChange(change.pending.id, 'Reassign Docs');
      expect(step().sessionId).toBe(id);
    }
    const holder = step().sessionId;
    if (exit === 'live client' || exit === 'unknown client') {
      if (exit === 'unknown client') vi.spyOn(daemon.host, 'runsJob').mockReturnValue(null);
      writeFileSync(join(watch.mock.calls[0]![0], first.terminal.id + '.agy'), 'failed\n');
    } else daemon.host.write(first.terminal.id, 'quit\r');
    await waitFor(() => first.session().needsReopen);
    await daemon.sessions.settleStops();
    if (exit !== 'failed' && exit !== 'paused') {
      expect(step().sessionId).toBe(holder);
      expect(view().autopilot!.failures).toEqual([]);
      return;
    }
    expect(step().sessionId).toBeNull();
    expect(first.session().state).toBe('idle');
    expect(daemon.sessions.hasPendingPrompt(first.id)).toBe(false);
    expect(existsSync(join(first.session().cwd, '.git'))).toBe(true);
    expect(view().autopilot!.failures).toEqual(
      exit === 'paused'
        ? []
        : [{ stepIds: [stepId], message: expect.stringMatching(/gemini.*command/i) }],
    );
    writeFileSync(program, original);
    daemon.notifier.changed('projects');
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    expect(starts).toHaveBeenCalledOnce();
    enable();
    expect((await agent()).id).not.toBe(first.id);
    expect(view().autopilot!.failures).toEqual([]);
  },
);

it('counts a Gemini launch prompt until the first turn reaches idle', async () => {
  const { id: projectId } = daemon.projects.create({ name: 'Parser' });
  const { id } = await rpc.request('sessions.create', {
    cwd: cwd(),
    projectId,
    prompt: 'Check the parser.',
  });
  const agent = await waitForLaunch(id);
  await agent.status('first');
  expect(agent.session().state).toBe('idle');
  daemon.projects.request(
    projectId,
    { kind: 'addRepository', path: cwd(), name: 'parser' },
    { sessionId: null, confirmed: [] },
  );
  daemon.projects.changePlan({
    projectId,
    changes: [{ kind: 'add', title: 'Docs', after: null, sessionId: null }],
  });
  const stepId = daemon.projects.get(projectId).steps[0]!.id;
  daemon.projects.changePlan({
    projectId,
    changes: [{ kind: 'declare', stepId, waitsFor: [], repository: null }],
  });
  const starts = vi.spyOn(daemon.sessions, 'create').mockRejectedValue(new Error('No terminal'));
  daemon.projects.setAutopilot({ projectId, enabled: true, prompt: null, limit: 1 });
  await new Promise((resolve) => setImmediate(resolve));
  expect(starts).not.toHaveBeenCalled();
  await agent.status('first', { agent_state: 'working' });
  expect(agent.session().state).toBe('working');
  expect(starts).not.toHaveBeenCalled();
  await agent.status('first');
  await waitFor(() => starts.mock.calls.length > 0);
  expect(starts.mock.calls[0]![0].stepIds).toEqual([stepId]);
});

it.each(['before status', 'after status', 'during checkout', 'tied during checkout'])(
  'ignores a Stop older than confirmed input without background work (%s)',
  async (timing) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await call('a', 'end_turn', { waiting_for: 'answer', question: 'Old question?' });
    await a.status('a');
    const earlier = Date.now();
    await waitFor(() => Date.now() > earlier);
    const submit = () => daemon.sessions.ownerTypes(a.terminal.id, 'Run the tests\r');
    if (timing === 'during checkout' || timing === 'tied during checkout') {
      vi.spyOn(daemon['checkoutWatch'], 'check').mockImplementationOnce(async () => {
        const clock =
          timing === 'tied during checkout'
            ? vi.spyOn(Date, 'now').mockReturnValue(earlier)
            : undefined;
        try {
          submit();
        } finally {
          clock?.mockRestore();
        }
        return null;
      });
    } else submit();
    if (timing === 'after status') {
      await a.status('a', { agent_state: 'working' });
      await call('a', 'end_turn', completionReport);
    }
    await hook('a', 'Stop', { fullyIdle: true }, earlier);
    expect(a.session()).toMatchObject({ attention: null, done: null });
    expect(daemon.store.geminiStops(a.id)).not.toContain(earlier);
    if (timing !== 'after status') {
      await a.status('a', { agent_state: 'working' });
      await call('a', 'end_turn', completionReport);
    }
    await stop('a');
    expect(a.session()).toMatchObject({ state: 'idle', done: { summary: 'Finished' } });
  },
);

it.each(['status', 'MCP call', 'PreToolUse', 'PostToolUse', 'continuation', 'final Stop'])(
  'does not replay a previous question when confirmed input comes first (%s)',
  async (next) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await call('a', 'end_turn', { waiting_for: 'answer', question: 'Old question?' });
    if (next === 'status' || next === 'MCP call') {
      vi.spyOn(daemon['checkoutWatch'], 'check').mockResolvedValueOnce('Check the main checkout.');
      expect((await stop('a'))?.stdout).toContain('Check the main checkout.');
    }
    await a.status('a');
    daemon.sessions.ownerTypes(a.terminal.id, 'Run the tests\r');
    if (next === 'MCP call') await call('a', 'read_status', {});
    if (next === 'PreToolUse' || next === 'PostToolUse') await hook('a', next);
    if (next === 'continuation') await hook('a', 'PreInvocation', { continuationActive: true });
    if (next !== 'final Stop') await a.status('a', { subagents: [{ status: 'running' }] });
    await stop('a', { continuationActive: true });
    expect(a.session()).toMatchObject({ state: 'idle', attention: null, done: null });
  },
);

it('keeps the new report when end_turn follows confirmed input before the first status', async () => {
  const a = await start();
  await a.status('a');
  await invoke('a');
  await call('a', 'end_turn', { waiting_for: 'answer', question: 'Old question?' });
  await a.status('a');
  const earlier = Date.now();
  await waitFor(() => Date.now() > earlier);
  daemon.sessions.ownerTypes(a.terminal.id, 'Run the tests\r');
  await hook('a', 'PreToolUse', { lastUserInput: 'Inspect this folder' }, earlier);
  await call('a', 'end_turn', completionReport);
  await hook('a', 'Stop', { fullyIdle: true }, earlier);
  expect(a.session()).toMatchObject({ state: 'working', attention: null, done: null });
  await a.status('a', { subagents: [{ status: 'running' }] });
  await stop('a');
  expect(a.session()).toMatchObject({ state: 'idle', done: { summary: 'Finished' } });
});

it('rejects an end_turn call that was waiting for refresh when the owner submitted input', async () => {
  const a = await start();
  await a.status('a');
  await invoke('a');
  await a.status('a');
  const stale = delayRefresh(
    () => call('a', 'end_turn', { waiting_for: 'answer', question: 'Old question?' }),
    async () => daemon.sessions.ownerTypes(a.terminal.id, 'Run the tests\r'),
  );
  await expect(stale).rejects.toMatchObject({ code: 'unknown_session' });
  await call('a', 'end_turn', completionReport);
  await stop('a');
  expect(a.session()).toMatchObject({ state: 'idle', done: { summary: 'Finished' } });
});

it('consumes confirmed input on a fresh Stop before the first turn starts', async () => {
  const a = await start();
  await a.status('a');
  daemon.sessions.ownerTypes(a.terminal.id, 'Run the tests\r');
  await stop('a');
  await a.status('a', { agent_state: 'working' });
  expect(a.session()).toMatchObject({ state: 'idle', attention: null, done: null });
});

it('keeps a report for a delayed Stop but drops it if another turn starts first', async () => {
  const a = await start();
  await a.status('a');
  await invoke('a');
  await call('a', 'end_turn', { waiting_for: 'answer', question: 'Where next?' });
  await a.status('a');
  expect(a.session()).toMatchObject({ state: 'idle', attention: null });
  const subagents = [{ status: 'running' }];
  await a.status('a', { subagents });
  expect(a.session().state).toBe('working');
  await a.status('a', { subagents, tool_confirmation_pending: true });
  expect(a.session().attentionKind).toBe('permission');
  await a.status('a', { subagents });
  expect(a.session().state).toBe('working');
  await stop('a');
  expect(a.session().attention).toBe('Where next?');
  await invoke('a');
  await call('a', 'end_turn', { waiting_for: 'answer', question: 'Old question?' });
  await a.status('a');
  await a.status('a', { agent_state: 'working' });
  await stop('a', { continuationActive: true });
  expect(a.session()).toMatchObject({ state: 'idle', attention: null });
});

it('gives a main checkout warning that a repeated Stop cannot deliver to the next tool call', async () => {
  const a = await start();
  await a.status('a');
  await invoke('a');
  vi.spyOn(daemon['checkoutWatch'], 'check').mockResolvedValueOnce('The main checkout changed.');
  expect(await stop('a', { continuationActive: true })).toBeNull();
  await invoke('a');
  expect((await call('a', 'read_status', {})).text).toContain('The main checkout changed.');
  expect((await call('a', 'read_status', {})).text).not.toContain('The main checkout changed.');
});

async function detachGemini(a: Awaited<ReturnType<typeof start>>) {
  daemon.host.kill(a.terminal.id);
  await daemon.host.waitForExit(a.terminal.id, 2000);
  await waitFor(() => a.session().needsReopen);
}

it('keeps a merged worktree in use while a detached Gemini conversation has tasks', async () => {
  const { dir, git } = testRepo();
  git(dir, 'worktree', 'add', '-q', '-b', 'feat/export', cwd());
  const a = await start();
  await a.status('a', { task_count: 1 });
  await detachGemini(a);
  const { id } = daemon.store.addArtifact(a.id, {
    kind: 'pr',
    title: '#5',
    url: 'https://github.com/acme/widgets/pull/5',
  });
  const headRefOid = git(dir, 'rev-parse', 'HEAD');
  daemon.store.setPullRequest(id, 'Export', prRead({ state: 'MERGED', headRefOid }).status);
  const [listed] = await rpc.request('worktrees.list', { sessionId: a.id });
  expect.soft(listed).toMatchObject({ state: 'in_use', pullRequest: { state: 'merged' } });
  await expect(rpc.request('worktrees.remove', { sessionId: a.id, path: cwd() })).rejects.toThrow(
    /Antigravity/,
  );
  expect(existsSync(join(cwd(), '.git'))).toBe(true);
});

function writeGeminiTurns(
  file: string,
  rows: { type: string; source: string; content: string; status?: string; at?: number }[],
  at = 1100,
) {
  writeFileSync(
    file,
    rows
      .map((row, i) =>
        JSON.stringify({
          status: 'DONE',
          ...row,
          created_at: new Date(row.at ?? at + i).toISOString(),
        }),
      )
      .join('\n') + '\n',
  );
}

it.each(['unowned', 'idle', 'working', 'task', 'permission', 'reconnect'])(
  'waits for the original Gemini conversation to finish an offline reply (%s)',
  async (mode) => {
    const a = await start();
    await a.status('a');
    const { prompt, messages } = pendingGeminiComment(a.id);
    if (mode === 'unowned') daemon.store.setValue('gemini-transcript:' + a.id, null);
    if (mode === 'reconnect') await detachGemini(a);
    else {
      rpc.close();
      await daemon.stop();
    }
    const entries = [prompt, mode === 'idle' ? finalAnswer : progress];
    if (mode === 'unowned')
      entries.push({
        type: 'USER_INPUT',
        source: 'USER_EXPLICIT',
        content: '<USER_REQUEST>Next prompt</USER_REQUEST>',
      });
    const save = () => writeGeminiTurns(join(home, 'a.jsonl'), entries);
    save();
    if (mode === 'reconnect') await daemon.sessions.reopen(a.id);
    else await boot();
    await waitFor(() => !a.session().needsReopen);
    const replies = () => messages().slice(1);
    expect(replies()).toEqual([]);
    if (mode === 'unowned') return;
    const resumed = await waitForLaunch(a.id);
    await resumed.status('fork');
    expect(replies()).toEqual([]);
    if (mode === 'idle') {
      await resumed.status('a');
      expect(replies()).toEqual([]);
    } else {
      await resumed.status('a', {
        agent_state: mode === 'working' || mode === 'reconnect' ? 'tool_use' : 'idle',
        task_count: mode === 'task' ? 1 : 0,
        tool_confirmation_pending: mode === 'permission',
      });
      expect(replies()).toEqual([]);
      entries.push(finalAnswer);
      save();
    }
    if (mode === 'working') await stop('a', { continuationActive: true });
    else await resumed.status('a');
    expect(replies()).toEqual(['Final answer.']);
  },
);

function pendingGeminiComment(
  sessionId: string,
  privateReply = false,
  onHost = false,
  automatic = false,
) {
  const threadId = daemon.store.createThread({
    sessionId,
    root: cwd(),
    path: 'example.ts',
    fromLine: 1,
    toLine: 1,
    host: onHost
      ? {
          host: 'github',
          hostName: 'GitHub',
          threadId: 'T1',
          prUrl: 'https://github.com/acme/widgets/pull/5',
          outdated: false,
        }
      : null,
  });
  const ownerId = daemon.store.addMessage({
    threadId,
    author: 'you',
    authorName: automatic ? 'Auto-fix' : 'You',
    body: 'Explain.',
    at: 1000,
    ...(privateReply && { privateReplyPending: true }),
  });
  const text =
    '[sessionhub comment ' +
    (privateReply ? -ownerId : threadId) +
    ' · example.ts line 1]\nExplain.';
  return {
    ownerId,
    threadId,
    text,
    prompt: {
      type: 'USER_INPUT',
      source: 'USER_EXPLICIT',
      content: '<USER_REQUEST>\n' + text + '\n</USER_REQUEST>',
    },
    messages: () => daemon.store.getThread(threadId)!.messages.map((m) => m.body),
  };
}

const progress = { type: 'PLANNER_RESPONSE', source: 'MODEL', content: 'Investigating.' };
const finalAnswer = { ...progress, content: 'Final answer.' };

it.each(['USER_CANCELED', 'ERROR', 'idle before cancellation', 'private reply'])(
  'does not recover a progress update after %s',
  async (mode) => {
    const a = await start();
    await a.status('a');
    expect(daemon.sessions.geminiStatus(a.id)?.conversationId).toBe('a');
    const report = (launch: typeof a, conversationId: string, agentState = 'idle') =>
      rpc.request('gemini.status', {
        sessionId: launch.id,
        launchId: launch.terminal.id,
        conversationId,
        transcriptPath: join(home, conversationId + '.jsonl'),
        agentState,
        taskCount: 0,
        toolConfirmationPending: false,
        searchPath: env().PATH,
      });
    const { prompt, text, messages } = pendingGeminiComment(a.id, mode === 'private reply');
    const file = join(home, 'a.jsonl');
    writeGeminiTurns(file, [prompt, progress]);
    await hook('a', 'PreInvocation', { lastUserInput: text, invocationNum: 0 }, 1100);
    if (mode === 'idle before cancellation' || mode === 'private reply') {
      await report(a, 'fork');
      await report(a, 'a', 'working');
      await report(a, 'a');
    }
    await hook(
      'a',
      'Stop',
      { terminationReason: mode === 'ERROR' ? 'ERROR' : 'USER_CANCELED' },
      1101,
    );
    await report(a, 'fork');
    await report(a, 'a');
    expect(messages()).toEqual(['Explain.']);
    expect(daemon.store.requestsAwaitingAgent(a.id)).toHaveLength(1);
    await detachGemini(a);
    await daemon.sessions.reopen(a.id);
    const resumed = await waitForLaunch(a.id);
    await resumed.status('a');
    expect(daemon.sessions.geminiStatus(resumed.id)?.conversationId).toBe('a');
    expect(messages()).toEqual(['Explain.']);
    writeGeminiTurns(file, [prompt, progress, prompt, finalAnswer]);
    await report(resumed, 'fork');
    await report(resumed, 'a');
    expect(messages()).toEqual(['Explain.', 'Final answer.']);
  },
);

it('skips a canceled planner response while detached without losing an earlier answer', async () => {
  const a = await start();
  await a.status('a');
  const first = pendingGeminiComment(a.id);
  const second = pendingGeminiComment(a.id);
  await detachGemini(a);
  writeGeminiTurns(join(home, 'a.jsonl'), [
    first.prompt,
    finalAnswer,
    second.prompt,
    progress,
    { ...progress, status: 'CANCELED' },
  ]);
  await daemon.sessions.reopen(a.id);
  const resumed = await waitForLaunch(a.id);
  await resumed.status('a');
  expect(first.messages()).toEqual(['Explain.', 'Final answer.']);
  expect(second.messages()).toEqual(['Explain.']);
});

it.each(['before', 'during', 'after'])(
  'cancels only the prompt that preceded a delayed Gemini Stop (%s)',
  async (idle) => {
    const a = await start();
    await a.status('a');
    const first = pendingGeminiComment(a.id);
    const second = pendingGeminiComment(a.id);
    const file = join(home, 'a.jsonl');
    writeGeminiTurns(file, [first.prompt, progress]);
    await hook('a', 'PreInvocation', { lastUserInput: first.text, invocationNum: 0 });
    if (idle === 'before') {
      await a.status('fork');
      await a.status('a');
      expect(first.messages()).toEqual(['Explain.', 'Investigating.']);
    }
    await delayRefresh(
      () => stop('a', { terminationReason: 'USER_CANCELED' }),
      async () => {
        const at = Date.now() + 1;
        writeGeminiTurns(file, [
          first.prompt,
          progress,
          { ...second.prompt, at },
          { ...finalAnswer, at: at + 1 },
        ]);
        if (idle !== 'after') {
          await a.status('fork');
          await a.status('a');
        }
      },
    );
    await a.status('fork');
    await a.status('a');
    expect(second.messages()).toEqual(['Explain.', 'Final answer.']);
    expect(first.messages()).toEqual(['Explain.']);
  },
);

it('withdraws earlier progress when a delayed Gemini Stop arrives after recovering a newer answer', async () => {
  const a = await start();
  await a.status('a');
  const first = pendingGeminiComment(a.id);
  const second = pendingGeminiComment(a.id);
  const file = join(home, 'a.jsonl');
  writeGeminiTurns(file, [first.prompt, progress]);
  await a.status('fork');
  await a.status('a');
  expect(first.messages()).toEqual(['Explain.', 'Investigating.']);
  const at = Date.now() + 60_000;
  writeGeminiTurns(file, [
    first.prompt,
    progress,
    { ...second.prompt, at },
    { ...finalAnswer, at: at + 1 },
  ]);
  await a.status('a');
  expect(second.messages()).toEqual(['Explain.', 'Final answer.']);
  await stop('a', { terminationReason: 'USER_CANCELED' });
  expect(first.messages()).toEqual(['Explain.']);
  expect(second.messages()).toEqual(['Explain.', 'Final answer.']);
});

it('keeps both cancellations when a delayed Gemini Stop arrives out of order on the same thread', async () => {
  const a = await start();
  await a.status('a');
  const { prompt, messages } = pendingGeminiComment(a.id);
  writeGeminiTurns(join(home, 'a.jsonl'), [prompt, progress, prompt, progress]);
  await stop('a', { terminationReason: 'ERROR' });
  await hook('a', 'Stop', { terminationReason: 'USER_CANCELED' }, 1101);
  await a.status('fork');
  await a.status('a');
  expect(messages()).toEqual(['Explain.']);
  expect(daemon.store.requestsAwaitingAgent(a.id)).toHaveLength(1);
});

it('tracks the newest reply in a replacement transcript after a delayed Gemini Stop', async () => {
  const a = await start();
  await a.status('a');
  const first = pendingGeminiComment(a.id);
  const second = pendingGeminiComment(a.id);
  const file = join(home, 'a.jsonl');
  writeGeminiTurns(file, [first.prompt, progress]);
  await a.status('fork');
  await a.status('a');
  expect(first.messages()).toEqual(['Explain.', 'Investigating.']);
  writeGeminiTurns(file, [second.prompt, progress], 1300);
  await a.status('a');
  expect(second.messages()).toEqual(['Explain.', 'Investigating.']);
  writeGeminiTurns(file, [second.prompt, progress, finalAnswer], 1300);
  await stop('a');
  expect(second.messages()).toEqual(['Explain.', 'Final answer.']);
});

it('does not recover a progress update when Gemini stops with an error during detach', async () => {
  const a = await start();
  await a.status('a');
  const { prompt, messages } = pendingGeminiComment(a.id);
  await detachGemini(a);
  writeGeminiTurns(join(home, 'a.jsonl'), [prompt, progress]);
  await stop('a', { terminationReason: 'ERROR' });
  await daemon.sessions.reopen(a.id);
  const resumed = await waitForLaunch(a.id);
  await resumed.status('a');
  expect(messages()).toEqual(['Explain.']);
});

it.each(['running', 'partial', 'prefix', 'stop', 'lost stop', 'early stop'])(
  'retries an incomplete planner response on the next idle sample (%s)',
  async (mode) => {
    const a = await start();
    await a.status('a');
    const { prompt, messages } = pendingGeminiComment(a.id);
    const file = join(home, 'a.jsonl');
    await detachGemini(a);
    writeGeminiTurns(file, [prompt, progress, { ...finalAnswer, status: 'RUNNING' }]);
    if (mode === 'partial') writeFileSync(file, readFileSync(file, 'utf8').slice(0, -12));
    if (mode === 'prefix')
      writeFileSync(file, readFileSync(file, 'utf8').replace(/\{[^\n]*\}\n$/, '{"ty'));
    const progressOnly = mode === 'lost stop' || mode === 'early stop';
    if (progressOnly) writeGeminiTurns(file, [prompt, progress]);
    await daemon.sessions.reopen(a.id);
    const resumed = await waitForLaunch(a.id);
    if (mode === 'stop' || mode === 'early stop') {
      await resumed.status('a', { agent_state: 'working' });
      await stop('a', { continuationActive: true });
    } else {
      await resumed.status('a');
      expect(messages()).toEqual(['Explain.']);
      await resumed.status('a');
    }
    expect(messages()).toEqual(progressOnly ? ['Explain.', 'Investigating.'] : ['Explain.']);
    writeGeminiTurns(file, [prompt, progress, finalAnswer]);
    await resumed.status('a');
    expect(messages()).toEqual(['Explain.', 'Final answer.']);
  },
);

it.each(['a', 'fork'])(
  'honors cancellation while waiting for tasks after reconnect (%s)',
  async (visible) => {
    const a = await start();
    await a.status('a');
    const { prompt, messages } = pendingGeminiComment(a.id);
    await detachGemini(a);
    writeGeminiTurns(join(home, 'a.jsonl'), [prompt, progress]);
    await daemon.sessions.reopen(a.id);
    const resumed = await waitForLaunch(a.id);
    await resumed.status('a', { task_count: 1 });
    if (visible === 'fork') await resumed.status('fork');
    await stop('a', { terminationReason: 'USER_CANCELED' });
    await resumed.status('a');
    expect(messages()).toEqual(['Explain.']);
    expect(daemon.store.requestsAwaitingAgent(a.id)).toHaveLength(1);
  },
);

it.each(['final', 'cancel'])(
  'rechecks recovered progress after another restart (%s)',
  async (mode) => {
    const a = await start();
    await a.status('a');
    const { prompt, messages } = pendingGeminiComment(a.id);
    const file = join(home, 'a.jsonl');
    await detachGemini(a);
    writeGeminiTurns(file, [prompt, progress]);
    await daemon.sessions.reopen(a.id);
    const resumed = await waitForLaunch(a.id);
    await resumed.status('a');
    expect(messages()).toEqual(['Explain.']);
    await resumed.status('a');
    expect(messages()).toEqual(['Explain.', 'Investigating.']);
    rpc.close();
    await daemon.stop();
    if (mode === 'final') writeGeminiTurns(file, [prompt, progress, finalAnswer]);
    await boot();
    await waitFor(() => !a.session().needsReopen);
    const again = await waitForLaunch(a.id);
    await again.status('a');
    await again.status('a');
    if (mode === 'cancel') await stop('a', { terminationReason: 'ERROR' });
    expect(messages()).toEqual(mode === 'cancel' ? ['Explain.'] : ['Explain.', 'Final answer.']);
  },
);

it('refuses to post a reply the owner selected before a late Stop replaced it', async () => {
  const a = await start();
  await a.status('a');
  const { threadId, prompt, messages } = pendingGeminiComment(a.id, false, true);
  const file = join(home, 'a.jsonl');
  writeGeminiTurns(file, [prompt, progress]);
  await a.status('fork');
  await a.status('a');
  const selected = daemon.store.getThread(threadId)!.messages[1]!;
  expect(selected.body).toBe('Investigating.');
  writeGeminiTurns(file, [prompt, progress, finalAnswer]);
  await stop('a', { continuationActive: true });
  expect(messages()).toEqual(['Explain.', 'Final answer.']);
  await expect(rpc.request('threads.postToHost', { messageId: selected.id })).rejects.toThrow(
    /no message/,
  );
  expect(host.writes).toEqual([]);
});

it('keeps an explicit private reply when a delayed Gemini Stop cancels progress', async () => {
  const a = await start();
  await a.status('a');
  const { prompt, messages, ownerId } = pendingGeminiComment(a.id, true);
  writeGeminiTurns(join(home, 'a.jsonl'), [prompt, progress]);
  await a.status('fork');
  await a.status('a', { agent_state: 'working' });
  await a.status('a');
  expect(messages()).toEqual(['Explain.', 'Investigating.']);
  await daemon.threads.agentReply(a.id, -ownerId, 'Sent directly.', false);
  await stop('a', { terminationReason: 'USER_CANCELED' });
  expect(messages()).toEqual(['Explain.', 'Sent directly.']);
  expect(daemon.store.requestsAwaitingAgent(a.id)).toEqual([]);
});

it.each(['finish', 'cancel'])(
  'keeps the posted text when a delayed Gemini Stop arrives during a host post (%s)',
  async (mode) => {
    const a = await start();
    await a.status('a');
    const { threadId, prompt, messages } = pendingGeminiComment(a.id, false, true);
    const file = join(home, 'a.jsonl');
    writeGeminiTurns(file, [prompt, progress]);
    await a.status('fork');
    await a.status('a', { agent_state: 'working' });
    await a.status('a');
    expect(messages()).toEqual(['Explain.', 'Investigating.']);
    const id = daemon.store.getThread(threadId)!.messages[1]!.id;
    const post = Promise.withResolvers<string>();
    const send = vi.spyOn(host, 'reply').mockReturnValueOnce(post.promise);
    const posting = daemon.threads.postToHost(id);
    expect(send).toHaveBeenCalledWith('T1', expect.stringContaining('Investigating.'));
    writeGeminiTurns(file, [prompt, progress, finalAnswer]);
    await stop(
      'a',
      mode === 'cancel' ? { terminationReason: 'USER_CANCELED' } : { continuationActive: true },
    );
    post.resolve('C_posted');
    await posting;
    expect(daemon.store.getMessage(id)).toMatchObject({
      body: 'Investigating.',
      postedToHost: true,
    });
  },
);

it.each(['working', 'idle', 'canceled'])(
  'reconciles interim progress on a delayed Gemini Stop after reconnect (%s)',
  async (mode) => {
    const a = await start();
    await a.status('a');
    const { prompt, messages } = pendingGeminiComment(a.id);
    const file = join(home, 'a.jsonl');
    await detachGemini(a);
    writeGeminiTurns(file, [prompt, progress]);
    await daemon.sessions.reopen(a.id);
    const resumed = await waitForLaunch(a.id);
    await resumed.status('a', { agent_state: mode === 'working' ? 'working' : 'idle' });
    expect(messages()).toEqual(['Explain.']);
    await resumed.status('a');
    expect(messages()).toEqual(['Explain.', 'Investigating.']);
    if (mode === 'canceled') {
      await stop('a', { terminationReason: 'USER_CANCELED' });
      expect(messages()).toEqual(['Explain.']);
      expect(daemon.store.requestsAwaitingAgent(a.id)).toHaveLength(1);
      return;
    }
    writeGeminiTurns(file, [prompt, progress, finalAnswer]);
    await stop('a', { continuationActive: true });
    expect(messages()).toEqual(['Explain.', 'Final answer.']);
  },
);

it.skipIf(process.platform === 'win32').each(['working status', 'final Stop'])(
  'keeps a submitted comment unanswered through early idle reports until a %s',
  async (next) => {
    const a = await start();
    await a.status('a');
    const send = vi.spyOn(daemon.sessions.gemini, 'deliver');
    const thread = await daemon.threads.create({
      sessionId: a.id,
      root: cwd(),
      path: 'example.ts',
      fromLine: 1,
      toLine: 1,
      body: 'Explain.',
    });
    const [{ text, transcriptPath }] = send.mock.calls[0]!;
    const prompt = {
      type: 'USER_INPUT',
      source: 'USER_EXPLICIT',
      content: '<USER_REQUEST>\n' + text + '\n</USER_REQUEST>',
    };
    const at = thread.messages[0]!.at;
    const messages = () => daemon.store.getThread(thread.id)!.messages.map((m) => m.body);
    writeGeminiTurns(transcriptPath, [prompt, progress], at);
    await a.status('a');
    await a.status('a');
    expect(messages()).toEqual(['Explain.']);
    expect(daemon.store.requestsAwaitingAgent(a.id)).toHaveLength(1);
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);

    if (next === 'working status') await a.status('a', { agent_state: 'working' });
    writeGeminiTurns(transcriptPath, [prompt, progress, finalAnswer], at);
    if (next === 'final Stop') await stop('a');
    else await a.status('a');
    expect(messages()).toEqual(['Explain.', 'Final answer.']);
    expect(daemon.store.requestsAwaitingAgent(a.id)).toEqual([]);
  },
);

it.skipIf(process.platform === 'win32').each([
  { kind: 'local', state: 'idle', recovery: 'restart' },
  { kind: 'local', state: 'idle', recovery: 'progress before restart' },
  { kind: 'local', state: 'idle', recovery: 'progress after restart' },
  { kind: 'local', state: 'idle', recovery: 'a later prompt' },
  { kind: 'local', state: 'working', recovery: 'restart' },
  { kind: 'manual fix', state: 'idle', recovery: 'restart' },
  { kind: 'manual fix', state: 'idle', recovery: 'late receipt on a new thread' },
  { kind: 'manual fix', state: 'idle', recovery: 'late receipt on an existing thread' },
  { kind: 'local', state: 'idle', recovery: 'reconnect' },
  { kind: 'local', state: 'idle', recovery: 'equal timestamps' },
  { kind: 'manual fix', state: 'working', recovery: 'reconnect' },
])(
  'recovers an unconfirmed $kind reply after $recovery while $state',
  async ({ kind, state, recovery }) => {
    const manual = kind === 'manual fix';
    if (manual) {
      const config = await rpc.request('config.get', {});
      await rpc.request('config.set', {
        config: { ...config, hosts: { github: { ...config.hosts.github, enabled: true } } },
      });
    }
    const a = await start();
    await a.status('a');
    const send = vi.spyOn(daemon.sessions.gemini, 'deliver').mockResolvedValueOnce(false);
    const url = 'https://github.com/acme/widgets/pull/5';
    if (manual) {
      daemon.store.addArtifact(a.id, { kind: 'pr', title: '#5', url });
      await daemon.reviews.poll(true);
    }
    if (manual) writeFileSync(join(home, 'a.jsonl'), '');
    const lateReceipt = recovery.startsWith('late receipt');
    const newThread = recovery === 'late receipt on a new thread';
    if (lateReceipt && !newThread) {
      const existing = daemon.store.createThread({
        sessionId: a.id,
        root: cwd(),
        path: '',
        fromLine: null,
        toLine: null,
        host: {
          host: 'github',
          hostName: 'GitHub',
          threadId: 'IC_1',
          prUrl: url,
          outdated: false,
          entry: 'comment',
        },
      });
      daemon.store.addMessage({
        threadId: existing,
        author: 'you',
        authorName: 'You',
        body: 'Earlier request.',
        at: 1000,
      });
    }
    const before = Date.now();
    const pending = manual
      ? daemon.threads.ask({
          sessionId: a.id,
          key: daemon.reviews.keyOf(url)!,
          entry: { kind: 'comment', id: 'IC_1' },
          body: 'Explain.',
          fix: true,
        })
      : daemon.threads.create({
          sessionId: a.id,
          root: cwd(),
          path: 'example.ts',
          fromLine: 1,
          toLine: 1,
          body: 'Explain.',
        });
    await waitFor(() => send.mock.calls.length === 1);
    const [{ text, transcriptPath }] = send.mock.calls[0]!;
    const prior = manual ? [newThread ? 'Sent directly.' : 'Reply to earlier work.'] : [];
    const threadId = daemon.store.threadsOf(a.id)[0]!.id;
    const submission = () => daemon.store.pendingComment(threadId);
    let submitted = submission();
    const acceptedAt = Date.now();
    if (manual) {
      const first = submitted && 'key' in submitted ? submitted.at : undefined;
      expect(first).toBeGreaterThanOrEqual(before);
      if (recovery === 'restart') {
        const queue = daemon.sessions.geminiMessages;
        await queue.settle();
        await waitFor(() => Date.now() > first!);
        send.mockResolvedValueOnce(false);
        queue.retry(a.id, queue.pending(a.id)!.id);
        await queue.settle();
        expect(send).toHaveBeenCalledTimes(2);
        submitted = submission();
        expect(submitted && 'key' in submitted && submitted.at).toBeGreaterThan(first!);
      }
      if (lateReceipt) await waitFor(() => Date.now() > acceptedAt);
      await daemon.threads.agentReply(a.id, threadId, prior[0]!, false);
    }
    const at = lateReceipt ? acceptedAt : Date.now() + 1;
    if (recovery === 'reconnect') await detachGemini(a);
    else {
      const rejected = expect(pending).rejects.toThrow(/Could not confirm delivery/);
      rpc.close();
      await daemon.stop();
      await rejected;
    }
    const earlyProgress = recovery === 'progress before restart';
    const lateProgress = recovery === 'progress after restart';
    const records: Parameters<typeof writeGeminiTurns>[1] = [
      {
        type: 'USER_INPUT',
        source: 'USER_EXPLICIT',
        content: '<USER_REQUEST>\n' + text + '\n</USER_REQUEST>',
      },
    ];
    if (!lateProgress)
      records.push({
        ...(state === 'working' || earlyProgress ? progress : finalAnswer),
        ...(recovery === 'equal timestamps' && { at }),
        ...(lateReceipt && { at: Date.now() + 1 }),
      });
    if (recovery === 'a later prompt')
      records.push(
        {
          type: 'USER_INPUT',
          source: 'USER_EXPLICIT',
          content: '<USER_REQUEST>Next</USER_REQUEST>',
        },
        { ...finalAnswer, content: 'Unrelated answer.' },
      );
    const save = () => writeGeminiTurns(transcriptPath, records, at);
    save();
    if (recovery === 'reconnect') await daemon.sessions.reopen(a.id);
    else await boot();
    await waitFor(() => !a.session().needsReopen);
    const resumed = await waitForLaunch(a.id);
    if (lateProgress) {
      records.push({ ...progress, at: Date.now() });
      save();
    }
    const messages = () =>
      daemon.store
        .threadsOf(a.id)
        .flatMap((t) => t.messages.filter((m) => m.author !== 'host').map((m) => m.body));
    const history = lateReceipt && !newThread ? ['Earlier request.'] : [];
    expect(messages()).toEqual([...history, ...prior]);
    if (manual) expect(submission()).toEqual(submitted);
    await resumed.status('a', { agent_state: state });
    await daemon.sessions.geminiMessages.settle();
    expect(daemon.sessions.geminiMessages.pending(a.id)).toBeUndefined();
    if (recovery === 'reconnect') await pending;
    if (state === 'idle') await resumed.status('a');
    if (state === 'working' || lateProgress) {
      expect(messages()).toEqual([...prior, 'Explain.']);
      if (lateProgress) {
        expect((await daemon.sessions.restartStatus()).safe).toBe(false);
        await resumed.status('a', { agent_state: 'working' });
      }
      records.push({ ...finalAnswer, at: Date.now() });
      save();
      await resumed.status('a');
    } else if (recovery !== 'a later prompt' && !newThread) {
      expect((await daemon.sessions.restartStatus()).safe).toBe(false);
      expect(messages()).not.toContain(earlyProgress ? progress.content : finalAnswer.content);
      if (earlyProgress) {
        records.push({ ...finalAnswer, at: Date.now() });
        save();
      }
      await stop('a');
      expect((await daemon.sessions.restartStatus()).safe).toBe(true);
    }
    if (newThread) {
      expect(messages()).toEqual(['Explain.', 'Sent directly.']);
      const saved = daemon.store.getThread(threadId)!.messages;
      const request = saved.find((m) => m.author === 'you')!;
      const direct = saved.find((m) => m.author === 'agent')!;
      expect(direct.id).toBeLessThan(request.id);
      expect(direct.requestId).toBe(request.id);
    } else {
      expect(messages()).toEqual(
        lateReceipt
          ? [...history, 'Explain.', ...prior, 'Final answer.']
          : [...prior, 'Explain.', 'Final answer.'],
      );
    }
    expect(daemon.store.requestsAwaitingAgent(a.id)).toEqual([]);
    if (recovery === 'a later prompt') {
      expect((await daemon.sessions.restartStatus()).safe).toBe(true);
      await daemon.sessions.archive(a.id, 'archive');
      expect(a.session().state).toBe('archived');
    }
  },
);

it.each([
  {
    event: 'PreToolUse',
    state: 'working',
    report: { waiting_for: 'answer', question: 'Where next?' },
    attention: 'Where next?',
  },
  {
    event: 'PostToolUse',
    state: 'tool_use',
    report: { waiting_for: 'external', waiting_on: 'the build' },
    attention: 'the build',
  },
])(
  'keeps the current report when $event resumes work after idle',
  async ({ event, state, report, attention }) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await a.status('a');
    await hook('a', event);
    await call('a', 'end_turn', report);
    await a.status('a', { agent_state: state });
    await stop('a', { continuationActive: true });
    expect(a.session().attention).toBe(attention);
  },
);

it('recovers completed Gemini replies once without borrowing answers from later prompts', async () => {
  const a = await start();
  await a.status('a');
  const ask = (path: string) => {
    const threadId = daemon.store.createThread({
      sessionId: a.id,
      root: cwd(),
      path,
      fromLine: 1,
      toLine: 1,
    });
    daemon.store.addMessage({
      threadId,
      author: 'you',
      authorName: 'You',
      body: 'Explain.',
      at: 1000,
    });
    return threadId;
  };
  const first = ask('first.ts');
  const second = ask('second.ts');
  const waiting = ask('waiting.ts');
  rpc.close();
  await daemon.stop();
  const prompt = (text: string) => ({
    type: 'USER_INPUT',
    source: 'USER_EXPLICIT',
    content: '<USER_REQUEST>\n' + text + '\n</USER_REQUEST>',
  });
  const reply = (content: string) => ({ type: 'PLANNER_RESPONSE', source: 'MODEL', content });
  const entries = [
    prompt(`[sessionhub comment ${first} · first.ts line 1]\nExplain.`),
    reply('Investigating.'),
    reply('First answer.'),
    { type: 'TOOL_RESULT', source: 'MODEL', content: 'x'.repeat(520_000) },
    prompt(`[sessionhub comment ${second} · second.ts line 1]\nExplain.`),
    reply('Second answer.'),
    prompt(`[sessionhub comment ${waiting} · waiting.ts line 1]\nExplain.`),
    prompt('Unrelated question'),
    reply('Unrelated answer.'),
  ];
  writeGeminiTurns(join(home, 'a.jsonl'), entries);
  const replies = (id: number) =>
    daemon.store
      .getThread(id)!
      .messages.filter((m) => m.author === 'agent')
      .map((m) => m.body);
  await boot();
  await waitFor(() => !a.session().needsReopen);
  expect(replies(first)).toEqual(['First answer.']);
  expect(replies(second)).toEqual(['Second answer.']);
  expect(replies(waiting)).toEqual([]);
  rpc.close();
  await daemon.stop();
  await boot();
  await waitFor(() => !a.session().needsReopen);
  expect(replies(first)).toEqual(['First answer.']);
  expect(replies(second)).toEqual(['Second answer.']);
  expect(replies(waiting)).toEqual([]);
});

it('shows pending approvals without offering terminal shortcuts and returns to work', async () => {
  const a = await start();
  await a.status('a');
  await invoke('a');
  await a.status('a', { tool_confirmation_pending: true, agent_state: 'tool_use', task_count: 1 });
  expect(a.session()).toMatchObject({ state: 'needs_you', attentionKind: 'permission' });
  expect(daemon.overview(a.id).canAnswerPermission).toBe(false);
  expect(daemon.sessions.geminiStatus(a.id)).toMatchObject({
    taskCount: 1,
    toolConfirmationPending: true,
  });
  await a.status('a', { agent_state: 'working' });
  expect(a.session()).toMatchObject({ state: 'working', attention: null });
});

it.each([false, true])(
  'refuses a saved prompt during a Gemini permission request (submit %s)',
  async (submit) => {
    const a = await start();
    await a.status('a', { agent_state: 'tool_use', tool_confirmation_pending: true });
    const attention = a.session().attention;
    const write = vi.spyOn(daemon.host, 'write');
    expect(await daemon.sessions.sendPrompt(a.id, 'Run the tests', submit)).toBe(false);
    expect(write).not.toHaveBeenCalled();
    expect(a.session()).toMatchObject({
      state: 'needs_you',
      attentionKind: 'permission',
      attention,
    });
  },
);

it.each(['during refresh', 'in a fork'])(
  'blocks a saved prompt on a Gemini permission report %s',
  async (when) => {
    const a = await start();
    await a.status('a');
    const pending = { agent_state: 'tool_use', tool_confirmation_pending: true };
    const write = vi.spyOn(daemon.host, 'write');
    const send = () => daemon.sessions.sendPrompt(a.id, 'Run the tests', true);
    let submitted;
    if (when === 'during refresh') {
      await delayRefresh(
        () => a.status('a', pending),
        async () => {
          submitted = await send();
        },
      );
      expect(a.session()).toMatchObject({ state: 'needs_you', attentionKind: 'permission' });
    } else {
      await a.status('fork', pending);
      submitted = await send();
      expect(a.session()).toMatchObject({ agentSessionId: 'a', attention: null });
    }
    expect(submitted).toBe(false);
    expect(write).not.toHaveBeenCalled();
    await a.status('a');
    expect(await daemon.sessions.sendPrompt(a.id, 'Try again', false)).toBe(true);
    expect(write.mock.calls).toEqual([[a.terminal.id, 'Try again']]);
  },
);

it.each([
  ['task count', { task_count: 'invalid' }],
  ['conversation ID', { conversation_id: 'bad/id' }],
  ['null task count', { task_count: null }],
  ['null confirmation flag', { tool_confirmation_pending: null }],
] as const)(
  'keeps blocking saved prompts after a malformed %s during a fork approval',
  async (_field, invalid) => {
    const a = await start();
    await a.status('a');
    await a.status('fork', { agent_state: 'tool_use', tool_confirmation_pending: true });
    await a.status('fork', invalid);
    const write = vi.spyOn(daemon.host, 'write');
    expect(await daemon.sessions.sendPrompt(a.id, 'Run the tests', true)).toBe(false);
    expect(write).not.toHaveBeenCalled();
    await a.status('fork');
    expect(await daemon.sessions.sendPrompt(a.id, 'Try again', false)).toBe(true);
  },
);

it('keeps a fork approval from releasing a competing claim on malformed input', async () => {
  const a = await start();
  const b = await start();
  await a.status('a');
  await b.status('b');
  await a.status('b', { tool_confirmation_pending: true });
  await a.status('b', { task_count: null });
  expect(daemon.sessions.geminiStatus(a.id)).toBeUndefined();
  expect(daemon.sessions.geminiStatus(b.id)).toBeUndefined();
  await a.status('a');
  expect(daemon.sessions.geminiStatus(b.id)?.conversationId).toBe('b');
});

it.each(['during refresh', 'after refresh'])(
  'keeps a buffered Enter out of a fork approval %s and accepts the owner’s decision',
  async (when) => {
    const a = await start();
    await a.status('a');
    const status = daemon.sessions.geminiStatus(a.id)!;
    await a.status('fork');
    const { id } = a.terminal;
    const resume = Promise.withResolvers<void>();
    let report: Promise<unknown> | undefined;
    const sent = await submitSavedAnswer(a.id, async () => {
      daemon.sessions.ownerTypes(id, '\r');
      if (when === 'during refresh')
        vi.spyOn(daemon.sessions, 'refreshAgents').mockReturnValueOnce(resume.promise);
      report = daemon.sessions.gemini.report(
        {
          ...status,
          sessionId: a.id,
          launchId: id,
          conversationId: 'fork',
          toolConfirmationPending: true,
        },
        vi.fn(),
      );
      if (when === 'after refresh') await report;
      expect(a.session()).toMatchObject({ state: 'idle', attention: null });
      daemon.sessions.ownerTypes(id, '2');
    });
    await daemon.sessions['typing'].get(id);
    resume.resolve();
    await report;
    expect(sent).toBe(false);
    expect(vi.mocked(daemon.host.write).mock.calls).toEqual([
      [id, 'Use release'],
      [id, '2'],
    ]);
    await a.status('fork');
    expect(await daemon.sessions.sendPrompt(a.id, 'Try again', false)).toBe(true);
  },
);

it('does not press Enter after Gemini detaches during a saved prompt', async () => {
  const a = await start();
  await a.status('a');
  const sent = await submitSavedAnswer(a.id, async () =>
    daemon.sessions.gemini.detach(a.terminal.id),
  );
  expect(sent).toBe(false);
  expect(daemon.host.write).toHaveBeenCalledTimes(1);
});

it('leaves a saved prompt unsubmitted when Gemini requests permission before Enter', async () => {
  const a = await start();
  await a.status('a');
  const typed = Promise.withResolvers<void>();
  const write = daemon.host.write.bind(daemon.host);
  const keys = vi.spyOn(daemon.host, 'write').mockImplementationOnce((id, data) => {
    write(id, data);
    typed.resolve();
  });
  const sent = daemon.sessions.sendPrompt(a.id, 'Run the tests', true);
  await typed.promise;
  const queued = daemon.sessions.sendPrompt(a.id, 'Then check the log', false);
  const submitted = await delayRefresh(
    () => sent,
    () => a.status('a', { agent_state: 'tool_use', tool_confirmation_pending: true }),
  );
  expect(await queued).toBe(false);
  expect(submitted).toBe(false);
  expect(keys.mock.calls).toEqual([[a.terminal.id, 'Run the tests']]);
  expect(a.session()).toMatchObject({ state: 'needs_you', attentionKind: 'permission' });
});

it('keeps end_turn until a final idle Stop, including a continuation', async () => {
  const a = await start();
  await a.status('a');
  expect((await hook('a', 'SessionStart'))?.stdout).toContain('Act in this session.');
  expect(await invoke('a')).toBeNull();
  await call('a', 'end_turn', {
    waiting_for: 'answer',
    question: 'Which branch?',
    options: ['A', 'B'],
  });
  await stop('a', { fullyIdle: false });
  expect(a.session().state).toBe('working');
  await stop('a', { continuationActive: true });
  expect(a.session()).toMatchObject({
    state: 'needs_you',
    attention: 'Which branch?',
    attentionKind: 'question',
    attentionOptions: process.platform === 'win32' ? null : ['A', 'B'],
  });
});

it('discards a canceled completion report without a reminder', async () => {
  const a = await start();
  await a.status('a');
  await invoke('a');
  await call('a', 'end_turn', {
    waiting_for: 'done',
    summary: 'Finished',
    delivered: [{ item: 'A', delivered: 'B' }],
  });
  expect(a.session().done).toBeNull();
  expect(await stop('a', { terminationReason: 'USER_CANCELED' })).toBeNull();
  expect(a.session()).toMatchObject({ state: 'idle', done: null });
});

it('asks for a missing report once and applies the final completion', async () => {
  const a = await start();
  await a.status('a');
  await invoke('a');
  const answer = await stop('a');
  expect(JSON.parse(answer!.stdout)).toMatchObject({
    decision: 'continue',
    reason: expect.stringContaining('end_turn'),
  });
  expect(a.session().state).toBe('working');
  await invoke('a');
  expect(await stop('a', { continuationActive: true })).toBeNull();
  expect(a.session().state).toBe('idle');
  await invoke('a');
  await call('a', 'end_turn', {
    waiting_for: 'done',
    summary: 'Finished',
    delivered: [{ item: 'A', delivered: 'B' }],
  });
  await stop('a');
  expect(a.session().done?.summary).toBe('Finished');
});

it('keeps only explicit Gemini requests and replies, without the attached metadata', () => {
  const file = join(home, 'transcript.jsonl');
  const created_at = '2026-12-24T00:42:32Z';
  const lines = [
    {
      type: 'USER_INPUT',
      source: 'USER_EXPLICIT',
      content: '<USER_REQUEST>\nHello\n</USER_REQUEST>\n<ADDITIONAL_METADATA>...',
    },
    { type: 'USER_INPUT', source: 'SYSTEM', content: 'injected' },
    { type: 'PLANNER_RESPONSE', source: 'MODEL', content: 'Hi' },
    { type: 'TOOL_RESULT', source: 'MODEL', content: 'irrelevant' },
  ];
  writeFileSync(
    file,
    lines.map((row) => JSON.stringify({ ...row, created_at, status: 'DONE' })).join('\n'),
  );
  expect(transcriptEntries(file, undefined, 'gemini')).toEqual([
    { role: 'user', text: 'Hello', at: Date.parse(created_at) },
    { role: 'assistant', text: 'Hi', at: Date.parse(created_at) },
  ]);
});

it('does not execute a disabled status command', async () => {
  mkdirSync(join(home, '.gemini', 'antigravity-cli'), { recursive: true });
  writeFileSync(
    settings(),
    JSON.stringify({ statusLine: { type: 'command', command: 'echo disabled', enabled: false } }),
  );
  const a = await start();
  expect(a.statusLine.stack_with_default).toBe(true);
  expect(await a.cliStatus('a')).toBe('');
  expect(a.session().agentSessionId).toBe('a');
});

it('does not allow a Gemini launch in an untrusted review worktree', async () => {
  await expect(
    daemon.sessions.create({ cwd: cwd() }, 'owner', { untrustedCode: true }),
  ).rejects.toThrow(/untrusted review/);
});

it('rejects events from a shared process without conversation metadata', async () => {
  const a = await start();
  await a.status('a');
  expect(
    await rpc.request('hooks.event', {
      agent: 'gemini',
      event: 'PreInvocation',
      sessionEnv: a.id,
      configDir: null,
      ancestors: [],
      at: Date.now(),
      payload: { hookEventName: 'PreInvocation', conversationId: 'a' },
    }),
  ).toBeNull();
  expect(a.session().state).toBe('idle');
  await expect(
    rpc.request('mcp.call', {
      caller: { sessionEnv: a.id, parentPid: 0 },
      tool: 'read_status',
      args: {},
    }),
  ).rejects.toMatchObject({ code: 'unknown_session' });
});

it.each(process.platform === 'win32' ? [false] : [false, true])(
  'routes failed checks to Gemini only with a bound conversation (bound %s)',
  async (bound) => {
    const config = await rpc.request('config.get', {});
    await rpc.request('config.set', {
      config: {
        ...config,
        hosts: { github: { ...config.hosts.github, enabled: true } },
        reviews: { ...config.reviews, ciResults: true },
      },
    });
    const a = await start();
    await a.status('a');
    await hook('a', 'SessionStart');
    expect(daemon.sessions.tracksTurns(a.id)).toBe(true);
    daemon.store.addArtifact(a.id, {
      kind: 'pr',
      title: '#5',
      url: 'https://github.com/acme/widgets/pull/5',
    });
    const initial = prRead({ body: '' });
    initial.status.checks = { total: 1, passed: 1, running: 0, failed: 0, failing: [] };
    initial.detail.checks = [{ name: 'test', state: 'passed', url: null }];
    host.answer = () => initial;
    await daemon.reviews.poll(true);
    await daemon['ciSender'].run();
    expect(a.session().state).toBe('idle');
    if (!bound) await a.status('fork');
    const failed = prRead({ body: '' });
    failed.detail.checks = [{ name: 'test', state: 'failed', url: null }];
    host.answer = () => failed;
    await daemon.reviews.poll(true);
    if (!bound) {
      expect(a.session()).toMatchObject({
        state: 'needs_you',
        attentionKind: 'review',
        attention: 'widgets #5: test failed',
      });
      return;
    }
    await daemon.reviews.poll(true);
    expect(daemon.reviews.ciDue()).toHaveLength(1);
    await daemon['ciSender'].run();
    await daemon.sessions.geminiMessages.settle();
    expect(a.session().state).toBe('idle');
    expect(readFileSync(join(home, 'a.jsonl'), 'utf8')).toContain('widgets #5');
    expect(daemon.host.buffer(a.terminal.id)).not.toContain('widgets #5');
    expect(daemon.reviews.ciDue()).toEqual([]);
  },
);

for (const [shell, rc, setup] of [
  ['bash', '.bashrc', 'PATH=/bin:/usr/bin\nagy() { "$HOME/agy" --account local "$@"; }'],
  ['bash', '.bashrc', "alias agy='command agy --account local'"],
  ['zsh', '.zshrc', "alias agy='command agy --account local'"],
  ['fish', '.config/fish/config.fish', 'function agy; command agy --account local $argv; end'],
  ['tcsh', '.tcshrc', "alias agy 'agy --account local'"],
  ['bsd-csh', '.cshrc', "alias agy 'agy --account local'"],
] as const) {
  const path = process.env.PATH?.split(delimiter)
    .map((dir) => join(dir, shell))
    .find(existsSync);
  it.skipIf(process.platform === 'win32' || !path)(
    'tracks the foreground job through a shell-local ' +
      shell +
      (setup.startsWith('alias') ? ' alias' : ' function'),
    async () => {
      shellEnv.SHELL = path;
      shellEnv.TERM = 'dumb';
      if (shell === 'fish') mkdirSync(join(home, '.config/fish'), { recursive: true });
      writeFileSync(join(home, rc), setup + '\n');
      const a = await start();
      expect(a.args.slice(0, 3)).toEqual(['--account', 'local', '--server']);
      await a.status('a');
      expect(daemon.sessions.geminiStatus(a.id)?.conversationId).toBe('a');
      const { host } = daemon;
      const { id } = a.terminal;
      const expectBusy = (busy: boolean) =>
        vi.waitFor(
          async () => {
            await host.refreshForeground();
            expect(host.runsJob(id), host.buffer(id)).toBe(busy);
          },
          { timeout: waitTimeout },
        );
      host.write(id, 'quit\r');
      await expectBusy(false);
      host.write(id, 'cat\r');
      await expectBusy(true);
      await a.status('a');
      expect(daemon.sessions.geminiStatus(a.id)).toBeUndefined();
    },
    2 * waitTimeout,
  );
}

it.each(['idle', 'working', 'permission'])(
  'leaves automatic messages out of the visible terminal while %s',
  async (state) => {
    const a = await start();
    await a.status('a');
    if (state !== 'idle') {
      await invoke('a');
      await a.status('a', {
        agent_state: state === 'permission' ? 'tool_use' : 'working',
        tool_confirmation_pending: state === 'permission',
      });
    }
    if (state === 'working') daemon.host.write(a.terminal.id, 'unfinished draft');
    if (state === 'permission') expect(a.session().attentionKind).toBe('permission');
    const write = vi.spyOn(daemon.host, 'write');
    const sent = await daemon.sessions.deliverToAgent(a.id, 'CI feedback', {
      label: { from: 'sessionhub', purpose: 'CI' },
    });
    expect(sent).toBe(process.platform !== 'win32');
    if (sent) expect(readFileSync(join(home, 'a.jsonl'), 'utf8')).toContain('CI feedback');
    expect(write).not.toHaveBeenCalled();
    if (state === 'permission') expect(a.session().attentionKind).toBe('permission');
  },
);

async function startHiddenSender(sessionId: string) {
  const program = join(home, 'agy');
  const original = readFileSync(program);
  const pidFile = join(home, 'sender.pid');
  writeProgram(
    home,
    'agy',
    'if [ "$1" = server ]; then printf "Status: running\\nMode: local\\nAuth: ok\\n"; exit; fi\necho $$ > "$HOME/sender.pid"\nexec sleep 60',
  );
  const onSubmitted = vi.fn();
  const delivery = daemon.sessions.sendBatchToAgent(sessionId, ['Follow up'], {
    label: { from: 'owner', purpose: 'comment' },
    onSubmitted,
  });
  expect(delivery).not.toBeNull();
  await waitFor(() => existsSync(pidFile));
  const pid = Number(readFileSync(pidFile, 'utf8'));
  writeFileSync(program, original);
  return { pid, onSubmitted, delivery };
}

it.skipIf(process.platform === 'win32').each(['stop', 'archive'])(
  'closes the hidden Gemini sender and requires fresh status before %s',
  async (action) => {
    const a = await start();
    await a.status('a');
    const { pid, onSubmitted, delivery } = await startHiddenSender(a.id);
    const close = () =>
      action === 'stop' ? daemon.sessions.stop(a.id) : daemon.sessions.archive(a.id, 'archive');
    await expect(close()).rejects.toThrow(/Antigravity/);
    expect(daemon.host.isAlive(a.terminal.id)).toBe(true);
    expect(isAlive(pid)).toBe(false);
    expect(onSubmitted).not.toHaveBeenCalled();
    expect(daemon.sessions.geminiMessages.pending(a.id)?.state).toBe('uncertain');
    await a.status('a');
    await close();
    expect(await Promise.race([delivery, Promise.resolve('pending')])).toBe(false);
    expect(onSubmitted).not.toHaveBeenCalled();
    expect(a.session().state).toBe(action === 'stop' ? 'ended' : 'archived');
  },
);

it.skipIf(process.platform === 'win32').each(['received', 'pending'])(
  'requires fresh status when Gemini reconnects during delivery (idle report %s)',
  async (report) => {
    const a = await start();
    await a.status('a');
    const { pid } = await startHiddenSender(a.id);
    daemon.host.kill(a.terminal.id);
    await waitFor(() => a.session().needsReopen);
    await daemon.sessions.reopen(a.id);
    const resumed = await waitForLaunch(a.id);
    const archive = () => daemon.sessions.archive(a.id, 'archive');
    expect(isAlive(pid)).toBe(true);
    if (report === 'pending') {
      await delayRefresh(
        () => resumed.status('a'),
        () => expect(archive()).rejects.toThrow(/Antigravity/),
      );
    } else await resumed.status('a');

    await expect(archive()).rejects.toThrow(/Antigravity/);
    expect(isAlive(pid)).toBe(false);
    expect(daemon.host.isAlive(resumed.terminal.id)).toBe(true);
    expect(daemon.sessions.geminiMessages.pending(a.id)?.state).toBe('uncertain');
    await resumed.status('a');
    if (report === 'pending') {
      await expect(archive()).rejects.toThrow(/Antigravity/);
      await resumed.status('a');
    }
    await archive();
    expect(a.session().state).toBe('archived');
  },
);

it.skipIf(process.platform === 'win32')(
  'resumes pending Gemini messages only on the original conversation',
  async () => {
    const a = await start();
    await a.status('a');
    expect(daemon.sessions.canAutoFix(a.id)).toBe(true);
    await a.status('fork');
    expect(daemon.sessions.canAutoFix(a.id)).toBe(false);
    const sent = daemon.sessions.deliverToAgent(a.id, 'a folded note', {
      label: { from: 'owner', purpose: 'comment' },
    });
    expect(daemon.overview(a.id).pendingDelivery?.purpose).toBe('comment');
    await a.status('a');
    expect(await sent).toBe(true);
    expect(readFileSync(join(home, 'a.jsonl'), 'utf8')).toContain('a folded note');
    expect(daemon.overview(a.id).pendingDelivery).toBeUndefined();
    expect(daemon.host.buffer(daemon.sessions.agentTerminal(a.id)!.id)).not.toContain(
      'a folded note',
    );
  },
);

it('falls back to the first confirmed invocation after a missed startup hook', async () => {
  const a = await start();
  expect(await hook('a', 'SessionStart')).toBeNull();
  await a.status('a');
  expect((await invoke('a'))?.stdout).toContain('Act in this session.');
  await call('a', 'end_turn', { waiting_for: 'external', waiting_on: 'the build' });
  await stop('a');
  expect(a.session()).toMatchObject({ state: 'waiting', attention: 'the build' });
});

it.each([{ task_count: null }, { tool_confirmation_pending: null }, { subagents: null }])(
  'requires fresh shutdown evidence after an explicit null in %j',
  async (invalid) => {
    const a = await start();
    await a.status('a');
    const check = daemon.sessions.gemini.stopCheck(a.id);
    expect(check()?.agentState).toBe('idle');
    await a.status('a', invalid);
    expect(check()).toBeUndefined();
    await a.status('a');
    expect(check()).toMatchObject({ taskCount: 0, toolConfirmationPending: false });
  },
);

it('treats a blank or malformed visible status as unavailable', async () => {
  const a = await start();
  await a.status('a');
  await a.status('');
  expect(daemon.sessions.geminiStatus(a.id)).toBeUndefined();
  await a.status('a');
  expect(daemon.sessions.geminiStatus(a.id)?.conversationId).toBe('a');
  await a.status('a', { task_count: 'invalid' });
  expect(daemon.sessions.geminiStatus(a.id)).toBeUndefined();
});

it.each([true, false])(
  'rejects late status after the client exits and the shell runs a new job (bound %s)',
  async (bound) => {
    const a = await start();
    if (bound) await a.status('a');
    daemon.host.write(a.terminal.id, 'quit\r');
    await waitFor(() => !daemon.sessions.agentRunning(a.id));
    daemon.host.write(a.terminal.id, 'cat\r');
    await waitFor(() => daemon.sessions.agentRunning(a.id));
    await a.status('a');
    expect(daemon.sessions.geminiStatus(a.id)).toBeUndefined();
    await expect(call('a', 'read_status', {})).rejects.toMatchObject({ code: 'unknown_session' });
  },
);

it('refuses a saved prompt when another program replaces Gemini in the shell', async () => {
  const a = await start();
  await a.status('a');
  daemon.host.write(a.terminal.id, 'quit\r');
  await waitFor(() => !daemon.sessions.agentRunning(a.id));
  daemon.host.write(a.terminal.id, 'cat\r');
  await waitFor(() => daemon.sessions.agentRunning(a.id));
  const write = vi.spyOn(daemon.host, 'write');
  expect(await daemon.sessions.sendPrompt(a.id, 'Private draft', true)).toBe(false);
  expect(write).not.toHaveBeenCalled();
  expect(a.session().state).not.toBe('working');
});

it.skipIf(process.platform === 'win32')(
  'rejects a stale click even when the replacement Gemini question has identical choices',
  async () => {
    const a = await start();
    await a.status('a');
    await askWhichBranch();
    const displayed = (await rpc.request('overview.get', { sessionId: a.id })).session;
    await askWhichBranch();
    const choose = (questionId?: string) =>
      rpc.request('sessions.choose', { sessionId: a.id, option: 0, questionId });
    expect(await choose(displayed.questionId)).toBe(false);
    expect(await choose()).toBe(false);
    expect(daemon.sessions.geminiMessages.pending(a.id)).toBeUndefined();
    const current = (await rpc.request('sessions.list', {})).find((s) => s.id === a.id)!;
    expect(current.questionId).toBeTruthy();
    expect(current.questionId).not.toBe(displayed.questionId);
    expect(await choose(current.questionId)).toBe(true);
  },
);

it.skipIf(process.platform === 'win32')(
  'sends an answer once to the original Gemini conversation',
  async () => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    const { text } = await call('a', 'end_turn', {
      waiting_for: 'answer',
      question: 'Which branch?',
      options: ['main', 'release'],
    });
    expect(text).toContain('Which branch?');
    expect(text).toContain('button');
    await stop('a');
    expect(a.session()).toMatchObject({
      state: 'needs_you',
      attentionKind: 'question',
      attention: 'Which branch?',
      attentionOptions: ['main', 'release'],
    });
    const { questionId } = daemon.overview(a.id).session;
    expect(await rpc.request('sessions.choose', { sessionId: a.id, option: 0, questionId })).toBe(
      true,
    );
    expect(await rpc.request('sessions.choose', { sessionId: a.id, option: 1, questionId })).toBe(
      false,
    );
    await daemon.sessions.geminiMessages.settle();
    expect(readFileSync(join(home, 'a.jsonl'), 'utf8')).toContain('main');
    expect(daemon.host.buffer(a.terminal.id)).not.toContain('Sent through sessionhub');
  },
);

it('refuses to type a previously saved answer option in a fork', async () => {
  const a = await start();
  await a.status('a');
  daemon.store.updateSession(a.id, {
    state: 'needs_you',
    attentionKind: 'question',
    attention: 'Which branch?',
    attentionOptions: ['original-only', 'other'],
  });
  await a.status('fork');
  expect(await chooseOption(a.id, 0)).toBe(false);
  expect(a.session().attention).toBe('Which branch?');
  expect(daemon.host.buffer(a.terminal.id)).not.toContain('original-only');
});

it.each(['NO_TOOL_CALL', 'USER_CANCELED'])(
  'finishes the original turn on %s while a fork is visible',
  async (terminationReason) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await call('a', 'end_turn', { waiting_for: 'answer', question: 'Which branch?' });
    await a.status('fork');
    await stop('fork');
    expect(a.session().state).toBe('working');
    expect(await stop('a', { terminationReason })).toBeNull();
    expect(a.session().state).toBe(terminationReason === 'USER_CANCELED' ? 'idle' : 'needs_you');
    expect(daemon.sessions.geminiStatus(a.id)).toBeUndefined();
    await a.status('a');
    await invoke('a');
    expect((await stop('a'))?.stdout).toContain('end_turn');
  },
);

it.each(['', '{', 'null'])(
  'withdraws a binding after invalid status stdin %j and preserves owner output',
  async (input) => {
    mkdirSync(join(home, '.gemini', 'antigravity-cli'), { recursive: true });
    writeFileSync(
      settings(),
      JSON.stringify({
        statusLine: {
          type: 'command',
          command: 'node -e "process.stdout.write(\'owner \'); process.stdin.pipe(process.stdout)"',
        },
      }),
    );
    const a = await start();
    await a.status('a');
    expect(await a.rawStatus(input)).toBe('owner ' + input);
    expect(daemon.sessions.geminiStatus(a.id)).toBeUndefined();
  },
);

it.each([{ agent_state: 'working' }, { agent_state: 'tool_use', tool_confirmation_pending: true }])(
  'ignores $agent_state updates while two terminals claim a completed conversation',
  async (sample) => {
    const owner = await start();
    const other = await start();
    await owner.status('original');
    await other.status('other');
    await invoke('original');
    await call('original', 'end_turn', {
      waiting_for: 'done',
      summary: 'Finished',
      delivered: [{ item: 'A', delivered: 'B' }],
    });
    await stop('original');
    await owner.status('original');
    const { done, transcriptPath } = owner.session();
    expect(done?.summary).toBe('Finished');

    await other.status('original', sample);
    await owner.status('original', {
      ...sample,
      transcript_path: resolve(home, 'ambiguous.jsonl'),
    });
    expect(daemon.sessions.geminiStatus(owner.id)).toBeUndefined();
    expect(owner.session()).toMatchObject({ state: 'idle', attention: null, done, transcriptPath });
    expect(other.session()).toMatchObject({
      state: 'idle',
      attention: null,
      agentSessionId: 'other',
    });
    expect(daemon.sessions.gemini.activeTurn(owner.id)).toBeUndefined();

    await other.status('other');
    await owner.status('original', sample);
    expect(owner.session()).toMatchObject({
      state: sample.tool_confirmation_pending ? 'needs_you' : 'working',
      done: null,
    });
  },
);

it('ignores idle updates during a duplicate claim until the owner reports idle alone', async () => {
  const owner = await start();
  const other = await start();
  await owner.status('original');
  await invoke('original');
  await call('original', 'end_turn', { waiting_for: 'answer', question: 'Continue?' });
  await stop('original');
  await other.status('original');
  await owner.status('original');
  await other.status('other');
  await owner.status('original', { agent_state: 'working' });
  expect(owner.session()).toMatchObject({ state: 'needs_you', attention: 'Continue?' });
  await owner.status('original');
  await owner.status('original', { agent_state: 'working' });
  expect(owner.session()).toMatchObject({ state: 'working', attention: null });
});

it.each(['before', 'during', 'pending on entry', 'pending on exit', 'pending claim'])(
  'requires fresh idle for Gemini Stop and restart after a duplicate claim (%s)',
  async (timing) => {
    const a = await start();
    const b = await start();
    await a.status('a');
    await b.status('b');
    writeFileSync(
      join(home, 'a.jsonl'),
      JSON.stringify({
        type: 'USER_INPUT',
        source: 'USER_EXPLICIT',
        status: 'DONE',
        content: 'hi',
      }) + '\n',
    );
    const ready = daemon.sessions.gemini.restartCheck(a.session());
    const current = daemon.sessions.gemini.stopCheck(a.id);
    expect(ready()).toBe(true);
    expect(current()?.agentState).toBe('idle');

    const claim = () => b.status('a', { agent_state: 'working' });
    const leave = () => b.status('b');
    const idle = () => a.status('a');
    if (timing === 'pending claim') {
      await delayRefresh(claim, async () => {
        expect.soft(ready()).toBe(false);
        expect.soft(current()).toBeUndefined();
        await idle();
      });
      await leave();
    } else if (timing === 'pending on entry') {
      await delayRefresh(idle, async () => {
        await claim();
        await leave();
      });
    } else {
      await claim();
      if (timing === 'during') await idle();
      if (timing === 'pending on exit') await delayRefresh(idle, leave);
      else await leave();
    }

    expect.soft(ready()).toBe(false);
    expect(current()).toBeUndefined();
    await idle();
    expect(ready()).toBe(true);
    expect(current()?.agentState).toBe('idle');
  },
);

it('ignores a duplicate claim from a detached Gemini client', async () => {
  const a = await start();
  const b = await start();
  await a.status('a');
  await b.status('b');
  daemon.sessions.gemini.detach(b.terminal.id);
  await b.status('a', { agent_state: 'working', subagents: [{ status: 'running' }] });
  expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  const current = daemon.sessions.gemini.stopCheck(a.id);
  expect(current()?.agentState).toBe('idle');
});

it('discards a canceled turn while another client shows the same conversation', async () => {
  const a = await start();
  const b = await start();
  await a.status('a');
  await b.status('b');
  await invoke('b');
  await call('b', 'end_turn', {
    waiting_for: 'done',
    summary: 'Canceled work',
    delivered: [{ item: 'A', delivered: 'B' }],
  });
  await a.status('b');
  expect(await stop('b', { terminationReason: 'USER_CANCELED' })).toBeNull();
  await expect(call('b', 'read_status', {})).rejects.toMatchObject({ code: 'unknown_session' });
  await a.status('a');
  await invoke('b');
  const reminder = await stop('b');
  expect(b.session().done).toBeNull();
  expect(reminder?.stdout).toContain('end_turn');
  expect(a.session()).toMatchObject({ state: 'idle', agentSessionId: 'a' });
});

it.each([{ task_count: 1 }, { subagents: [{ status: 'running' }] }])(
  'keeps the session and checkout while Gemini has background work (%j)',
  async (background) => {
    const a = await start();
    await a.status('a', background);
    await expect(
      rpc.request('sessions.archive', { sessionId: a.id, running: 'archive' }),
    ).rejects.toThrow(/Antigravity/);
    expect(a.session().state).not.toBe('archived');
    expect(daemon.sessions.agentRunning(a.id)).toBe(true);
  },
);

it('refuses to archive on an idle sample from before a new Gemini invocation', async () => {
  const a = await start();
  await a.status('a');
  await invoke('a');
  await expect(daemon.sessions.archive(a.id, 'archive')).rejects.toThrow(/Antigravity/);
  expect(a.session().state).toBe('working');
  expect(daemon.host.isAlive(a.terminal.id)).toBe(true);
});

it.skipIf(process.platform === 'win32')(
  'refuses Stop after an idle report until Gemini finishes the delivered follow-up',
  async () => {
    const a = await start();
    await a.status('a');
    const sent = await daemon.sessions.deliverToAgent(a.id, 'Follow up', {
      label: { from: 'owner', purpose: 'comment' },
    });
    expect(sent).toBe(true);
    await expect(daemon.sessions.stop(a.id)).rejects.toThrow(/Antigravity/);
    expect(daemon.host.isAlive(a.terminal.id)).toBe(true);
    await a.status('a');
    await expect(daemon.sessions.stop(a.id)).rejects.toThrow(/Antigravity/);
    expect(daemon.host.isAlive(a.terminal.id)).toBe(true);
    await stop('a');
    await a.status('a');
    await daemon.sessions.stop(a.id);
    expect(a.session().state).toBe('ended');
  },
);

it('stops only the confirmed idle Gemini conversation', async () => {
  const a = await start();
  const b = await start();
  await a.status('a');
  await b.status('b', { agent_state: 'working' });
  await rpc.request('sessions.stop', { sessionId: a.id });
  expect(a.session().state).toBe('ended');
  expect(daemon.sessions.agentRunning(b.id)).toBe(true);
  await rpc.request('sessions.archive', { sessionId: a.id, running: 'archive' });
  expect(a.session().state).toBe('archived');
});

it.each(['restart', 'disconnect during restart', 'disconnect', 'disconnect before check-in'])(
  'returns a decision to the owner and releases the reviewer slot after %s',
  async (cause) => {
    const author = await start();
    await author.status('author');
    const { id: projectId } = daemon.projects.create({ name: 'Parser', fromSessionId: author.id });
    try {
      daemon.projects.review(projectId, {
        kind: 'publish',
        requestId: 'first',
        summary: 'Parser',
        sections: [{ id: 'api', title: 'API', notes: '', body: 'v1', global: true }],
        links: [],
        steps: [],
        phases: [],
      });
      daemon.projects.setAutopilot({
        projectId,
        enabled: true,
        prompt: null,
        limit: 1,
        decisionMode: 'delegated',
      });
      const section = daemon.projects.get(projectId).design!.sections[0]!;
      const decision = daemon.projects.review(
        projectId,
        {
          kind: 'propose',
          proposal: {
            title: 'Upgrade',
            reason: 'Add fields',
            alternatives: 'v1',
            consequences: 'Update callers',
            sections: [
              {
                sectionId: section.id,
                baseRevision: 1,
                title: 'API',
                notes: '',
                body: 'v2',
                global: true,
              },
            ],
            plan: [],
            links: [],
          },
        },
        author.id,
      )!;
      const assigned = () =>
        daemon.store.listSessions().find((s) => daemon.projects.reviews.isReviewer(s.id));
      await waitFor(() => !!assigned() && !!daemon.sessions.agentTerminal(assigned()!.id));
      const reviewer = await waitForLaunch(assigned()!.id);
      if (cause === 'disconnect before check-in') {
        daemon.host.kill(reviewer.terminal.id);
        await waitFor(() => reviewer.session().needsReopen);
        expect(daemon.projects.get(projectId).design!.decisions[0]?.reviewing).toBe(false);
        expect(daemon.projects.startingSessions(projectId)).toBe(0);
        return;
      }
      await reviewer.status('review');
      await invoke('review');
      expect(daemon.projects.reviews.of(reviewer.id)?.decisionId).toBe(decision.id);
      if (cause === 'restart' || cause === 'disconnect during restart') {
        rpc.close();
        await daemon.stop();
        await boot();
      } else {
        daemon.host.kill(reviewer.terminal.id);
      }
      const archive = vi.spyOn(daemon.sessions, 'archive');
      const reconnect = async (previous: string) => {
        await waitFor(() => {
          const current = daemon.sessions.agentTerminal(reviewer.id);
          return !!current && current.id !== previous && !reviewer.session().needsReopen;
        });
        const resumed = await waitForLaunch(reviewer.id);
        expect(daemon.projects.startingSessions(projectId)).toBe(1);
        expect(resumed.args).toContain('review');
        expect(resumed.args).not.toContain('--prompt-interactive');
        expect(daemon.projects.reviews.of(reviewer.id)).toBeUndefined();
        await resumed.status('review');
        expect(archive).not.toHaveBeenCalled();
        return resumed;
      };
      let resumed = await reconnect(reviewer.terminal.id);
      expect(daemon.projects.get(projectId).design!.decisions[0]?.reviewing).toBe(false);
      if (cause === 'disconnect during restart') {
        daemon.host.kill(resumed.terminal.id);
        daemon.projects.review(projectId, { kind: 'accept', decisionId: decision.id, revision: 1 });
        resumed = await reconnect(resumed.terminal.id);
        archive.mockRejectedValueOnce(new Error('Cannot confirm stop'));
      }
      await resumed.status('review');
      if (cause === 'disconnect during restart')
        expect(daemon.projects.startingSessions(projectId)).toBe(1);
      await waitFor(
        () =>
          reviewer.session().state === 'archived' &&
          daemon.projects.startingSessions(projectId) === 0,
      );
    } finally {
      await daemon.projects.deleteProject(projectId);
    }
  },
  2 * waitTimeout,
);

it('keeps a detached Gemini conversation available for reconnect', async () => {
  const a = await start();
  await a.status('a', { agent_state: 'working' });
  const terminal = daemon.sessions.agentTerminal(a.id)!;
  daemon.host.kill(terminal.id);
  await daemon.host.waitForExit(terminal.id, 2000);
  await vi.waitFor(() => expect(a.session().needsReopen).toBe(true));
  expect(a.session().state).not.toBe('ended');
  await expect(
    rpc.request('sessions.archive', { sessionId: a.id, running: 'archive' }),
  ).rejects.toThrow(/Antigravity/);
  expect(a.session().agentSessionId).toBe('a');
  await rpc.request('sessions.reopen', { sessionId: a.id });
  const args = await waitForAgentArgs(() =>
    daemon.host.buffer(daemon.sessions.agentTerminal(a.id)!.id),
  );
  expect(args[args.indexOf('--conversation') + 1]).toBe('a');
  expect(args).not.toContain('--prompt-interactive');
});

it('waits for a surviving subagent before recovering the first Gemini assignment', async () => {
  const a = await start();
  await a.status('a');
  await invoke('a');
  await stop('a', { terminationReason: 'USER_CANCELED', fullyIdle: false });
  writeFileSync(join(home, 'a.jsonl'), '');
  await a.status('a', { subagents: [{ status: 'running' }] });
  const ready = daemon.sessions.gemini.restartCheck(a.session(), true);
  expect(ready()).toBe(false);
  await a.status('a', { subagents: [{ status: 'completed' }] });
  expect(ready()).toBe(true);
});

it.skipIf(process.platform === 'win32').each(['empty', 'late', 'input', 'changed', 'replaced'])(
  'recovers the first Gemini assignment only with a safe transcript (%s)',
  async (mode) => {
    const { id: projectId } = daemon.projects.create({ name: 'Parser' });
    daemon.projects.changePlan({
      projectId,
      changes: [{ kind: 'add', title: 'Docs', after: null, sessionId: null }],
    });
    const step = daemon.projects.get(projectId).steps[0]!;
    const { id } = await rpc.request('sessions.create', {
      cwd: cwd(),
      projectId,
      stepIds: [step.id],
    });
    const first = await waitForLaunch(id);
    const file = join(home, 'first.jsonl');
    const input =
      JSON.stringify({
        type: 'USER_INPUT',
        source: 'USER_EXPLICIT',
        status: 'DONE',
        content: 'Owner message',
      }) + '\n';
    if (mode !== 'late') writeFileSync(file, mode === 'input' ? input : '');
    await first.status('first', mode === 'late' ? { transcript_path: null } : {});
    expect(first.session().state).toBe('idle');
    const restart = async () => {
      rpc.close();
      await daemon.stop();
      await boot();
      await waitFor(() => !first.session().needsReopen);
      const resumed = await waitForLaunch(id);
      expect(resumed.args).toContain('first');
      return async (transcriptPath: string | null, agentState = 'idle') => {
        await rpc.request('gemini.status', {
          sessionId: id,
          launchId: resumed.terminal.id,
          conversationId: 'first',
          transcriptPath,
          agentState,
          taskCount: 0,
          toolConfirmationPending: false,
          searchPath: env().PATH,
        });
        await daemon.sessions.geminiMessages.settle();
      };
    };
    const status = await restart();
    expect(daemon.sessions.hasPendingPrompt(id)).toBe(true);
    if (mode === 'late') {
      await status(null);
      await status(file);
      expect(daemon.sessions.hasPendingPrompt(id)).toBe(true);
      expect(existsSync(file)).toBe(false);
      writeFileSync(file, '');
    }
    if (mode === 'changed') writeFileSync(file, input);
    if (mode === 'replaced') {
      renameSync(file, file + '.old');
      writeFileSync(file, '');
    }
    if (mode !== 'late') {
      const before = readFileSync(file, 'utf8');
      await status(file);
      expect(readFileSync(file, 'utf8')).toBe(before);
    }
    await status(file);
    if (mode === 'changed' || mode === 'input' || mode === 'replaced') {
      expect(readFileSync(file, 'utf8')).toBe(mode === 'replaced' ? '' : input);
      expect(daemon.sessions.hasPendingPrompt(id)).toBe(false);
      return;
    }
    const receipt = readFileSync(file, 'utf8');
    expect(receipt.match(/\[sessionhub restart\]/g)).toHaveLength(1);
    expect(receipt).toContain(step.id);
    await status(file);
    expect(daemon.sessions.hasPendingPrompt(id)).toBe(true);
    const again = await restart();
    await again(file);
    expect(daemon.sessions.hasPendingPrompt(id)).toBe(true);
    if (mode === 'late') await again(file, 'working');
    else await invoke('first');
    expect(daemon.sessions.hasPendingPrompt(id)).toBe(false);
    await again(file);
    expect(readFileSync(file, 'utf8')).toBe(receipt);
  },
);

it
  .skipIf(process.platform === 'win32')
  .each([
    'working',
    'reviewing',
    'idle',
    'overlapping idle',
    'canceled',
    'completed',
    'task',
    'permission',
    'resumed',
    'changed',
  ])('handles Gemini state %s after a daemon restart', async (mode) => {
  const a = await start();
  await a.status('a');
  await invoke('a');
  const file = join(home, 'a.jsonl');
  const input =
    JSON.stringify({
      type: 'USER_INPUT',
      source: 'USER_EXPLICIT',
      status: 'DONE',
      content:
        mode === 'resumed'
          ? '<USER_REQUEST>\n[sessionhub restart] Check what already finished.\n</USER_REQUEST>'
          : 'hi',
    }) +
    '\n' +
    (mode === 'canceled' || mode === 'completed'
      ? JSON.stringify({
          type: 'PLANNER_RESPONSE',
          status: mode === 'completed' ? 'DONE' : 'CANCELED',
        }) + '\n'
      : '');
  writeFileSync(file, input);
  const old = daemon.sessions.agentTerminal(a.id)!.id;
  rpc.close();
  await daemon.stop();
  await boot();
  await vi.waitFor(() => expect(daemon.sessions.agentTerminal(a.id)?.id).not.toBe(old));
  const terminal = daemon.sessions.agentTerminal(a.id)!;
  const args = await waitForAgentArgs(() => daemon.host.buffer(terminal.id));
  expect(args[args.indexOf('--conversation') + 1]).toBe('a');
  const status = {
    sessionId: a.id,
    launchId: terminal.id,
    conversationId: 'a',
    transcriptPath: file,
    agentState: mode === 'working' || mode === 'reviewing' ? mode : 'idle',
    taskCount: mode === 'task' ? 1 : 0,
    toolConfirmationPending: mode === 'permission',
    searchPath: env().PATH,
  };
  if (mode === 'changed') writeFileSync(file, input + input.replace('hi', 'another prompt'));
  const before = readFileSync(file, 'utf8');
  if (mode === 'overlapping idle') {
    const foreground = Promise.withResolvers<void>();
    const refresh = vi
      .spyOn(daemon.sessions, 'refreshAgents')
      .mockImplementationOnce(() => daemon.host.refreshForeground())
      .mockReturnValue(foreground.promise);
    await rpc.request('gemini.status', status);
    const repeated = daemon.sessions.gemini.report(status, vi.fn());
    refresh.mockRestore();
    foreground.resolve();
    await repeated;
  } else await rpc.request('gemini.status', status);
  if (mode === 'working' || mode === 'reviewing') expect(a.session().state).toBe('working');
  await rpc.request('gemini.status', {
    ...status,
    agentState: 'idle',
    taskCount: 0,
    toolConfirmationPending: false,
  });
  if (mode === 'idle' || mode === 'overlapping idle') {
    await vi.waitFor(() => expect(readFileSync(file, 'utf8')).toContain('[sessionhub restart]'), {
      timeout: 3000,
    });
    await daemon.sessions.geminiMessages.settle();
    expect(readFileSync(file, 'utf8').match(/\[sessionhub restart\]/g)).toHaveLength(1);
  } else {
    await daemon.sessions.geminiMessages.settle();
    expect(readFileSync(file, 'utf8')).toBe(before);
  }
});

it.each([{ agentState: 'working' }, { taskCount: 1 }, { toolConfirmationPending: true }])(
  'blocks a restart reminder while a new Gemini report is pending (%j)',
  async (change) => {
    const a = await start();
    await a.status('a');
    writeFileSync(
      join(home, 'a.jsonl'),
      JSON.stringify({
        type: 'USER_INPUT',
        source: 'USER_EXPLICIT',
        status: 'DONE',
        content: 'hi',
      }) + '\n',
    );
    const ready = daemon.sessions.gemini.restartCheck(a.session());
    expect(ready()).toBe(true);
    await delayRefresh(
      () =>
        rpc.request('gemini.status', {
          ...daemon.sessions.geminiStatus(a.id)!,
          sessionId: a.id,
          launchId: a.terminal.id,
          ...change,
        }),
      async () => {
        expect.soft(ready()).toBe(false);
      },
    );
    expect(ready()).toBe(false);
  },
);

it('does not send an interrupt to a fork', async () => {
  const a = await start();
  await a.status('a');
  await a.status('fork');
  await expect(rpc.request('sessions.stop', { sessionId: a.id })).rejects.toThrow(/Antigravity/);
  expect(a.session().state).not.toBe('ended');
});

it('clears a detached permission prompt without treating it as a stopped conversation', async () => {
  const a = await start();
  await a.status('a', { tool_confirmation_pending: true });
  expect(a.session().attentionKind).toBe('permission');
  daemon.host.write(a.terminal.id, 'quit\r');
  await waitFor(() => a.session().needsReopen);
  expect(daemon.host.isAlive(a.terminal.id)).toBe(true);
  expect(a.session()).toMatchObject({ state: 'idle', attention: null, agentSessionId: 'a' });
  await expect(daemon.sessions.archive(a.id, 'archive')).rejects.toThrow(/Antigravity/);
  await daemon.sessions.reopen(a.id);
  const resumed = await waitForLaunch(a.id);
  await resumed.status('a', { tool_confirmation_pending: true });
  expect(a.session().attentionKind).toBe('permission');
});

it.each([
  'approval first',
  'idle first',
  'idle then working',
  'confirmed idle first',
  'idle then late Stop',
])('restores an unanswered question after reconnecting to an approval (%s)', async (order) => {
  const a = await start();
  await a.status('a');
  await askWhichBranch();
  const { questionId, attentionOptions } = daemon.overview(a.id).session;
  await detachGemini(a);
  await daemon.sessions.reopen(a.id);
  const resumed = await waitForLaunch(a.id);
  if (order !== 'approval first') await resumed.status('a');
  if (order === 'confirmed idle first') await resumed.status('a');
  if (order === 'idle then late Stop') {
    await resumed.status('a');
    await stop('a');
  }
  if (order === 'idle then working') await resumed.status('a', { agent_state: 'working' });
  await resumed.status('a', { agent_state: 'tool_use', tool_confirmation_pending: true });
  expect(a.session().attentionKind).toBe('permission');
  expect((await daemon.sessions.restartStatus()).safe).toBe(false);
  await resumed.status('a');
  expect(daemon.overview(a.id).session).toMatchObject({
    state: 'needs_you',
    attentionKind: 'question',
    attention: 'Which branch?',
    attentionOptions,
    questionId,
  });
  expect((await daemon.sessions.restartStatus()).safe).toBe(true);
});

async function restartWithoutDetach(a: Awaited<ReturnType<typeof start>>) {
  vi.spyOn(daemon.sessions.gemini, 'detach').mockImplementation(() => {});
  rpc.close();
  await daemon.stop();
  await boot();
  await waitFor(() => !a.session().needsReopen);
  return waitForLaunch(a.id);
}

it.each(['idle', 'another approval', 'new invocation', 'answered'])(
  'recovers only unanswered questions after a daemon crash during approval (%s)',
  async (next) => {
    const a = await start();
    await a.status('a');
    await askWhichBranch();
    const { questionId, attentionOptions } = daemon.overview(a.id).session;
    const subagents = [{ status: 'running' }];
    await a.status('a', { subagents, tool_confirmation_pending: true });
    expect(a.session()).toMatchObject({ attentionKind: 'permission', attentionOptions: null });
    if (next === 'new invocation') await invoke('a');
    if (next === 'answered') {
      await a.status('a', { subagents });
      daemon.sessions.ownerTypes(a.terminal.id, 'Use main\r');
    }

    const resumed = await restartWithoutDetach(a);
    if (next === 'another approval') {
      await resumed.status('a', { tool_confirmation_pending: true });
      expect(a.session().attentionKind).toBe('permission');
      expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    }
    await resumed.status('a');
    await resumed.status('a');
    if (next === 'new invocation' || next === 'answered') {
      expect(a.session()).toMatchObject({ attention: null, attentionOptions: null });
      return;
    }
    expect(daemon.overview(a.id).session).toMatchObject({
      state: 'needs_you',
      attentionKind: 'question',
      attention: 'Which branch?',
      attentionOptions,
      questionId,
    });
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it.each(['original', 'replacement'])(
  'matches a recovered choice to the hidden question after a daemon crash (%s)',
  async (question) => {
    const { a, writeReceipt } = await uncertainDelivery();
    const submittedAt = Date.now();
    if (question === 'replacement') await askWhichBranch();
    const { questionId } = daemon.overview(a.id).session;
    const approval = { subagents: [{ status: 'running' }], tool_confirmation_pending: true };
    await a.status('a', approval);
    const resumed = await restartWithoutDetach(a);
    writeReceipt(submittedAt);
    await resumed.status('a', approval);
    await daemon.sessions.geminiMessages.settle();
    expect(daemon.sessions.geminiMessages.pending(a.id)).toBeUndefined();
    expect(a.session().attentionKind).toBe('permission');
    await resumed.status('a');
    expect((await daemon.sessions.restartStatus()).safe).toBe(question === 'replacement');
    await stop('a');
    expect(daemon.overview(a.id).session).toMatchObject(
      question === 'replacement'
        ? { questionId, attention: 'Which branch?', attentionOptions: ['main', 'release'] }
        : { attention: null, attentionOptions: null },
    );
  },
);

it.each([
  { report: 'question', finish: 'idle' },
  { report: 'question', finish: 'Stop' },
  { report: 'question', finish: 'detach' },
  { report: 'question', finish: 'new input' },
  { report: 'question', finish: 'new invocation' },
  { report: 'wait', finish: 'idle' },
  { report: 'wait', finish: 'Stop' },
])(
  'keeps a reconnected $report hidden while a subagent runs until $finish',
  async ({ report, finish }) => {
    const a = await start();
    await a.status('a');
    if (report === 'question') await askWhichBranch();
    else {
      await invoke('a');
      await call('a', 'end_turn', { waiting_for: 'external', waiting_on: 'the build' });
      await stop('a');
    }
    const { state, attention, attentionKind, attentionOptions, questionId, waitingSince } =
      daemon.overview(a.id).session;
    await detachGemini(a);
    await daemon.sessions.reopen(a.id);
    const resumed = await waitForLaunch(a.id);
    await resumed.status('a');
    const running = { subagents: [{ status: 'running' }] };
    for (const approval of [false, true, false]) {
      await resumed.status('a', { ...running, tool_confirmation_pending: approval });
      const listed = await rpc.request('sessions.list', {});
      expect(listed.find((s) => s.id === a.id)).toMatchObject(
        approval
          ? { state: 'needs_you', attentionKind: 'permission', attentionOptions: null }
          : { state: 'working', attention: null, attentionOptions: null },
      );
      expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    }
    if (finish === 'new input' || finish === 'new invocation') {
      if (finish === 'new input') daemon.sessions.ownerTypes(resumed.terminal.id, 'Use main\r');
      else await invoke('a');
      await resumed.status('a', running);
      await call('a', 'end_turn', completionReport);
      await stop('a');
      expect(a.session()).toMatchObject({
        state: 'idle',
        attention: null,
        attentionOptions: null,
        done: { summary: 'Finished' },
      });
      return;
    }
    if (finish === 'Stop') await stop('a');
    else if (finish === 'detach') await detachGemini(resumed);
    else await resumed.status('a', { subagents: [{ status: 'completed' }] });
    expect(daemon.overview(a.id).session).toMatchObject({
      state,
      attention,
      attentionKind,
      attentionOptions,
      waitingSince,
      ...(questionId && finish !== 'detach' ? { questionId } : {}),
    });
  },
);

it('replaces a saved question when the owner submits input during reconnect', async () => {
  const a = await start();
  await a.status('a');
  await askWhichBranch();
  await detachGemini(a);
  await daemon.sessions.reopen(a.id);
  const resumed = await waitForLaunch(a.id);
  await resumed.status('a');
  daemon.sessions.ownerTypes(resumed.terminal.id, 'Use main\r');
  await resumed.status('a', { agent_state: 'tool_use', tool_confirmation_pending: true });
  expect(a.session().attentionKind).toBe('permission');
  await resumed.status('a', { agent_state: 'working' });
  await call('a', 'end_turn', completionReport);
  await stop('a');
  expect(a.session()).toMatchObject({
    state: 'idle',
    attention: null,
    done: { summary: 'Finished' },
  });
});

it('keeps a question visible when the client detaches and reconnects', async () => {
  const a = await start();
  await a.status('a');
  daemon.store.updateSession(a.id, {
    state: 'needs_you',
    attention: 'Which one?',
    attentionKind: 'question',
  });
  daemon.host.write(a.terminal.id, 'quit\r');
  await waitFor(() => a.session().needsReopen);
  await daemon.sessions.reopen(a.id);
  const resumed = await waitForLaunch(a.id);
  await resumed.status('a');
  expect(a.session()).toMatchObject({
    state: 'needs_you',
    attention: 'Which one?',
    needsReopen: false,
  });
});

it.skipIf(process.platform === 'win32').each(['stop', 'archive'])(
  'keeps Gemini answer choices when %s fails while a question arrives',
  async (action) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    const close = () =>
      action === 'stop' ? daemon.sessions.stop(a.id) : daemon.sessions.archive(a.id, 'archive');
    await expect(
      delayRefresh(close, async () => {
        const { text } = await call('a', 'end_turn', {
          waiting_for: 'answer',
          question: 'Which branch?',
          options: ['main', 'release'],
        });
        expect.soft(text).toContain('button');
        await stop('a');
        await a.status('a', { task_count: 1 });
        expect.soft(await chooseOption(a.id, 0)).toBe(false);
      }),
    ).rejects.toThrow(/Antigravity/);

    await a.status('a');
    expect(daemon.overview(a.id).session).toMatchObject({
      state: 'needs_you',
      attention: 'Which branch?',
      attentionOptions: ['main', 'release'],
    });
    expect(await chooseOption(a.id, 1)).toBe(true);
    await daemon.sessions.geminiMessages.settle();
    expect(readFileSync(join(home, 'a.jsonl'), 'utf8')).toContain('release');
  },
);

it('keeps the original conversation when the server disappears before archive', async () => {
  const a = await start();
  await a.status('a');
  writeProgram(home, 'agy', 'echo "Status: inactive"');
  await expect(daemon.sessions.archive(a.id, 'archive')).rejects.toThrow(/Antigravity/);
  expect(a.session()).toMatchObject({ state: 'idle', agentSessionId: 'a' });
  expect(daemon.host.isAlive(a.terminal.id)).toBe(true);
});

it('requires fresh Gemini status after completion even if idle was sampled during the turn', async () => {
  const a = await start();
  await a.status('a');
  await invoke('a');
  await a.status('a');
  await stop('a', { continuationActive: true });
  expect(a.session().state).toBe('idle');
  await expect(daemon.sessions.archive(a.id, 'archive')).rejects.toThrow(/Antigravity/);
  await a.status('a');
  await daemon.sessions.archive(a.id, 'archive');
  expect(a.session().state).toBe('archived');
});

it.each(['NO_TOOL_CALL', 'USER_CANCELED', 'ERROR'])(
  'requires fresh Gemini status after a turn ends with %s',
  async (terminationReason) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await call('a', 'end_turn', { waiting_for: 'answer', question: 'Continue?' });
    await stop('a', { terminationReason });
    expect(a.session().state).toBe(terminationReason === 'NO_TOOL_CALL' ? 'needs_you' : 'idle');

    await expect(daemon.sessions.stop(a.id)).rejects.toThrow(/Antigravity/);
    await a.status('a', { task_count: 1 });
    await expect(daemon.sessions.archive(a.id, 'archive')).rejects.toThrow(/Antigravity/);
    await a.status('a', { subagents: [{ status: 'running' }] });
    await expect(daemon.sessions.archive(a.id, 'archive')).rejects.toThrow(/Antigravity/);
    expect(daemon.host.isAlive(a.terminal.id)).toBe(true);
    await a.status('a', { subagents: [{ status: 'completed' }] });
    await daemon.sessions.archive(a.id, 'archive');
    expect(a.session().state).toBe('archived');
  },
);

it('keeps the last Claude message for a custom Gemini profile after the session ends', async () => {
  const config = JSON.parse(readFileSync(paths.config, 'utf8'));
  config.agents.gemini = { command: fakeAgentCommand };
  writeFileSync(paths.config, JSON.stringify(config));
  daemon.reloadConfig();
  const { id } = await rpc.request('sessions.create', { cwd: cwd() });
  const terminal = daemon.sessions.agentTerminal(id)!;
  await waitForAgentArgs(() => daemon.host.buffer(terminal.id));
  const file = join(home, 'claude.jsonl');
  writeFileSync(
    file,
    JSON.stringify({
      type: 'assistant',
      message: { role: 'assistant', content: 'Claude reply' },
    }),
  );
  await rpc.request('hooks.event', {
    agent: 'claude',
    event: 'SessionStart',
    sessionEnv: id,
    configDir: null,
    ancestors: [],
    at: Date.now(),
    payload: { session_id: 'custom', transcript_path: file },
  });
  expect(daemon.overview(id).lastMessage).toBe('Claude reply');
  await daemon.sessions.stop(id);
  expect(daemon.overview(id).lastMessage).toBe('Claude reply');
});

it('keeps the last native Gemini message after the session ends', async () => {
  const a = await start();
  const file = join(home, 'native.jsonl');
  writeFileSync(
    file,
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      source: 'MODEL',
      content: 'Gemini reply',
      status: 'DONE',
      created_at: '2026-12-24T00:42:32Z',
    }),
  );
  await a.status('a', { transcript_path: file });
  expect(daemon.overview(a.id).lastMessage).toBe('Gemini reply');
  await daemon.sessions.stop(a.id);
  expect(daemon.overview(a.id).lastMessage).toBe('Gemini reply');
});

it('settles a working session when the first status comes after the invocation timed out', async () => {
  const a = await start();
  expect(await invoke('a')).toBeNull();
  await a.status('a', { agent_state: 'working' });
  expect(a.session().state).toBe('working');
  await stop('a', { fullyIdle: false });
  expect(a.session().state).toBe('working');
  expect(await stop('a')).toBeNull();
  expect(a.session()).toMatchObject({ state: 'idle', done: null, attention: null });
});

it.each(['running', 'completed', 'detached'])(
  'restores a finalized question after a subagent approval (%s)',
  async (after) => {
    const a = await start();
    await a.status('a');
    await askWhichBranch();
    const { questionId, attentionOptions } = daemon.overview(a.id).session;
    if (after === 'completed') await a.status('a');
    const pending = { subagents: [{ status: 'running' }], tool_confirmation_pending: true };
    await delayRefresh(
      () => a.status('a', pending),
      async () => expect((await daemon.sessions.restartStatus()).safe).toBe(false),
    );
    expect(a.session()).toMatchObject({
      state: 'needs_you',
      attentionKind: 'permission',
      attention: 'Answer the permission request in Antigravity.',
      attentionOptions: null,
    });
    expect(await daemon.sessions.chooseOption(a.id, 0, questionId)).toBe(false);
    await a.status('a', pending);
    if (after === 'detached') await detachGemini(a);
    else {
      if (after === 'running') {
        await a.status('a', { subagents: [{ status: 'running' }] });
        expect(a.session()).toMatchObject({ state: 'working', attention: null });
        expect((await daemon.sessions.restartStatus()).safe).toBe(false);
      }
      await a.status('a', { subagents: [{ status: 'completed' }] });
    }
    expect(a.session()).toMatchObject({
      state: 'needs_you',
      attentionKind: 'question',
      attention: 'Which branch?',
      attentionOptions,
    });
    if (after !== 'detached') {
      expect(daemon.overview(a.id).session.questionId).toBe(questionId);
      expect((await daemon.sessions.restartStatus()).safe).toBe(true);
    }
  },
);

it('preserves a finalized external wait across a subagent approval', async () => {
  const a = await start();
  await a.status('a');
  await invoke('a');
  await call('a', 'end_turn', { waiting_for: 'external', waiting_on: 'the build' });
  await stop('a');
  const { waitingSince } = a.session();
  await a.status('a', { subagents: [{ status: 'running' }], tool_confirmation_pending: true });
  expect(a.session().attentionKind).toBe('permission');
  await a.status('a');
  expect(a.session()).toMatchObject({ state: 'waiting', attention: 'the build', waitingSince });
});

it('drops the finalized question if a new invocation starts during a subagent approval', async () => {
  const a = await start();
  await a.status('a');
  await askWhichBranch();
  const subagents = [{ status: 'running' }];
  await a.status('a', { subagents, tool_confirmation_pending: true });
  expect(a.session().attentionKind).toBe('permission');
  await invoke('a');
  await a.status('a', { subagents });
  expect(a.session()).toMatchObject({ state: 'working', attention: null });
});

it.skipIf(process.platform === 'win32')(
  'replaces a finalized question when a follow-up starts with a subagent approval',
  async () => {
    const a = await start();
    await a.status('a');
    await askWhichBranch();
    expect(
      await daemon.sessions.deliverToAgent(a.id, 'Run the tests', {
        label: { from: 'owner', purpose: 'comment' },
      }),
    ).toBe(true);
    const subagents = [{ status: 'running' }];
    await a.status('a', { subagents, tool_confirmation_pending: true });
    expect(a.session().attentionKind).toBe('permission');
    await a.status('a', { subagents });
    expect(a.session()).toMatchObject({ state: 'working', attention: null });
  },
);

it.skipIf(process.platform === 'win32').each(['accepted', 'failed', 'aborted'])(
  'blocks restart during subagent work after a follow-up (%s)',
  async (outcome) => {
    const a = await start();
    await a.status('a');
    await askWhichBranch();
    await a.status('a', { subagents: [{ status: 'running' }] });
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    const id = crypto.randomUUID();
    const accepted = await daemon.sessions.gemini.deliver({
      id,
      program: outcome === 'failed' ? join(home, 'missing-agy') : 'agy',
      cwd: cwd(),
      env: shellEnv,
      conversationId: 'a',
      transcriptPath: join(home, 'a.jsonl'),
      text: labelled('Follow up', { from: 'owner', purpose: 'comment' }, null, id),
      ...(outcome === 'aborted' ? { signal: AbortSignal.abort() } : {}),
    });
    expect(accepted).toBe(outcome === 'accepted');
    expect(a.session()).toMatchObject({ state: 'working', attention: null });
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    await a.status('a', { subagents: [{ status: 'completed' }] });
    if (accepted) {
      expect((await daemon.sessions.restartStatus()).safe).toBe(false);
      await stop('a');
      expect(a.session().attention).toBeNull();
    } else expect(a.session().attention).toBe('Which branch?');
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it.each([
  ['idle', 'subagent'],
  ['saved question', 'subagent'],
  ['idle', 'approval'],
  ['saved question', 'approval'],
  ['idle', 'approval before foreground check'],
])(
  'blocks restart when a competing client reports work for the original session (%s, %s)',
  async (state, work) => {
    const a = await start();
    const b = await start();
    await a.status('a');
    await b.status('b');
    if (state === 'saved question') await askWhichBranch();
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);

    const blocked = async () => {
      const { safe, midTurn } = await daemon.sessions.restartStatus();
      expect(safe).toBe(false);
      expect(midTurn.map((session) => session.id)).toEqual([a.id]);
    };
    const before = Date.now() - 1;
    const report =
      work === 'subagent'
        ? { subagents: [{ status: 'running' }] }
        : { tool_confirmation_pending: true };
    const job =
      work === 'approval before foreground check'
        ? vi.spyOn(daemon.host, 'runsJob').mockReturnValue(null)
        : undefined;
    await delayRefresh(() => b.status('a', report), blocked);
    job?.mockRestore();
    await blocked();
    expect(daemon.sessions.geminiStatus(a.id)).toBeUndefined();
    expect(daemon.sessions.geminiStatus(b.id)).toBeUndefined();
    if (!job) await a.status('a');
    await b.status('b');
    await blocked();
    expect(daemon.sessions.gemini.stopCheck(a.id)()).toBeUndefined();
    await hook('a', 'Stop', { fullyIdle: true }, before);
    await blocked();
    await a.status('a', { agent_state: 'unknown' });
    await blocked();
    if (state === 'idle') await a.status('a');
    else await stop('a');
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
    if (state === 'saved question') expect(a.session().attention).toBe('Which branch?');
  },
);

it('keeps work reported by a competing client while an older idle report finishes', async () => {
  const a = await start();
  const b = await start();
  await a.status('a');
  await b.status('b');
  await delayRefresh(
    () => a.status('a'),
    async () => {
      await b.status('a', { task_count: 1 });
      await b.status('b');
    },
  );
  expect((await daemon.sessions.restartStatus()).safe).toBe(false);
  await a.status('a');
  expect((await daemon.sessions.restartStatus()).safe).toBe(true);
});

it.each(['fork', 'duplicate', 'invalid'])(
  'keeps restart blocked when routing hides confirmed background work (%s)',
  async (mode) => {
    const a = await start();
    await a.status('a');
    await askWhichBranch();
    await a.status('a', { subagents: [{ status: 'running' }] });
    const other = mode === 'duplicate' ? await start() : undefined;
    if (other) await other.status('a');
    else if (mode === 'fork') await a.status('fork');
    else await a.status('a', { subagents: null });
    expect(daemon.sessions.geminiStatus(a.id)).toBeUndefined();
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    if (other) await other.status('b');
    await a.status('a');
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
    expect(a.session().attention).toBe('Which branch?');
  },
);

it.each(['confirmed', 'overlapping', 'approval', 'delayed'])(
  'retires background work on a final Stop after a saved question (%s)',
  async (mode) => {
    const a = await start();
    await a.status('a');
    await askWhichBranch();
    const { questionId, attentionOptions } = daemon.overview(a.id).session;
    const running = { subagents: [{ status: 'running' }] };
    const earlier = Date.now() - 1;
    await a.status('a', { ...running, tool_confirmation_pending: mode === 'approval' });
    if (mode === 'delayed') await hook('a', 'Stop', { fullyIdle: true }, earlier);
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    const finish = async () => {
      await stop('a');
      expect((await daemon.sessions.restartStatus()).safe).toBe(true);
    };
    if (mode === 'overlapping') await delayRefresh(() => a.status('a', running), finish);
    else await finish();
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
    expect(daemon.overview(a.id).session).toMatchObject({
      state: 'needs_you',
      attentionKind: 'question',
      attention: 'Which branch?',
      attentionOptions,
      questionId,
    });
    daemon.sessions.ownerTypes(a.terminal.id, 'Use main\r');
    expect(a.session()).toMatchObject({ state: 'working', attention: null });
  },
);

it.each(['approval', 'final Stop', 'idle status'])(
  'restores a saved question when a non-idle Stop precedes the next %s',
  async (next) => {
    const a = await start();
    await a.status('a');
    await askWhichBranch();
    const { questionId, attentionOptions } = daemon.overview(a.id).session;
    await stop('a', { fullyIdle: false });
    expect(a.session().state).toBe('working');
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    if (next === 'approval') {
      await a.status('a', { subagents: [{ status: 'running' }], tool_confirmation_pending: true });
      expect(a.session().attentionKind).toBe('permission');
    }
    if (next === 'idle status') await a.status('a');
    else await stop('a');
    expect(daemon.overview(a.id).session).toMatchObject({
      state: 'needs_you',
      attentionKind: 'question',
      attention: 'Which branch?',
      attentionOptions,
      questionId,
    });
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it.each(['final Stop', 'idle report', 'working report', 'overlapping refresh', 'delayed Stop'])(
  'restores a saved question after an approval without a task or subagent following a non-idle Stop (%s)',
  async (next) => {
    const a = await start();
    await a.status('a');
    await askWhichBranch();
    const { questionId, attentionOptions } = daemon.overview(a.id).session;
    const at = Date.now();
    const partial = () =>
      hook('a', 'Stop', { fullyIdle: false, terminationReason: 'NO_TOOL_CALL' }, at);
    const approval = () => a.status('a', { task_count: 0, tool_confirmation_pending: true });
    if (next === 'overlapping refresh') await delayRefresh(approval, partial);
    else {
      await partial();
      if (next === 'delayed Stop') {
        await waitFor(() => Date.now() > at + 1);
        await delayRefresh(approval, () => hook('a', 'Stop', { fullyIdle: true }, at + 1));
      } else await approval();
    }
    expect(a.session()).toMatchObject({
      state: 'needs_you',
      attentionKind: 'permission',
      attentionOptions: null,
    });
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    if (next === 'working report') {
      await a.status('a', { agent_state: 'working' });
      expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    }
    if (next === 'idle report') await a.status('a');
    else await stop('a', { continuationActive: true });
    expect(daemon.overview(a.id).session).toMatchObject({
      state: 'needs_you',
      attentionKind: 'question',
      attention: 'Which branch?',
      attentionOptions,
      questionId,
    });
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it.each(['before partial Stop', 'after partial Stop', 'pending working report'])(
  'rejects a delayed final Stop after a partial Stop and a working parent report (%s)',
  async (timing) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await call('a', 'end_turn', completionReport);
    const before = Date.now();
    await waitFor(() => Date.now() > before);
    await stop('a', { fullyIdle: false });
    const delayedAt = timing === 'before partial Stop' ? before : Date.now() + 1;
    await waitFor(() => Date.now() > delayedAt);
    const working = () => a.status('a', { agent_state: 'working', task_count: 0 });
    const delayed = () => hook('a', 'Stop', { fullyIdle: true }, delayedAt);
    if (timing === 'pending working report') await delayRefresh(working, delayed);
    else {
      await working();
      await delayed();
    }
    expect(a.session()).toMatchObject({ state: 'working', done: null });
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    expect(daemon.store.geminiStops(a.id)).not.toContain(delayedAt);
    if (timing === 'after partial Stop') {
      await a.status('a');
      expect(a.session()).toMatchObject({ state: 'idle', done: null });
      expect((await daemon.sessions.restartStatus()).safe).toBe(true);
    }
    await stop('a');
    expect(a.session()).toMatchObject({ state: 'idle', done: { summary: 'Finished' } });
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it.each(['accepted', 'pending', 'overlapping Stop'])(
  'keeps repeated approvals after a non-idle Stop when an older final Stop arrives (%s)',
  async (timing) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await call('a', 'end_turn', completionReport);
    const approval = () => a.status('a', { task_count: 0, tool_confirmation_pending: true });
    const at = Date.now();
    const partial = () =>
      hook('a', 'Stop', { fullyIdle: false, terminationReason: 'NO_TOOL_CALL' }, at);
    if (timing === 'overlapping Stop') await delayRefresh(approval, partial);
    else {
      await partial();
      await approval();
    }
    expect(a.session().attentionKind).toBe('permission');
    const between = Date.now();
    await waitFor(() => Date.now() > between);
    const delayed = () => hook('a', 'Stop', { fullyIdle: true }, between);
    if (timing === 'pending') await delayRefresh(approval, delayed);
    else {
      await approval();
      await delayed();
    }
    expect(a.session()).toMatchObject({
      state: 'needs_you',
      attentionKind: 'permission',
      done: null,
    });
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    await stop('a');
    expect(a.session()).toMatchObject({ state: 'idle', done: { summary: 'Finished' } });
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it.each([
  ['final Stop', 'idle', 'idle report'],
  ['final Stop', 'tool_use', 'final Stop'],
  ['idle report', 'idle', 'final Stop'],
  ['subagent', 'idle', 'idle report'],
  ['subagent', 'idle', 'final Stop'],
  ['subagent', 'idle', 'working report'],
  ['subagent', 'idle', 'running subagent'],
])(
  'shows an approval without listed work over a finalized question (%s → %s → %s)',
  async (before, parent, next) => {
    const a = await start();
    await a.status('a');
    await askWhichBranch();
    const { questionId, attentionOptions } = daemon.overview(a.id).session;
    if (before === 'idle report') await a.status('a');
    if (before === 'subagent') await a.status('a', { subagents: [{ status: 'running' }] });
    const approval = {
      agent_state: parent,
      task_count: 0,
      tool_confirmation_pending: true,
    };
    await a.status('a', approval);
    expect(a.session()).toMatchObject({
      state: 'needs_you',
      attentionKind: 'permission',
      attentionOptions: null,
    });
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    await a.status('a', approval);
    expect(a.session().attentionKind).toBe('permission');
    if (next === 'working report' || next === 'running subagent') {
      await a.status(
        'a',
        next === 'working report'
          ? { agent_state: 'working' }
          : { subagents: [{ status: 'running' }] },
      );
      expect(a.session()).toMatchObject({ state: 'working', attention: null });
      expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    }
    if (next === 'idle report') await a.status('a');
    else await stop('a');
    expect(daemon.overview(a.id).session).toMatchObject({
      state: 'needs_you',
      attentionKind: 'question',
      attention: 'Which branch?',
      attentionOptions,
      questionId,
    });
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it.each(['terminal', 'saved prompt'])(
  'settles a hidden question answered before the final Stop without another status (%s)',
  async (source) => {
    const a = await start();
    await a.status('a');
    await askWhichBranch();
    await stop('a', { fullyIdle: false });
    if (source === 'terminal') daemon.sessions.ownerTypes(a.terminal.id, 'Use main\r');
    else expect(await daemon.sessions.sendPrompt(a.id, 'Use main', true)).toBe(true);
    expect(a.session()).toMatchObject({ state: 'working', attention: null });
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    await stop('a');
    expect(a.session()).toMatchObject({ state: 'idle', attention: null, attentionOptions: null });
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
    await a.status('a', { agent_state: 'working' });
    expect(a.session().state).toBe('idle');
    expect(daemon.sessions.gemini.activeTurn(a.id)).toBeUndefined();
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
    daemon.sessions.ownerTypes(a.terminal.id, 'Run the tests\r');
    await a.status('a', { agent_state: 'working' });
    expect(a.session().state).toBe('working');
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
  },
);

it.each(['terminal', 'choice'])(
  'keeps a hidden question’s answer when a delayed Stop predates the submission (%s)',
  async (source) => {
    const support = vi.spyOn(geminiInbox, 'supportsGeminiMessages').mockReturnValue(true);
    onTestFinished(() => support.mockRestore());
    const a = await start();
    await a.status('a');
    await askWhichBranch();
    const receipt = Promise.withResolvers<boolean>();
    const send = vi.spyOn(geminiInbox, 'sendToGemini').mockReturnValueOnce(receipt.promise);
    try {
      if (source === 'choice') {
        expect(await chooseOption(a.id, 0)).toBe(true);
        await waitFor(() => send.mock.calls.length > 0);
      }
      await stop('a', { fullyIdle: false });
      const earlierStop = Date.now();
      await waitFor(() => Date.now() > earlierStop);
      if (source === 'choice') {
        send.mock.calls[0]![0].onAccepted?.(Date.now());
        receipt.resolve(true);
        await daemon.sessions.geminiMessages.settle();
      } else daemon.sessions.ownerTypes(a.terminal.id, 'Use main\r');
      await hook('a', 'Stop', { fullyIdle: true }, earlierStop);
      expect((await daemon.sessions.restartStatus()).safe).toBe(false);
      await a.status('a', { agent_state: 'working' });
      expect(a.session().state).toBe('working');
      await call('a', 'end_turn', completionReport);
      await stop('a');
      expect(a.session().done?.summary).toBe('Finished');
    } finally {
      receipt.resolve(false);
      send.mockRestore();
    }
  },
);

it.each(['terminal', 'saved prompt'])(
  'keeps the original question when background work follows input in a fork (%s)',
  async (source) => {
    const a = await start();
    await a.status('a');
    await askWhichBranch();
    const { questionId, attentionOptions } = daemon.overview(a.id).session;
    await stop('a', { fullyIdle: false });
    await a.status('fork');
    if (source === 'terminal') daemon.sessions.ownerTypes(a.terminal.id, 'Run the tests\r');
    else expect(await daemon.sessions.sendPrompt(a.id, 'Run the tests', true)).toBe(true);
    await a.status('a', { subagents: [{ status: 'running' }] });
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    await stop('a');
    expect(daemon.overview(a.id).session).toMatchObject({
      state: 'needs_you',
      attention: 'Which branch?',
      attentionOptions,
      questionId,
    });
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it('counts input while the first report after returning from a fork is pending', async () => {
  const a = await start();
  await a.status('a');
  await askWhichBranch();
  await stop('a', { fullyIdle: false });
  await a.status('fork');
  const running = () => a.status('a', { subagents: [{ status: 'running' }] });
  await delayRefresh(running, async () => daemon.sessions.ownerTypes(a.terminal.id, 'Use main\r'));
  await running();
  await call('a', 'end_turn', completionReport);
  await stop('a');
  expect(a.session()).toMatchObject({
    state: 'idle',
    attention: null,
    done: { summary: 'Finished' },
  });
});

it.each(['terminal', 'saved prompt', 'draft', 'fork'])(
  'restores only unanswered questions on idle before the first active update (%s)',
  async (source) => {
    const a = await start();
    await a.status('a');
    await askWhichBranch();
    const { questionId, attentionOptions } = daemon.overview(a.id).session;
    await stop('a', { fullyIdle: false });
    expect(a.session()).toMatchObject({ state: 'working', attention: null });
    if (source === 'fork') await a.status('fork');
    if (source === 'saved prompt') {
      expect(await daemon.sessions.sendPrompt(a.id, 'Use main', true)).toBe(true);
    } else
      daemon.sessions.ownerTypes(a.terminal.id, source === 'draft' ? 'Use main' : 'Use main\r');
    await a.status('a');
    if (source === 'draft' || source === 'fork') {
      expect(daemon.overview(a.id).session).toMatchObject({
        attention: 'Which branch?',
        attentionOptions,
        questionId,
      });
    } else {
      expect(a.session()).toMatchObject({ attention: null, attentionOptions: null });
      expect(await daemon.sessions.chooseOption(a.id, 0, questionId)).toBe(false);
    }
  },
);

it.each(['accepted', 'failed', 'replaced', 'approval'])(
  'checks the choice receipt before restoring a hidden question on idle (%s)',
  async (outcome) => {
    const a = await start();
    await a.status('a');
    const support = vi.spyOn(geminiInbox, 'supportsGeminiMessages').mockReturnValue(true);
    const receipt = Promise.withResolvers<boolean>();
    const send = vi.spyOn(geminiInbox, 'sendToGemini').mockReturnValueOnce(receipt.promise);
    try {
      await askWhichBranch();
      expect(await chooseOption(a.id, 0)).toBe(true);
      await waitFor(() => send.mock.calls.length > 0);
      if (outcome === 'replaced') await askWhichBranch();
      const { questionId, attentionOptions } = daemon.overview(a.id).session;
      await stop('a', { fullyIdle: false });
      if (outcome === 'approval') await a.status('a', { tool_confirmation_pending: true });
      receipt.resolve(outcome !== 'failed');
      await daemon.sessions.geminiMessages.settle();
      if (outcome === 'approval') {
        expect(a.session().attentionKind).toBe('permission');
        await stop('a');
      } else await a.status('a');
      if (outcome === 'accepted' || outcome === 'approval') {
        expect(a.session()).toMatchObject({ attention: null, attentionOptions: null });
        expect(await daemon.sessions.chooseOption(a.id, 1, questionId)).toBe(false);
      } else {
        expect(daemon.overview(a.id).session).toMatchObject({
          attention: 'Which branch?',
          attentionOptions,
          questionId,
        });
      }
    } finally {
      receipt.resolve(false);
      send.mockRestore();
      support.mockRestore();
    }
  },
);

it.each(['invocation', 'terminal'])(
  'drops the saved question when new input precedes an approval without a task or subagent (%s)',
  async (source) => {
    const a = await start();
    await a.status('a');
    await askWhichBranch();
    await stop('a', { fullyIdle: false });
    if (source === 'invocation') await invoke('a');
    else daemon.sessions.ownerTypes(a.terminal.id, 'Use main\r');
    await a.status('a', { task_count: 0, tool_confirmation_pending: true });
    expect(a.session().attentionKind).toBe('permission');
    await stop('a', { continuationActive: true });
    expect(a.session()).toMatchObject({ state: 'idle', attention: null });
  },
);

it.each(['pending', 'shown', 'cleared'])(
  'restores the saved question after partial cancellation and a final Stop (approval %s)',
  async (approval) => {
    const a = await start();
    await a.status('a');
    await askWhichBranch();
    const { questionId, attentionOptions } = daemon.overview(a.id).session;
    const subagents = [{ status: 'running' }];
    const request = () => a.status('a', { subagents, tool_confirmation_pending: true });
    const cancel = async () => {
      await stop('a', { terminationReason: 'USER_CANCELED', fullyIdle: false });
      expect(a.session()).toMatchObject({ state: 'needs_you', attentionKind: 'permission' });
      expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    };
    if (approval === 'pending') await delayRefresh(request, cancel);
    else {
      await request();
      await cancel();
    }
    if (approval === 'cleared') await a.status('a', { subagents });
    await stop('a');
    expect(daemon.overview(a.id).session).toMatchObject({
      state: 'needs_you',
      attentionKind: 'question',
      attention: 'Which branch?',
      attentionOptions,
      questionId,
    });
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it('does not replay the previous question when a turn has only status updates', async () => {
  const a = await start();
  await a.status('a');
  await invoke('a');
  await call('a', 'end_turn', { waiting_for: 'answer', question: 'Previous question?' });
  await stop('a');
  expect(a.session().attention).toBe('Previous question?');
  await a.status('a');
  await a.status('a', { agent_state: 'tool_use', tool_confirmation_pending: true });
  await a.status('a', { agent_state: 'working' });
  expect(a.session().state).toBe('working');
  expect(await stop('a')).toBeNull();
  expect(a.session()).toMatchObject({ state: 'idle', attention: null });
});

it('requires a state to bind a conversation but accepts omitted idle fields', async () => {
  const a = await start();
  await a.rawStatus('{"conversation_id":"unknown"}');
  expect(daemon.sessions.geminiStatus(a.id)).toBeUndefined();
  expect(a.session()).toMatchObject({ state: 'starting', agentSessionId: null });
  await a.rawStatus('{"conversation_id":"a","agent_state":"idle"}');
  expect(daemon.sessions.geminiStatus(a.id)).toMatchObject({
    conversationId: 'a',
    taskCount: 0,
    toolConfirmationPending: false,
  });
  expect(a.session().state).toBe('idle');
});

it('keeps a permission request while a blank state makes the binding unavailable', async () => {
  const a = await start();
  await a.status('a', { agent_state: 'tool_use', tool_confirmation_pending: true });
  await a.status('a', { agent_state: ' ' });
  expect(a.session()).toMatchObject({ state: 'needs_you', attentionKind: 'permission' });
  expect(daemon.sessions.geminiStatus(a.id)).toBeUndefined();
});

const finalReports = [
  {
    report: { waiting_for: 'answer', question: 'Where next?', options: ['A', 'B'] },
    expected: {
      state: 'needs_you',
      attention: 'Where next?',
      attentionOptions: process.platform === 'win32' ? null : ['A', 'B'],
    },
  },
  {
    report: { waiting_for: 'external', waiting_on: 'the build' },
    expected: { state: 'waiting', attention: 'the build' },
  },
  {
    report: {
      waiting_for: 'done',
      summary: 'Finished',
      delivered: [{ item: 'A', delivered: 'B' }],
    },
    expected: { state: 'idle', done: { summary: 'Finished' } },
  },
];

it.each(
  finalReports.flatMap((item) =>
    ['USER_CANCELED', 'ERROR'].map((terminationReason) => ({ ...item, terminationReason })),
  ),
)(
  'keeps a finalized $report.waiting_for report after a late $terminationReason Stop',
  async ({ report, expected, terminationReason }) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await call('a', 'end_turn', report);
    await stop('a');
    expect(a.session()).toMatchObject(expected);
    const activity = daemon.store.activityOf([a.id]);
    expect(await stop('a', { terminationReason })).toBeNull();
    expect(a.session()).toMatchObject(expected);
    expect(daemon.store.activityOf([a.id])).toEqual(activity);
  },
);

it.each(finalReports)(
  'applies a fresh $report.waiting_for report after both startup hooks timed out',
  async ({ report, expected }) => {
    const a = await start();
    expect(await invoke('a')).toBeNull();
    expect(await hook('a', 'PreToolUse')).toBeNull();
    await a.status('a', { agent_state: 'working' });
    await call('a', 'end_turn', report);
    await a.status('a', { agent_state: 'working' });
    await stop('a', { fullyIdle: false });
    expect(a.session()).toMatchObject({ state: 'working', attention: null, done: null });
    expect(await stop('a')).toBeNull();
    expect(a.session()).toMatchObject(expected);
  },
);

it('records the owner message once without losing a report when status precedes invocation', async () => {
  const a = await start();
  await a.status('a', { agent_state: 'working' });
  await call('a', 'end_turn', { waiting_for: 'answer', question: 'New question?' });
  await invoke('a');
  await invoke('a');
  expect(
    daemon.store.activityOf([a.id]).filter((item) => item.text === 'Inspect this folder'),
  ).toHaveLength(1);
  expect(await stop('a')).toBeNull();
  expect(a.session().attention).toBe('New question?');
});

it('accepts a completion after missed hooks while a fork was visible', async () => {
  const a = await start();
  await a.status('a');
  await a.status('fork', { agent_state: 'working' });
  await invoke('a');
  await hook('a', 'PreToolUse');
  expect(a.session().state).toBe('idle');
  await a.status('a', { agent_state: 'working' });
  await call('a', 'end_turn', {
    waiting_for: 'done',
    summary: 'Finished',
    delivered: [{ item: 'A', delivered: 'B' }],
  });
  await stop('a');
  expect(a.session().done?.summary).toBe('Finished');
  await a.status('a', { agent_state: 'working' });
  expect(a.session()).toMatchObject({ state: 'idle', done: { summary: 'Finished' } });
});

it.each(['terminal', 'saved prompt'])(
  'clears Done on fresh work after an owner submission without idle or hooks (%s)',
  async (source) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await call('a', 'end_turn', {
      waiting_for: 'done',
      summary: 'Finished',
      delivered: [{ item: 'A', delivered: 'B' }],
    });
    await stop('a');
    await a.status('a', { agent_state: 'working' });
    expect(a.session()).toMatchObject({ state: 'idle', done: { summary: 'Finished' } });
    if (source === 'terminal') daemon.sessions.ownerTypes(a.terminal.id, 'Run the tests\r');
    else expect(await daemon.sessions.sendPrompt(a.id, 'Run the tests', true)).toBe(true);
    await a.status('a', { agent_state: 'working' });
    expect(a.session()).toMatchObject({ state: 'working', done: null });
  },
);

function followUpDelivery() {
  const id = crypto.randomUUID();
  return {
    id,
    program: 'agy',
    cwd: cwd(),
    env: shellEnv,
    conversationId: 'a',
    transcriptPath: join(home, 'a.jsonl'),
    text: labelled('Follow up', { from: 'owner', purpose: 'comment' }, null, id),
    onAccepted: vi.fn(),
  };
}

it.skipIf(process.platform === 'win32')(
  'starts a turn only after a confirmed follow-up between Stop and idle without hooks',
  async () => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await call('a', 'end_turn', completionReport);
    await stop('a');

    const delivery = followUpDelivery();
    const gemini = daemon.sessions.gemini;
    expect(await gemini.deliver({ ...delivery, signal: AbortSignal.abort() })).toBe(false);
    expect(delivery.onAccepted).not.toHaveBeenCalled();
    await a.status('a', { agent_state: 'working' });
    expect(a.session()).toMatchObject({ state: 'idle', done: { summary: 'Finished' } });

    expect(await gemini.deliver(delivery)).toBe(true);
    expect(delivery.onAccepted).toHaveBeenCalledOnce();
    await a.status('a', { agent_state: 'working' });
    expect(a.session()).toMatchObject({ state: 'working', done: null });
    await call('a', 'end_turn', { waiting_for: 'answer', question: 'Where next?' });
    await stop('a');
    expect(a.session()).toMatchObject({ state: 'needs_you', attention: 'Where next?' });
  },
);

it.each([
  'idle only',
  'working then idle',
  'final Stop',
  'unconfirmed',
  'unconfirmed with a question',
  'unconfirmed after final Stop',
  'reconnect unconfirmed',
  'reconnect unconfirmed after final Stop',
  'reconnect',
  'reconnect then Stop',
])(
  'protects a Gemini follow-up across idle reports during sender shutdown (%s)',
  async (during) => {
    let a = await start();
    await a.status('a');
    const unconfirmed = during.includes('unconfirmed');
    if (during === 'unconfirmed with a question') await askWhichBranch();
    const { gemini } = daemon.sessions;
    const safe = async () => (await daemon.sessions.restartStatus()).safe;
    const send = vi.spyOn(geminiInbox, 'sendToGemini').mockImplementationOnce(async (delivery) => {
      const at = Date.now();
      await waitFor(() => Date.now() > at);
      if (during.startsWith('reconnect')) {
        await detachGemini(a);
        await daemon.sessions.reopen(a.id);
        a = await waitForLaunch(a.id);
        await a.status('a');
      }
      await a.status('a');
      expect.soft(await safe()).toBe(false);
      expect.soft(gemini.stopCheck(a.id)()).toBeUndefined();
      expect.soft(gemini.idleForReplyRecovery(a.session())).toBe(false);
      if (during.endsWith('Stop')) await stop('a');
      if (unconfirmed) return false;
      if (during === 'working then idle') {
        await a.status('a', { agent_state: 'working' });
        await a.status('a');
      }
      delivery.onAccepted?.(at);
      return true;
    });
    onTestFinished(() => send.mockRestore());
    const delivery = followUpDelivery();
    expect(await gemini.deliver(delivery)).toBe(!unconfirmed);
    const pending = during === 'idle only' || during === 'reconnect';
    const uncertain = unconfirmed && !during.endsWith('Stop');
    expect(await safe()).toBe(!pending && !uncertain);
    if (uncertain) {
      expect(gemini.stopCheck(a.id)()).toBeUndefined();
      expect(gemini.idleForReplyRecovery(a.session())).toBe(false);
    }
    await a.status('a');
    if (during === 'unconfirmed with a question')
      expect(a.session().attention).toBe('Which branch?');
    expect(gemini.idleForReplyRecovery(a.session())).toBe(!pending);
    expect(gemini.stopCheck(a.id)()?.agentState).toBe(pending ? undefined : 'idle');
    if (pending) {
      await a.status('a', { agent_state: 'working' });
      await call('a', 'end_turn', completionReport);
      await stop('a');
      expect(a.session().done?.summary).toBe('Finished');
    }
    expect(await safe()).toBe(true);
  },
);

it.each([
  { terminationReason: 'USER_CANCELED', fullyIdle: false, offset: -1 },
  { terminationReason: 'ERROR', fullyIdle: false, offset: -1 },
  { terminationReason: 'USER_CANCELED', fullyIdle: false, offset: 0 },
  { terminationReason: 'ERROR', fullyIdle: false, offset: 1 },
  { terminationReason: 'NO_TOOL_CALL', fullyIdle: true, offset: -1 },
  { terminationReason: 'USER_CANCELED', fullyIdle: undefined, offset: -1 },
  { terminationReason: 'ERROR', fullyIdle: undefined, offset: -1 },
  { terminationReason: 'ERROR', fullyIdle: undefined, offset: 0 },
  { terminationReason: 'USER_CANCELED', fullyIdle: undefined, offset: 1 },
])(
  'orders a Gemini receipt against $terminationReason during sender shutdown (fullyIdle $fullyIdle, offset $offset)',
  async ({ terminationReason, fullyIdle, offset }) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    let acceptedAt: number | undefined;
    const send = vi.spyOn(geminiInbox, 'sendToGemini').mockImplementationOnce(async (delivery) => {
      const stopAt = Date.now() + 1;
      acceptedAt = stopAt + offset;
      await waitFor(() => Date.now() > stopAt + 1);
      await hook('a', 'Stop', { fullyIdle, terminationReason, continuationActive: true }, stopAt);
      delivery.onAccepted?.(acceptedAt);
      return true;
    });
    onTestFinished(() => send.mockRestore());
    const delivery = followUpDelivery();
    expect(await daemon.sessions.gemini.deliver(delivery)).toBe(true);
    expect(delivery.onAccepted).toHaveBeenCalledWith(acceptedAt);
    if (fullyIdle === undefined && offset <= 0)
      await expect(call('a', 'end_turn', completionReport)).rejects.toMatchObject({
        code: 'invalid',
      });
    await a.status(
      'a',
      fullyIdle === false ? { subagents: [{ status: 'running' }] } : { agent_state: 'working' },
    );
    const working = fullyIdle === false || offset > 0;
    expect(a.session().state).toBe(working ? 'working' : 'idle');
    expect((await daemon.sessions.restartStatus()).safe).toBe(!working);
    const report = call('a', 'end_turn', completionReport);
    if (offset > 0) await report;
    else await expect(report).rejects.toMatchObject({ code: 'invalid' });
    await stop('a');
    expect(a.session()).toMatchObject({
      state: 'idle',
      attention: null,
      done: offset > 0 ? { summary: 'Finished' } : null,
    });
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it.each(['matching prompt', 'newer prompt', 'status only'])(
  'keeps the current report when a late delivery receipt follows a turn started by %s',
  async (source) => {
    const a = await start();
    await a.status('a');
    const delivery = followUpDelivery();
    const send = vi.spyOn(geminiInbox, 'sendToGemini').mockImplementationOnce(async (input) => {
      const at = Date.now();
      await waitFor(() => Date.now() > at);
      if (source === 'matching prompt')
        await hook('a', 'PreInvocation', { lastUserInput: delivery.text }, at);
      if (source === 'newer prompt') await invoke('a');
      await a.status('a', { subagents: [{ status: 'running' }] });
      await call('a', 'end_turn', completionReport);
      input.onAccepted?.(source === 'matching prompt' ? at + 1 : at);
      return true;
    });
    onTestFinished(() => send.mockRestore());
    expect(await daemon.sessions.gemini.deliver(delivery)).toBe(true);
    await a.status('a', { subagents: [{ status: 'running' }] });
    await stop('a');
    expect(a.session()).toMatchObject({ state: 'idle', done: { summary: 'Finished' } });
  },
);

it.each(
  finalReports
    .filter(({ report }) => report.waiting_for !== 'done')
    .flatMap(({ report }) =>
      ['before input', 'after input', 'canceled after input', 'none'].map((partial) => ({
        report,
        partial,
      })),
    ),
)(
  'retires a previous $report.waiting_for report on a fresh Stop after delivery (partial Stop $partial)',
  async ({ report, partial }) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await call('a', 'end_turn', report);
    await stop('a');
    if (partial === 'before input') await stop('a', { fullyIdle: false });
    const earlier = Date.now() + 1;
    await waitFor(() => Date.now() > earlier);
    const send = vi.spyOn(geminiInbox, 'sendToGemini').mockImplementationOnce(async (delivery) => {
      delivery.onAccepted?.(Date.now());
      return true;
    });
    onTestFinished(() => send.mockRestore());
    expect(await daemon.sessions.gemini.deliver(followUpDelivery())).toBe(true);
    if (partial === 'after input') await stop('a', { fullyIdle: false });
    if (partial === 'canceled after input')
      await stop('a', { fullyIdle: false, terminationReason: 'USER_CANCELED' });
    await hook('a', 'Stop', { fullyIdle: true }, earlier);
    expect(daemon.store.geminiStops(a.id)).not.toContain(earlier);
    await stop('a');
    expect(a.session()).toMatchObject({
      state: 'idle',
      attention: null,
      attentionOptions: null,
      waitingSince: null,
    });
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it.each(['Stop', 'idle status', 'Stop without a partial Stop'])(
  'forgets a previous external wait after owner input followed by %s',
  async (next) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await call('a', 'end_turn', { waiting_for: 'external', waiting_on: 'the build' });
    await stop('a');
    if (next !== 'Stop without a partial Stop') await stop('a', { fullyIdle: false });
    daemon.sessions.ownerTypes(a.terminal.id, 'Run the tests\r');
    expect(a.session()).toMatchObject({ state: 'working', attention: null });
    if (next === 'idle status') await a.status('a');
    else await stop('a');
    expect(a.session()).toMatchObject({ state: 'idle', attention: null, waitingSince: null });
  },
);

it.skipIf(process.platform === 'win32').each(['before', 'after'])(
  'keeps only a Done report for the accepted follow-up at Stop (report %s input)',
  async (timing) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    if (timing === 'before') await call('a', 'end_turn', completionReport);
    const sent = await daemon.sessions.deliverToAgent(a.id, 'Follow up', {
      label: { from: 'owner', purpose: 'comment' },
    });
    expect(sent).toBe(true);
    if (timing === 'after') await call('a', 'end_turn', completionReport);
    await stop('a');
    await a.status('a', { agent_state: 'working' });
    expect(a.session()).toMatchObject({
      state: 'idle',
      done: timing === 'after' ? { summary: 'Finished' } : null,
    });
  },
);

it.each(['working', 'tool_use'])(
  'accepts a new %s turn after idle without hooks',
  async (agent_state) => {
    const a = await start();
    await a.status('a');
    await a.status('a', { agent_state });
    expect(a.session().state).toBe('working');
    await call('a', 'end_turn', { waiting_for: 'answer', question: 'Where next?' });
    await stop('a');
    await a.status('a', { agent_state });
    expect(a.session()).toMatchObject({ state: 'needs_you', attention: 'Where next?' });
    await a.status('a', { agent_state: agent_state === 'working' ? 'tool_use' : 'working' });
    expect(a.session()).toMatchObject({ state: 'needs_you', attention: 'Where next?' });
    await a.status('a');
    await a.status('a', { agent_state });
    expect(a.session()).toMatchObject({ state: 'working', attention: null });
  },
);

it.each(['PreInvocation', 'PreToolUse', 'PostToolUse'])(
  'starts a new owner turn on %s without a Stop or an idle sample',
  async (event) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await call('a', 'end_turn', { waiting_for: 'answer', question: 'Old question?' });
    await hook('a', event, { lastUserInput: 'Second request', invocationNum: 0 });
    await stop('a', { continuationActive: true });
    expect(a.session()).toMatchObject({ state: 'idle', attention: null });
    const prompts = daemon.store.activityOf([a.id]).filter((row) => row.kind === 'message');
    expect(prompts).toHaveLength(2);
    expect(prompts.some((row) => row.text === 'Second request')).toBe(true);
  },
);

const taggedPrompt = '[sessionhub comment 1 · example.ts line 1]\nExplain.';

it.each([
  ['PreInvocation', 'Inspect this folder', taggedPrompt, ['Inspect this folder']],
  ['PreToolUse', taggedPrompt, 'Inspect this folder', ['Inspect this folder']],
  ['PostToolUse', taggedPrompt, '[sessionhub restart] Check what finished.', []],
] as const)(
  'starts fresh on %s when a tagged prompt changes without Stop or idle',
  async (event, first, second, ownerMessages) => {
    const a = await start();
    await a.status('a');
    await hook('a', 'PreInvocation', { lastUserInput: first });
    await call('a', 'end_turn', { waiting_for: 'answer', question: 'Old question?' });
    await hook('a', event, { lastUserInput: second });
    await stop('a', { continuationActive: true });
    expect(a.session()).toMatchObject({ state: 'idle', attention: null });
    const prompts = daemon.store.activityOf([a.id]).filter((row) => row.kind === 'message');
    expect(prompts.map((row) => row.text)).toEqual(ownerMessages);
  },
);

it('keeps a tagged prompt across repeated hooks and continuations without recording owner input', async () => {
  const a = await start();
  await a.status('a');
  const lastUserInput = labelled('Check.', { from: 'sessionhub', purpose: 'test' }, null, 'one');
  await hook('a', 'PreInvocation', { lastUserInput });
  await call('a', 'end_turn', { waiting_for: 'external', waiting_on: 'the build' });
  await hook('a', 'PreInvocation', { lastUserInput });
  await hook('a', 'PreInvocation', { lastUserInput: 'Continue', continuationActive: true });
  await stop('a');
  expect(a.session()).toMatchObject({ state: 'waiting', attention: 'the build' });
  expect(daemon.store.activityOf([a.id]).filter((row) => row.kind === 'message')).toEqual([]);
});

it('keeps the active report across repeated hooks and continuations without idle', async () => {
  const a = await start();
  await a.status('a');
  await invoke('a');
  await call('a', 'end_turn', { waiting_for: 'external', waiting_on: 'the build' });
  await invoke('a');
  await hook('a', 'PreInvocation', { lastUserInput: 'Continue', continuationActive: true });
  await hook('a', 'PreToolUse', { lastUserInput: 'Continue', executionNum: 1 });
  await hook('a', 'PreInvocation', { lastUserInput: 'Continue', invocationNum: 1 });
  await stop('a', { continuationActive: true });
  expect(a.session()).toMatchObject({ state: 'waiting', attention: 'the build' });
  expect(daemon.store.activityOf([a.id]).filter((row) => row.kind === 'message')).toHaveLength(1);
});

it.each(['New prompt', 'Inspect this folder'])(
  'drops an old question after a missed Stop and prompt "%s"',
  async (prompt) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await call('a', 'end_turn', { waiting_for: 'answer', question: 'Old question?' });
    await a.status('a');
    await hook('a', 'PreInvocation', { lastUserInput: prompt, invocationNum: 0 });
    expect((await stop('a'))?.stdout).toContain('end_turn');
    await stop('a', { continuationActive: true });
    expect(a.session()).toMatchObject({ state: 'idle', attention: null });
    const prompts = daemon.store.activityOf([a.id]).filter((row) => row.kind === 'message');
    expect(prompts).toHaveLength(2);
    expect(prompts.some((row) => row.text === prompt)).toBe(true);
  },
);

it.each(['SessionStart', 'PreInvocation', 'PreToolUse'])(
  'warns about a main checkout edit immediately after the first %s in an existing worktree',
  async (event) => {
    const repo = join(home, 'repo');
    mkdirSync(repo);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo });
    git('init', '-q', '-b', 'main');
    git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'Initial',
    );
    git('worktree', 'add', '-q', '-b', 'session/wt', cwd());
    const a = await start();
    await a.status('a');
    await hook('a', event);
    writeFileSync(join(repo, 'backup.sh'), 'echo backup\n');
    const { text } = await call('a', 'read_status', {});
    expect(text).toContain('backup.sh');
  },
);

it('keeps the active report during a continuation after an idle sample', async () => {
  const a = await start();
  await a.status('a');
  await invoke('a');
  await call('a', 'end_turn', { waiting_for: 'external', waiting_on: 'the build' });
  await a.status('a');
  await hook('a', 'PreInvocation', {
    lastUserInput: 'Continue',
    continuationActive: true,
    executionNum: 1,
  });
  await stop('a', { continuationActive: true });
  expect(a.session()).toMatchObject({ state: 'waiting', attention: 'the build' });
});

it.each(['malformed status', 'fork', 'new prompt'])(
  'discards a slow report superseded by a %s',
  async (newer) => {
    const a = await start();
    await a.status('a');
    if (newer === 'new prompt') await invoke('a');
    let resume!: () => void;
    const pending = new Promise<void>((done) => {
      resume = done;
    });
    const refresh = vi.spyOn(daemon.sessions, 'refreshAgents').mockReturnValueOnce(pending);
    const old = rpc.request('gemini.status', {
      ...daemon.sessions.geminiStatus(a.id)!,
      sessionId: a.id,
      launchId: a.terminal.id,
      agentState: 'tool_use',
      toolConfirmationPending: true,
    });
    try {
      await waitFor(() => refresh.mock.calls.length > 0);
      if (newer === 'malformed status') await a.rawStatus('{');
      else if (newer === 'fork') await a.status('fork');
      else await hook('a', 'PreInvocation', { lastUserInput: 'Second request', invocationNum: 0 });
    } finally {
      refresh.mockRestore();
      resume();
      await old;
    }
    if (newer === 'new prompt') {
      expect(a.session()).toMatchObject({ state: 'working', attention: null });
      expect(daemon.sessions.geminiStatus(a.id)?.toolConfirmationPending).toBe(false);
      await a.status('a', { agent_state: 'tool_use', tool_confirmation_pending: true });
      expect(a.session().attentionKind).toBe('permission');
      return;
    }
    expect(daemon.sessions.geminiStatus(a.id)).toBeUndefined();
    expect(a.session().state).toBe('idle');
  },
);

it.each(process.platform === 'win32' ? [true] : [true, false])(
  'writes the launch marker under a relative runtime directory (state file %s)',
  (useState) => {
    const child = join(cwd(), 'a', 'b', 'c', 'd', 'e', 'f');
    mkdirSync(child, { recursive: true });
    const dir = relative(process.cwd(), paths.runtimeDir);
    const state = useState ? join(dir, 'relative.state') : undefined;
    const command = daemon.sessions.gemini.start(
      'relative',
      'test',
      'true',
      dir,
      state,
      () => null,
      'sh',
    );
    try {
      const job = spawnSync('sh', ['-c', command], { cwd: child });
      expect(job.status, job.stderr.toString()).toBe(0);
      if (state) expect(readFileSync(state, 'utf8')).toBe('gemini');
      else
        expect(readFileSync(join(dir, 'relative.gemini.pid'), 'utf8').trim()).toMatch(/^[1-9]\d*$/);
    } finally {
      daemon.sessions.gemini.forget('relative');
    }
  },
);

it('never reminds twice if the reminder follows an idle sample', async () => {
  const a = await start();
  await a.status('a');
  await invoke('a');
  const reminder = await stop('a');
  await a.status('a');
  await hook('a', 'PreInvocation', {
    lastUserInput: JSON.parse(reminder!.stdout).reason,
    invocationNum: 1,
  });
  expect(await stop('a')).toBeNull();
  expect(a.session().state).toBe('idle');
});

it('waits for the same visible launch before using its instructions', async () => {
  const a = await start();
  await a.status('a');
  const snapshot = Promise.withResolvers<void>();
  const see = vi.spyOn(daemon['checkoutWatch'], 'see').mockReturnValueOnce(snapshot.promise);
  const early = hook('a', 'SessionStart');
  try {
    await waitFor(() => see.mock.calls.length > 0);
    await a.status('fork');
  } finally {
    see.mockRestore();
    snapshot.resolve();
  }
  expect(await early).toBeNull();
  await a.status('a');
  expect((await invoke('a'))?.stdout).toContain('Act in this session.');
  expect(await invoke('a')).toBeNull();
});

const completionReport = {
  waiting_for: 'done',
  summary: 'Finished',
  delivered: [{ item: 'A', delivered: 'B' }],
};

it('withdraws the earlier completion when a second check fails during the same turn', async () => {
  const a = await start();
  await a.status('a');
  await invoke('a');
  await call('a', 'end_turn', completionReport);
  const own = vi.spyOn(daemon.changes, 'ownRoots').mockRejectedValueOnce(new Error('Git failed'));
  try {
    await expect(call('a', 'end_turn', completionReport)).rejects.toThrow('Git failed');
  } finally {
    own.mockRestore();
  }
  await stop('a', { continuationActive: true });
  expect(a.session()).toMatchObject({ state: 'idle', done: null });
});

it.each(['a fork', 'a second terminal'])(
  'keeps the accepted completion when %s interrupts the next Git check',
  async (interruption) => {
    const a = await start();
    const other = interruption === 'a second terminal' ? await start() : null;
    await a.status('a');
    await other?.status('other');
    await invoke('a');
    await call('a', 'end_turn', completionReport);
    const own = vi.spyOn(daemon.changes, 'ownRoots').mockImplementationOnce(async (session) => {
      if (other) await other.status('a');
      else await a.status('fork');
      return { session, roots: [] };
    });
    try {
      await expect(
        call('a', 'end_turn', { ...completionReport, summary: 'Later report' }),
      ).rejects.toMatchObject({ code: 'invalid' });
    } finally {
      own.mockRestore();
    }
    if (other) await other.status('other');
    else await a.status('a');
    await stop('a');
    expect(a.session().done?.summary).toBe('Finished');
  },
);

it('rejects a completion when the visible client disappears after turn validation', async () => {
  const a = await start();
  await a.status('a');
  await invoke('a');
  await call('a', 'end_turn', completionReport);
  const gemini = daemon.sessions.gemini;
  const launch = gemini.current(a.id)!;
  const current = vi
    .spyOn(gemini, 'current')
    .mockReturnValueOnce(launch)
    .mockReturnValue(undefined);
  try {
    await expect(
      call('a', 'end_turn', { ...completionReport, summary: 'Later report' }),
    ).rejects.toMatchObject({
      code: 'invalid',
    });
    expect(a.session().done).toBeNull();
  } finally {
    current.mockRestore();
  }
  await stop('a');
  expect(a.session().done?.summary).toBe('Finished');
});

it('rejects a completion check when the Gemini terminal exits while Git runs', async () => {
  const a = await start();
  await a.status('a');
  await invoke('a');
  const own = vi.spyOn(daemon.changes, 'ownRoots').mockImplementationOnce(async (session) => {
    await detachGemini(a);
    return { session, roots: [] };
  });
  try {
    await expect(call('a', 'end_turn', completionReport)).rejects.toMatchObject({
      code: 'invalid',
    });
    expect(a.session().done).toBeNull();
  } finally {
    own.mockRestore();
  }
});

it('keeps the finalized report when Stop overtakes a second completion check', async () => {
  const a = await start();
  await a.status('a');
  await invoke('a');
  await call('a', 'end_turn', completionReport);
  const pending = Promise.withResolvers<void>();
  const own = vi.spyOn(daemon.changes, 'ownRoots').mockImplementationOnce(async (session) => {
    await pending.promise;
    return { session, roots: [] };
  });
  const second = call('a', 'end_turn', { ...completionReport, summary: 'Later report' });
  try {
    await waitFor(() => own.mock.calls.length > 0);
    await stop('a');
    expect(a.session().done?.summary).toBe('Finished');
  } finally {
    own.mockRestore();
    pending.resolve();
  }
  await expect(second).rejects.toMatchObject({ code: 'invalid' });
  expect(a.session().done?.summary).toBe('Finished');
});

it('keeps a completed report when another end_turn arrives after Stop', async () => {
  const a = await start();
  await a.status('a');
  await invoke('a');
  await call('a', 'end_turn', completionReport);
  await stop('a');
  expect(a.session().done?.summary).toBe('Finished');
  for (const late of [{ waiting_for: 'nothing' }, completionReport]) {
    await expect(call('a', 'end_turn', late)).rejects.toMatchObject({ code: 'invalid' });
    expect(a.session().done?.summary).toBe('Finished');
  }
});

it('starts a new owner turn after a reminder and a missed final Stop', async () => {
  const a = await start();
  await a.status('a');
  await invoke('a');
  const reminder = await stop('a');
  await a.status('a');
  await hook('a', 'PreInvocation', {
    lastUserInput: JSON.parse(reminder!.stdout).reason,
    invocationNum: 1,
  });
  await call('a', 'end_turn', { waiting_for: 'answer', question: 'Old question?' });
  await a.status('a');
  await hook('a', 'PreInvocation', { lastUserInput: 'New prompt', invocationNum: 0 });
  expect((await stop('a'))?.stdout).toContain('end_turn');
  await stop('a', { continuationActive: true });
  expect(a.session()).toMatchObject({ state: 'idle', attention: null });
  expect(daemon.store.activityOf([a.id]).some((row) => row.text === 'New prompt')).toBe(true);
});

it('uses cmd and the Windows profile for a packaged status command', () => {
  mkdirSync(join(home, '.gemini', 'antigravity-cli'), { recursive: true });
  writeFileSync(
    settings(),
    JSON.stringify({ statusLine: { command: 'echo ready', stack_with_default: false } }),
  );
  const cli = {
    command: 'C:\\Program Files\\Sessionhub.exe',
    args: ['app cli.js'],
    env: { ELECTRON_RUN_AS_NODE: '1' },
  };
  const { statusLine } = JSON.parse(
    geminiSettings(cli, 'launch', { HOME: cwd(), USERPROFILE: home }, 'win32'),
  );
  expect(statusLine.stack_with_default).toBe(false);
  expect(statusLine.command).toBe(
    'set "NoDefaultCurrentDirectoryInExePath=1" && set "ELECTRON_RUN_AS_NODE=1" && "C:\\Program Files\\Sessionhub.exe" "app cli.js" "gemini-status" "launch"',
  );
  expect(() => geminiSettings({ ...cli, args: ['%PATH%'] }, 'launch', {}, 'win32')).toThrow(
    'cmd.exe',
  );
});

it.each(['phase', 'pull request'])('withdraws a pending Done report for a new %s', async (work) => {
  const a = await start();
  await a.status('a');
  await invoke('a');
  await call('a', 'end_turn', {
    waiting_for: 'done',
    summary: 'Finished',
    delivered: [{ item: 'A', delivered: 'B' }],
  });
  if (work === 'phase')
    await call('a', 'report_status', {
      summary: 'More work',
      phases: [{ title: 'Follow up', state: 'doing' }],
    });
  else
    await call('a', 'add_artifact', {
      kind: 'pr',
      title: 'Follow up',
      url: 'https://github.com/example/repo/pull/42',
    });
  await stop('a', { continuationActive: true });
  expect(a.session().done).toBeNull();
});

it.each([true, false])(
  'discards a status sample that finishes after Stop (canceled %s)',
  async (canceled) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await call('a', 'end_turn', { waiting_for: 'answer', question: 'Continue?' });
    const pending = Promise.withResolvers<void>();
    const refresh = vi.spyOn(daemon.sessions, 'refreshAgents').mockReturnValueOnce(pending.promise);
    const old = rpc.request('gemini.status', {
      ...daemon.sessions.geminiStatus(a.id)!,
      sessionId: a.id,
      launchId: a.terminal.id,
      agentState: 'working',
      toolConfirmationPending: canceled,
    });
    try {
      await waitFor(() => refresh.mock.calls.length > 0);
      await stop('a', canceled ? { terminationReason: 'USER_CANCELED' } : {});
    } finally {
      refresh.mockRestore();
      pending.resolve();
      await old;
    }
    expect(a.session()).toMatchObject(
      canceled
        ? { state: 'idle', attention: null }
        : { state: 'needs_you', attention: 'Continue?' },
    );
    expect(daemon.sessions.gemini.activeTurn(a.id)).toBeUndefined();
    expect(daemon.sessions.geminiStatus(a.id)?.conversationId).toBe('a');
  },
);

const stopCases = [
  { terminationReason: 'USER_CANCELED', idleBeforeStop: false },
  { terminationReason: 'USER_CANCELED', idleBeforeStop: true },
  { terminationReason: 'NO_TOOL_CALL', idleBeforeStop: false },
  { terminationReason: 'NO_TOOL_CALL', idleBeforeStop: true },
];

it.each(stopCases)(
  'ignores a delayed working update after $terminationReason (idle before Stop $idleBeforeStop)',
  async ({ terminationReason, idleBeforeStop }) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await call('a', 'end_turn', { waiting_for: 'answer', question: 'Continue?' });
    if (idleBeforeStop) await a.status('a');
    await stop('a', { terminationReason });
    await a.status('a', { agent_state: 'working' });
    await a.status('a');
    expect(a.session()).toMatchObject(
      terminationReason === 'USER_CANCELED'
        ? { state: 'idle', attention: null }
        : { state: 'needs_you', attention: 'Continue?' },
    );
    expect(daemon.sessions.gemini.activeTurn(a.id)).toBeUndefined();
    await a.status('a', { agent_state: 'working' });
    expect(a.session().state).toBe('working');
  },
);

it('does not wait for a detached terminal to identify another conversation', async () => {
  const a = await start();
  await a.status('a');
  daemon.sessions.gemini.detach(a.terminal.id);
  const refresh = vi.spyOn(daemon.sessions, 'refreshAgents').mockResolvedValue(undefined);
  try {
    const lookup = daemon.sessions.gemini.waitFor('other', 'other');
    const nextTick = new Promise<string>((resolve) => setImmediate(() => resolve('delayed')));
    const first = await Promise.race([lookup, nextTick]);
    await lookup;
    expect(first).toBeUndefined();
  } finally {
    refresh.mockRestore();
  }
});

it.each([true, false])(
  'ends a permission wait that preceded the first hook (fork %s)',
  async (fork) => {
    const a = await start();
    await a.status('a', { agent_state: 'tool_use', tool_confirmation_pending: true });
    expect(a.session().attentionKind).toBe('permission');
    if (fork) await a.status('fork');
    await stop('a', fork ? { terminationReason: 'USER_CANCELED' } : {});
    expect(a.session()).toMatchObject({ state: 'idle', attention: null });
  },
);

it('starts working immediately after a canceled permission wait', async () => {
  const a = await start();
  await a.status('a');
  await invoke('a');
  await a.status('a', { agent_state: 'tool_use', tool_confirmation_pending: true });
  await stop('a', { terminationReason: 'USER_CANCELED' });
  await invoke('a');
  expect(a.session()).toMatchObject({ state: 'working', attention: null });
  await a.status('a', { agent_state: 'working' });
  expect(a.session().state).toBe('working');
});

it.each([
  'hidden question',
  'later permission',
  'restart',
  'retry',
  'restart after approval',
  'no inbox',
])(
  'handles the decision answer for the same Gemini conversation (%s)',
  { timeout: waitTimeout * 2 },
  async (when) => {
    const support = vi.spyOn(geminiInbox, 'supportsGeminiMessages').mockReturnValue(true);
    onTestFinished(() => support.mockRestore());
    const a = await start();
    writeFileSync(join(home, 'a.jsonl'), '{}\n');
    await a.status('a');
    await hook('a', 'SessionStart');
    const { id: projectId } = await rpc.request('projects.create', {
      name: 'Export',
      fromSessionId: a.id,
    });
    try {
      await invoke('a');
      await call('a', 'publish_project', {
        request_id: 'first',
        summary: 'Export',
        sections: [{ id: 'format', title: 'File format', body: 'CSV' }],
      });
      for (const change_id of daemon.projects.updates.unread(a.id))
        await call('a', 'read_change', { change_id });
      const { decision_id } = JSON.parse(
        (
          await call('a', 'propose_decision', {
            title: 'Export JSON',
            reason: 'Nested data',
            alternatives: 'CSV',
            consequences: 'A new reader',
            plan: [{ kind: 'summary', text: 'Export JSON' }],
          })
        ).text,
      );
      const question = { waiting_for: 'answer', question: 'Approve JSON?' };
      if (when === 'no inbox') {
        support.mockReturnValue(false);
        await expect(call('a', 'end_turn', { ...question, decision_id })).rejects.toThrow(
          'Omit decision_id',
        );
        await call('a', 'end_turn', question);
        await stop('a');
        expect(a.session().attentionKind).toBe('question');
        return;
      }
      await call('a', 'end_turn', { ...question, decision_id });
      await stop('a');
      expect(a.session().attentionKind).toBe('question');
      daemon.projects.setAutopilot({ projectId, enabled: true, limit: 1, prompt: null });
      const watchDelivery = () =>
        vi.spyOn(daemon.sessions.gemini, 'deliver').mockResolvedValue(true);
      let send = watchDelivery();
      const restart = async () => {
        const resumed = await restartWithoutDetach(a);
        send = watchDelivery();
        await resumed.status('a');
        await resumed.status('a');
        await hook('a', 'SessionStart');
      };
      if (when === 'restart') await restart();
      const permission = { subagents: [{ status: 'running' }], tool_confirmation_pending: true };
      if (when === 'hidden question') {
        await stop('a', { fullyIdle: false });
        await a.status('a', permission);
      }
      const hold =
        when === 'restart after approval' || when === 'later permission'
          ? vi.spyOn(daemon.sessions, 'takesMessage').mockReturnValue(false)
          : undefined;
      if (when === 'retry') send.mockResolvedValueOnce(false);
      await rpc.request('projects.review', {
        projectId,
        command: { kind: 'accept', decisionId: decision_id, revision: 1 },
      });
      if (when === 'later permission') await a.status('a', { tool_confirmation_pending: true });
      if (when === 'hidden question' || when === 'later permission') {
        expect(a.session().attentionKind).toBe('permission');
        await a.status('a', permission);
        expect(a.session().attentionKind).toBe('permission');
        hold?.mockRestore();
        await a.status('a', { agent_state: 'working' });
        await a.status('a');
      }
      if (when === 'restart after approval') await restart();
      expect(a.session().attention).toBeNull();
      const queue = daemon.sessions.geminiMessages;
      if (when === 'retry') {
        await waitFor(() => queue.pending(a.id)?.state === 'uncertain');
        await queue.settle();
        await delayRefresh(
          () => a.status('a', { tool_confirmation_pending: true }),
          async () => {
            queue.retry(a.id, queue.pending(a.id)!.id);
            await queue.settle();
            expect(send).toHaveBeenCalledTimes(1);
          },
        );
        expect(a.session().attentionKind).toBe('permission');
        await a.status('a');
        await queue.settle();
        queue.retry(a.id, queue.pending(a.id)!.id);
        await queue.settle();
        expect(send).toHaveBeenCalledTimes(2);
      }
      await waitFor(() => send.mock.calls.length > 0);
      await queue.settle();
      const [changeId] = daemon.projects.updates.unread(a.id);
      expect(send.mock.calls.at(-1)![0]).toMatchObject({
        conversationId: 'a',
        text: expect.stringContaining(
          `Decision ${decision_id} affects your work. Call read_change({change_id: "${changeId}"})`,
        ),
      });
      expect(daemon.projects.peekNote(a.id)).toBeNull();
      expect(queue.pending(a.id)).toBeUndefined();
    } finally {
      await rpc.request('projects.delete', { projectId });
    }
  },
);

it.each(['late receipt', 'manual retry'])(
  'keeps one project notice across Stop and Reopen until a %s',
  async (recovery) => {
    const support = vi.spyOn(geminiInbox, 'supportsGeminiMessages').mockReturnValue(true);
    onTestFinished(() => support.mockRestore());
    const a = await start();
    const file = join(home, 'a.jsonl');
    writeFileSync(file, '{}\n');
    await a.status('a');
    await hook('a', 'SessionStart');
    const project = await rpc.request('projects.create', { name: 'Export', fromSessionId: a.id });
    const { gemini, geminiMessages: queue } = daemon.sessions;
    const send = vi.spyOn(gemini, 'deliver').mockResolvedValueOnce(false).mockResolvedValue(true);
    daemon.projects.changePlan({
      projectId: project.id,
      changes: [{ kind: 'add', title: 'Export CSV', after: null, sessionId: null }],
    });
    await waitFor(() => queue.pending(a.id)?.state === 'uncertain');
    const [{ id, text }] = send.mock.calls[0]!;
    await daemon.sessions.stop(a.id);
    expect(a.session().state).toBe('ended');
    await daemon.sessions.reopen(a.id);
    const resumed = await waitForLaunch(a.id);
    await resumed.status('a');
    await hook('a', 'SessionStart');
    await queue.settle();
    expect(daemon.projects.peekNote(a.id)).toBeNull();
    expect(queue.pending(a.id)).toMatchObject({ id, count: 1, state: 'uncertain' });
    if (recovery === 'late receipt') {
      writeGeminiTurns(file, [
        {
          type: 'USER_INPUT',
          source: 'USER_EXPLICIT',
          content: '<USER_REQUEST>\n' + text + '\n</USER_REQUEST>',
        },
      ]);
      await resumed.status('a');
    } else queue.retry(a.id, id);
    await queue.settle();
    expect(queue.pending(a.id)).toBeUndefined();
    expect(send.mock.calls.map(([delivery]) => delivery.id)).toEqual(
      recovery === 'late receipt' ? [id] : [id, id],
    );
  },
);

it('keeps project tools and artifacts with their original Gemini caller', async () => {
  const a = await start(),
    b = await start();
  await a.status('a');
  await b.status('b');
  for (const [name, s] of [
    ['a', a],
    ['b', b],
  ] as const) {
    await rpc.request('projects.create', { name: 'Project ' + name, fromSessionId: s.id });
    await call(name, 'add_artifact', {
      kind: 'other',
      title: 'Report ' + name,
      url: 'https://example.com/' + name,
    });
  }
  for (const [name, s] of [
    ['a', a],
    ['b', b],
  ] as const) {
    expect(JSON.parse((await call(name, 'read_project', {})).text).project.name).toBe(
      'Project ' + name,
    );
    expect(daemon.store.artifactsOf([s.id]).map((x) => x.title)).toEqual(['Report ' + name]);
  }
});

it.each(['PreToolUse', 'PostToolUse'])(
  'starts fresh on %s with a new prompt after a missed Stop and invocation',
  async (event) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await call('a', 'end_turn', { waiting_for: 'answer', question: 'Old question?' });
    await a.status('a');
    await a.status('fork');
    await hook('a', 'PreInvocation', { lastUserInput: 'New prompt', invocationNum: 0 });
    await a.status('a', { agent_state: 'working' });
    await hook('a', event, { lastUserInput: 'New prompt' });
    await stop('a', { continuationActive: true });
    expect(a.session()).toMatchObject({ state: 'idle', attention: null });
    expect(
      daemon.store
        .activityOf([a.id])
        .filter((row) => row.kind === 'message')
        .map((row) => row.text),
    ).toContain('New prompt');
  },
);

it('keeps the active report when a tool repeats the current prompt after idle', async () => {
  const a = await start();
  await a.status('a');
  await invoke('a');
  await call('a', 'end_turn', { waiting_for: 'answer', question: 'Current question?' });
  await a.status('a');
  await hook('a', 'PreToolUse', { lastUserInput: 'Inspect this folder' });
  await stop('a');
  expect(a.session().attention).toBe('Current question?');
});

it.each(stopCases)(
  'ignores the first permission sample after $terminationReason (idle before Stop $idleBeforeStop)',
  async ({ terminationReason, idleBeforeStop }) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await call('a', 'end_turn', {
      waiting_for: 'done',
      summary: 'Finished',
      delivered: [{ item: 'A', delivered: 'B' }],
    });
    if (idleBeforeStop) await a.status('a');
    await stop('a', { terminationReason });
    const pending = { agent_state: 'tool_use', tool_confirmation_pending: true };
    await a.status('a', pending);
    expect(a.session()).toMatchObject({
      state: 'idle',
      attention: null,
      done: terminationReason === 'USER_CANCELED' ? null : { summary: 'Finished' },
    });
    expect(daemon.sessions.gemini.activeTurn(a.id)).toBeUndefined();
    await invoke('a');
    await a.status('a', pending);
    expect(a.session()).toMatchObject({
      state: 'needs_you',
      attentionKind: 'permission',
      done: null,
    });
  },
);

it.each(['USER_CANCELED', 'NO_TOOL_CALL'])(
  'ignores a repeated permission sample after %s until the next turn',
  async (terminationReason) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    const pending = { agent_state: 'tool_use', tool_confirmation_pending: true };
    await a.status('a', pending);
    await stop('a', { terminationReason, continuationActive: true });
    await a.status('a', pending);
    expect(a.session()).toMatchObject({ state: 'idle', attention: null });
    await a.status('a');
    expect(a.session().state).toBe('idle');
    await a.status('a', pending);
    expect(a.session().attentionKind).toBe('permission');
  },
);

it.each(['NO_TOOL_CALL', 'USER_CANCELED', 'ERROR'])(
  'applies a Stop stamped before the current prompt only to the earlier reply (%s)',
  async (terminationReason) => {
    const a = await start();
    await a.status('a');
    const { text, prompt, messages } = pendingGeminiComment(a.id);
    await hook('a', 'PreInvocation', { lastUserInput: text }, 1100);
    writeGeminiTurns(join(home, 'a.jsonl'), [prompt, progress]);
    const canceled = terminationReason !== 'NO_TOOL_CALL';
    if (canceled) {
      await a.status('fork');
      await a.status('a');
      expect(messages()).toEqual(['Explain.', 'Investigating.']);
    }
    await hook('a', 'PreInvocation', { lastUserInput: 'Current request' }, 1200);
    await call('a', 'end_turn', { waiting_for: 'answer', question: 'Continue?' });
    await hook('a', 'Stop', { fullyIdle: true, terminationReason }, 1150);
    expect(a.session()).toMatchObject({ state: 'working', attention: null });
    expect(messages()).toEqual(canceled ? ['Explain.'] : ['Explain.', 'Investigating.']);
    await hook('a', 'Stop', { fullyIdle: true, terminationReason: 'NO_TOOL_CALL' }, 1200);
    expect(a.session()).toMatchObject({ state: 'needs_you', attention: 'Continue?' });
  },
);

it.each(['PreInvocation', 'PreToolUse', 'PostToolUse'])(
  'ignores a %s hook stamped before the current tagged prompt',
  async (event) => {
    const a = await start();
    await a.status('a');
    await hook('a', 'PreInvocation', { lastUserInput: taggedPrompt }, 1200);
    await call('a', 'end_turn', { waiting_for: 'answer', question: 'Continue?' });
    const noteTool = spyNoteTool();
    await hook(
      'a',
      event,
      { lastUserInput: 'Old request', toolCall: { name: 'stale_tool' } },
      1199,
    );
    await stop('a');
    expect(a.session()).toMatchObject({ state: 'needs_you', attention: 'Continue?' });
    expect(noteTool).not.toHaveBeenCalled();
    const activity = daemon.store.activityOf([a.id]).map((row) => row.text);
    expect(activity).not.toContain('stale_tool');
    expect(activity).not.toContain('Old request');
  },
);

it.each(['USER_CANCELED', 'NO_TOOL_CALL'])(
  'ignores a delayed %s Stop after a new prompt',
  async (terminationReason) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await delayRefresh(
      () => stop('a', { terminationReason }),
      async () => {
        await hook('a', 'PreInvocation', { lastUserInput: 'Second request', invocationNum: 0 });
        await call('a', 'end_turn', { waiting_for: 'answer', question: 'Continue?' });
      },
    );
    expect(a.session()).toMatchObject({ state: 'working', attention: null });
    await stop('a');
    expect(a.session()).toMatchObject({ state: 'needs_you', attention: 'Continue?' });
  },
);

it.each(finalReports)(
  'rejects a delayed $report.waiting_for tool call after cancellation and a new prompt',
  async ({ report }) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    const stale = delayRefresh(
      () => call('a', 'end_turn', report),
      async () => {
        await stop('a', { terminationReason: 'USER_CANCELED' });
        await hook('a', 'PreInvocation', { lastUserInput: 'Second request', invocationNum: 0 });
        await call('a', 'end_turn', { waiting_for: 'answer', question: 'New question?' });
      },
    );
    await expect(stale).rejects.toMatchObject({ code: 'unknown_session' });
    await stop('a');
    expect(a.session()).toMatchObject({
      state: 'needs_you',
      attention: 'New question?',
      done: null,
    });
  },
);

it.each(finalReports)(
  'keeps a late $report.waiting_for result out of the next prompt',
  async ({ report }) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    const run = daemon.mcp.call.bind(daemon.mcp);
    const pending = vi.spyOn(daemon.mcp, 'call').mockImplementationOnce(async (...args) => {
      const result = await run(...args);
      await hook('a', 'PreInvocation', { lastUserInput: 'Second request', invocationNum: 0 });
      await call('a', 'end_turn', { waiting_for: 'answer', question: 'New question?' });
      return result;
    });
    try {
      await call('a', 'end_turn', report);
    } finally {
      pending.mockRestore();
    }
    await stop('a');
    expect(a.session()).toMatchObject({
      state: 'needs_you',
      attention: 'New question?',
      done: null,
    });
  },
);

it('rejects a delayed tool call when a later status starts new work', async () => {
  const a = await start();
  await a.status('a');
  const stale = delayRefresh(
    () => call('a', 'end_turn', { waiting_for: 'answer', question: 'Old question?' }),
    () => a.status('a', { agent_state: 'working' }),
  );
  await expect(stale).rejects.toMatchObject({ code: 'unknown_session' });
  await stop('a');
  expect(a.session()).toMatchObject({ state: 'idle', attention: null });
});

it('rejects a delayed tool call after the same conversation reopens', async () => {
  const a = await start();
  await a.status('a');
  const stale = delayRefresh(
    () => call('a', 'report_status', { summary: 'Old terminal' }),
    async () => {
      await daemon.sessions.stop(a.id);
      await daemon.sessions.reopen(a.id);
      const resumed = await waitForLaunch(a.id);
      await resumed.status('a');
      await call('a', 'report_status', { summary: 'New terminal' });
    },
  );
  await expect(stale).rejects.toMatchObject({ code: 'unknown_session' });
  expect(daemon.store.getStatus(a.id)?.summary).toBe('New terminal');
});

it('accepts a delayed tool call when only another conversation changes turns', async () => {
  const a = await start();
  const b = await start();
  await a.status('a');
  await b.status('b');
  await invoke('a');
  await delayRefresh(
    () => call('a', 'end_turn', { waiting_for: 'answer', question: 'Continue?' }),
    () => invoke('b'),
  );
  await stop('a');
  expect(a.session()).toMatchObject({ state: 'needs_you', attention: 'Continue?' });
  expect(b.session().state).toBe('working');
});

it('accepts a startup tool call while the first status reports work', async () => {
  const a = await start();
  await delayRefresh(
    () => call('a', 'end_turn', { waiting_for: 'answer', question: 'Continue?' }),
    () => a.status('a', { agent_state: 'working' }),
  );
  await stop('a');
  expect(a.session()).toMatchObject({ state: 'needs_you', attention: 'Continue?' });
});

it.each(
  ['PreInvocation', 'PreToolUse'].flatMap((event) =>
    ['partial', 'final', 'idle after partial'].map((stop) => ({ event, stop })),
  ),
)('ignores a $event stamped before cancellation ($stop)', async ({ event, stop: phase }) => {
  const a = await start();
  await a.status('a');
  await invoke('a');
  const earlier = Date.now();
  await waitFor(() => Date.now() > earlier);
  await stop('a', { terminationReason: 'USER_CANCELED', fullyIdle: phase === 'final' });
  if (phase === 'idle after partial') await a.status('a');
  const noteTool = spyNoteTool();
  await hook(
    'a',
    event,
    { lastUserInput: 'Old request', toolCall: { name: 'stale_tool' } },
    earlier,
  );
  expect(noteTool).not.toHaveBeenCalled();
  await expect(call('a', 'end_turn', completionReport)).rejects.toMatchObject({ code: 'invalid' });
  expect(a.session().state).toBe(phase === 'partial' ? 'working' : 'idle');
  await hook('a', 'PreInvocation', { lastUserInput: 'New request' });
  await call('a', 'end_turn', completionReport);
  await stop('a');
  expect(a.session().done?.summary).toBe('Finished');
});

it.each([true, false])(
  'accepts a new prompt already waiting when an older cancellation arrives (fully idle %s)',
  async (fullyIdle) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    const canceledAt = Date.now();
    await waitFor(() => Date.now() > canceledAt);
    await delayRefresh(
      () => hook('a', 'PreInvocation', { lastUserInput: 'New request' }),
      () => hook('a', 'Stop', { terminationReason: 'ERROR', fullyIdle }, canceledAt),
    );
    await call('a', 'end_turn', completionReport);
    await stop('a');
    expect(a.session().done?.summary).toBe('Finished');
  },
);

it.each(['status', 'invocation'])(
  'keeps an end_turn call for confirmed input when its first %s arrives during refresh',
  async (first) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await stop('a', { terminationReason: 'USER_CANCELED', fullyIdle: false });
    daemon.sessions.ownerTypes(a.terminal.id, 'Run the tests\r');
    await delayRefresh(
      () => call('a', 'end_turn', completionReport),
      async () => {
        if (first === 'status') await a.status('a', { subagents: [{ status: 'running' }] });
        else await hook('a', 'PreInvocation', { lastUserInput: 'Run the tests' });
      },
    );
    await stop('a');
    expect(a.session().done?.summary).toBe('Finished');
  },
);

it.each(['PreInvocation', 'PreToolUse'])(
  'keeps the canceled turn closed when a surviving subagent sends a continuation %s',
  async (event) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await stop('a', { terminationReason: 'ERROR', fullyIdle: false });
    await a.status('a', { subagents: [{ status: 'running' }] });
    await hook('a', event, { continuationActive: true, lastUserInput: 'Inspect this folder' });
    await expect(call('a', 'end_turn', completionReport)).rejects.toMatchObject({
      code: 'invalid',
    });
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    await hook('a', 'PreInvocation', { lastUserInput: 'New request' });
    await call('a', 'end_turn', completionReport);
    await stop('a');
    expect(a.session().done?.summary).toBe('Finished');
  },
);

it('ignores a delayed tool hook after cancellation', async () => {
  const a = await start();
  await a.status('a');
  await invoke('a');
  const noteTool = spyNoteTool();
  await delayRefresh(
    () => hook('a', 'PreToolUse', { toolCall: { name: 'stale_tool' } }),
    () => stop('a', { terminationReason: 'USER_CANCELED' }),
  );
  expect(a.session().state).toBe('idle');
  expect(daemon.sessions.gemini.activeTurn(a.id)).toBeUndefined();
  expect(noteTool).not.toHaveBeenCalled();
  expect(daemon.store.activityOf([a.id]).some((item) => item.text === 'stale_tool')).toBe(false);
});

it.each(['PreToolUse', 'PostToolUse'])(
  'ignores a delayed %s when a later status starts new work',
  async (event) => {
    const a = await start();
    await a.status('a');
    const noteTool = spyNoteTool();
    await delayRefresh(
      () => hook('a', event, { lastUserInput: 'Old request', toolCall: { name: 'stale_tool' } }),
      () => a.status('a', { agent_state: 'working' }),
    );
    expect(noteTool).not.toHaveBeenCalled();
    const activity = daemon.store.activityOf([a.id]).map((row) => row.text);
    expect(activity).not.toContain('stale_tool');
    expect(activity).not.toContain('Old request');
    await invoke('a');
    expect(daemon.store.activityOf([a.id]).map((row) => row.text)).toContain('Inspect this folder');
  },
);

it.each(['startup', 'same turn'])(
  'keeps a delayed PreToolUse across a working status during %s',
  async (phase) => {
    const a = await start();
    if (phase === 'same turn') {
      await a.status('a');
      await invoke('a');
    }
    const noteTool = spyNoteTool();
    await delayRefresh(
      () =>
        hook('a', 'PreToolUse', {
          lastUserInput: 'Inspect this folder',
          toolCall: { name: 'current_tool' },
        }),
      () => a.status('a', { agent_state: 'working' }),
    );
    expect(noteTool).toHaveBeenCalledWith(a.id, 'current_tool', undefined);
    const activity = daemon.store.activityOf([a.id]).map((row) => row.text);
    expect(activity).not.toContain('current_tool');
    expect(activity.filter((text) => text === 'Inspect this folder')).toHaveLength(1);
  },
);

it('ignores a delayed Stop when a later status starts new work', async () => {
  const a = await start();
  await a.status('a');
  await delayRefresh(
    () => stop('a', { terminationReason: 'USER_CANCELED' }),
    () => a.status('a', { agent_state: 'working' }),
  );
  expect(a.session().state).toBe('working');
});

it.each(['fork', 'draft', 'submitted'])(
  'replaces a report during status refresh only for input submitted to this conversation (%s)',
  async (source) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await call('a', 'end_turn', { waiting_for: 'answer', question: 'Continue?' });
    await a.status('a', { agent_state: 'working' });
    const running = { subagents: [{ status: 'running' }] };
    await delayRefresh(
      () =>
        source === 'fork'
          ? a.status('fork', running)
          : a.status('a', { ...running, agent_state: 'working' }),
      async () =>
        daemon.sessions.ownerTypes(
          a.terminal.id,
          source === 'draft' ? 'More detail' : 'More detail\r',
        ),
    );
    await a.status('a', running);
    await stop('a');
    expect(a.session()).toMatchObject(
      source === 'submitted'
        ? { state: 'idle', attention: null }
        : { state: 'needs_you', attention: 'Continue?' },
    );
  },
);

it.each(['pending report', 'checkout', 'first active status', 'after Enter'])(
  'protects a newer approval from an older idle Stop without prior background work (%s)',
  async (timing) => {
    const a = await start();
    await a.status('a');
    const activeTurn = timing === 'pending report' || timing === 'checkout';
    if (activeTurn) {
      await invoke('a');
      await call('a', 'end_turn', completionReport);
    } else if (timing === 'after Enter')
      daemon.sessions.ownerTypes(a.terminal.id, 'Run the tests\r');
    const at = Date.now();
    await waitFor(() => Date.now() > at);
    const delayed = () =>
      hook('a', 'Stop', { fullyIdle: true, terminationReason: 'NO_TOOL_CALL' }, at);
    const approval = () => a.status('a', { tool_confirmation_pending: true });
    if (timing === 'checkout') {
      vi.spyOn(daemon['checkoutWatch'], 'check').mockImplementationOnce(async () => {
        await approval();
        return null;
      });
      await delayed();
    } else if (timing === 'first active status') {
      await approval();
      await delayed();
    } else await delayRefresh(approval, delayed);
    expect(a.session()).toMatchObject({
      state: 'needs_you',
      attentionKind: 'permission',
      done: null,
    });
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    expect(daemon.store.geminiStops(a.id)).not.toContain(at);
    await stop('a');
    expect(a.session().state).toBe('idle');
    if (activeTurn) expect(a.session().done?.summary).toBe('Finished');
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it.each([
  ['checkout', 'approval'],
  ['checkout', 'subagent'],
  ['checkout', 'partial Stop'],
  ['checkout', 'unconfirmed send'],
  ['refresh', 'approval'],
  ['refresh', 'subagent'],
  ['refresh', 'partial Stop'],
  ['refresh', 'unconfirmed send'],
])(
  'orders a Stop and work reported in the same millisecond during %s (%s)',
  async (timing, work) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await call('a', 'end_turn', completionReport);
    const report = () => {
      if (work === 'unconfirmed send') {
        const send = vi.spyOn(geminiInbox, 'sendToGemini').mockResolvedValueOnce(false);
        onTestFinished(() => send.mockRestore());
        return daemon.sessions.gemini.deliver(followUpDelivery());
      }
      if (work === 'partial Stop') return stop('a', { fullyIdle: false });
      return a.status(
        'a',
        work === 'approval'
          ? { tool_confirmation_pending: true }
          : { subagents: [{ status: 'running' }] },
      );
    };
    const at = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(at);
    try {
      if (timing === 'checkout') {
        vi.spyOn(daemon['checkoutWatch'], 'check').mockImplementationOnce(async () => {
          await report();
          return null;
        });
        await stop('a');
      } else await delayRefresh(() => stop('a'), report);
      expect(a.session()).toMatchObject(
        work === 'approval'
          ? { state: 'needs_you', attentionKind: 'permission', done: null }
          : { state: 'working', done: null },
      );
      expect((await daemon.sessions.restartStatus()).safe).toBe(false);
      expect(daemon.store.geminiStops(a.id)).not.toContain(at);
      await stop('a');
      expect(a.session()).toMatchObject({ state: 'idle', done: { summary: 'Finished' } });
      expect((await daemon.sessions.restartStatus()).safe).toBe(true);
    } finally {
      clock.mockRestore();
    }
  },
);

it.each(['refresh', 'pending report', 'checkout', 'cancellation'])(
  'ignores a delayed Stop when the same turn reports newer background work (%s)',
  async (timing) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await call('a', 'end_turn', completionReport);
    const at = Date.now();
    const terminationReason = timing === 'cancellation' ? 'USER_CANCELED' : 'NO_TOOL_CALL';
    const delayed = () => hook('a', 'Stop', { fullyIdle: true, terminationReason }, at);
    const running = () => a.status('a', { subagents: [{ status: 'running' }] });
    await waitFor(() => Date.now() > at);
    if (timing === 'checkout') {
      vi.spyOn(daemon['checkoutWatch'], 'check').mockImplementationOnce(async () => {
        await running();
        return null;
      });
      await delayed();
    } else if (timing === 'pending report') await delayRefresh(running, delayed);
    else await delayRefresh(delayed, running);
    expect(a.session()).toMatchObject({ state: 'working', done: null });
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    await stop('a');
    expect(a.session()).toMatchObject({ state: 'idle', done: { summary: 'Finished' } });
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it.each(['NO_TOOL_CALL', 'USER_CANCELED'])(
  'retires an older pending subagent report when a fresh Stop ends the turn (%s)',
  async (terminationReason) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await call('a', 'end_turn', completionReport);
    await delayRefresh(
      () => a.status('a', { subagents: [{ status: 'running' }], tool_confirmation_pending: true }),
      async () => {
        await stop('a', { terminationReason });
        expect((await daemon.sessions.restartStatus()).safe).toBe(true);
        expect(daemon.sessions.gemini.blocksInput(a.terminal.id)).toBe(false);
      },
    );
    expect(a.session().state).toBe('idle');
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it('accepts a delayed Stop across a status update for the same turn', async () => {
  const a = await start();
  await a.status('a');
  await invoke('a');
  await call('a', 'end_turn', { waiting_for: 'answer', question: 'Continue?' });
  await delayRefresh(
    () => stop('a'),
    () => a.status('a'),
  );
  expect(a.session()).toMatchObject({ state: 'needs_you', attention: 'Continue?' });
});

it.each(finalReports)(
  'keeps newer input and its $report.waiting_for report when a delayed PreInvocation resumes',
  async ({ report, expected }) => {
    const a = await start();
    await a.status('a');
    await delayRefresh(
      () => hook('a', 'PreInvocation', { lastUserInput: 'Old request', invocationNum: 0 }),
      async () => {
        await a.status('a', { agent_state: 'working' });
        await invoke('a');
        await call('a', 'end_turn', report);
      },
    );
    await stop('a');
    expect(a.session()).toMatchObject(expected);
    const messages = daemon.store.activityOf([a.id]).filter((item) => item.kind === 'message');
    expect(messages.map((item) => item.text)).toEqual(['Inspect this folder']);
  },
);

it.each(['at startup', 'after idle', 'after a missed Stop'])(
  'accepts a delayed PreInvocation as the first input when status reports work %s',
  async (phase) => {
    const a = await start();
    if (phase === 'after a missed Stop') await a.status('a', { agent_state: 'working' });
    if (phase !== 'at startup') await a.status('a');
    const result = await delayRefresh(
      () => invoke('a'),
      () => a.status('a', { agent_state: 'working' }),
    );
    expect(result?.stdout).toContain('Act in this session.');
    expect(daemon.store.activityOf([a.id]).map((row) => row.text)).toContain('Inspect this folder');
  },
);

async function delayRefresh<T>(send: () => Promise<T>, during: () => Promise<unknown>) {
  const pending = Promise.withResolvers<void>();
  const refreshAgents = daemon.sessions.refreshAgents.bind(daemon.sessions);
  const refresh = vi.spyOn(daemon.sessions, 'refreshAgents').mockImplementationOnce(async () => {
    await pending.promise;
    await refreshAgents();
  });
  const old = send();
  try {
    await waitFor(() => refresh.mock.calls.length > 0);
    await during();
  } finally {
    refresh.mockRestore();
    pending.resolve();
  }
  return old;
}

it.skipIf(process.platform === 'win32')(
  'reports refused Gemini messages and answers as unqueued',
  async () => {
    const a = await start();
    await a.status('a');
    const invalid = 'bad\0input';
    const label = { from: 'owner', purpose: 'answer' } as const;
    expect(daemon.sessions.sendToAgent(a.id, invalid, { label })).toBe(false);
    expect(await daemon.sessions.deliverToAgent(a.id, invalid, { label })).toBe(false);
    expect(
      daemon.sessions.sendToAgent(a.id, 'Canceled', { label, signal: AbortSignal.abort() }),
    ).toBe(false);
    daemon.store.updateSession(a.id, {
      state: 'needs_you',
      attentionKind: 'question',
      attention: 'Which branch?',
      attentionOptions: [invalid, 'main'],
    });
    expect(await chooseOption(a.id, 0)).toBe(false);
    expect(a.session().attention).toBe('Which branch?');
    expect(daemon.sessions.geminiMessages.pending(a.id)).toBeUndefined();
  },
);

it.skipIf(process.platform === 'win32').each(['saved prompt', 'terminal', 'retry'])(
  'drops a queued Gemini choice after the owner answers first (%s)',
  async (source) => {
    const a = await start();
    await a.status('a');
    await askWhichBranch();
    const file = join(home, 'a.jsonl');
    writeFileSync(file, '');
    const queue = daemon.sessions.geminiMessages;
    vi.spyOn(daemon.sessions.gemini, 'deliver').mockResolvedValueOnce(false);
    if (source !== 'retry') {
      daemon.sessions.sendToAgent(a.id, 'Earlier message', {
        label: { from: 'sessionhub', purpose: 'test' },
      });
      await queue.settle();
    }
    expect(await chooseOption(a.id, 0)).toBe(true);
    await queue.settle();
    const pending = queue.pending(a.id)!;
    expect(pending.count).toBe(source === 'retry' ? 1 : 2);
    if (source === 'terminal') daemon.sessions.ownerTypes(a.terminal.id, 'Use release\r');
    else expect(await daemon.sessions.sendPrompt(a.id, 'Use release', true)).toBe(true);
    queue.retry(a.id, pending.id);
    await queue.settle();
    expect(queue.pending(a.id)).toBeUndefined();
    const transcript = readFileSync(file, 'utf8');
    if (source !== 'retry') expect(transcript).toContain('Earlier message');
    expect(transcript).not.toContain('main');
    expect(a.session()).toMatchObject({ state: 'working', attention: null });
  },
);

it('keeps a Gemini question open until the owner submits to the bound terminal', async () => {
  const a = await start();
  await a.status('a');
  await detachGemini(a);
  await daemon.sessions.reopen(a.id);
  const resumed = await waitForLaunch(a.id);
  await resumed.status('a');
  await askWhichBranch();
  daemon.sessions.ownerTypes(a.terminal.id, 'Old terminal\r');
  await resumed.status('fork');
  daemon.sessions.ownerTypes(resumed.terminal.id, 'Other conversation\r');
  await resumed.status('a');
  daemon.sessions.ownerTypes(resumed.terminal.id, 'release');
  expect(a.session()).toMatchObject({ state: 'needs_you', attention: 'Which branch?' });
  daemon.sessions.ownerTypes(resumed.terminal.id, '\r');
  expect(a.session()).toMatchObject({ state: 'working', attention: null });
});

it('keeps a Gemini question open after a saved draft and a prompt sent in a fork', async () => {
  const a = await start();
  await a.status('a');
  await askWhichBranch();
  expect(await daemon.sessions.sendPrompt(a.id, 'Use release', false)).toBe(true);
  expect(a.session()).toMatchObject({ state: 'needs_you', attention: 'Which branch?' });
  await a.status('fork');
  expect(await daemon.sessions.sendPrompt(a.id, 'Other conversation', true)).toBe(true);
  await a.status('a');
  expect(a.session()).toMatchObject({ state: 'needs_you', attention: 'Which branch?' });
});

async function submitSavedAnswer(sessionId: string, beforeEnter: () => Promise<unknown>) {
  const typed = Promise.withResolvers<void>();
  const write = daemon.host.write.bind(daemon.host);
  vi.spyOn(daemon.host, 'write').mockImplementationOnce((id, data) => {
    write(id, data);
    typed.resolve();
  });
  const sent = daemon.sessions.sendPrompt(sessionId, 'Use release', true);
  await typed.promise;
  return delayRefresh(() => sent, beforeEnter);
}

it('keeps the original question when Gemini switches to a fork before Enter', async () => {
  const a = await start();
  await a.status('a');
  await askWhichBranch();
  expect(await submitSavedAnswer(a.id, () => a.status('fork'))).toBe(true);
  await a.status('a');
  expect(a.session()).toMatchObject({ state: 'needs_you', attention: 'Which branch?' });
});

it.each(['during refresh', 'before Enter'])(
  'keeps a replacement question that arrives %s for a saved prompt',
  async (when) => {
    const a = await start();
    await a.status('a');
    await askWhichBranch();
    const sent =
      when === 'during refresh'
        ? await delayRefresh(
            () => daemon.sessions.sendPrompt(a.id, 'Use release', true),
            askWhichBranch,
          )
        : await submitSavedAnswer(a.id, askWhichBranch);
    expect(sent).toBe(true);
    expect(a.session()).toMatchObject({ state: 'needs_you', attention: 'Which branch?' });
  },
);

it.skipIf(process.platform === 'win32')(
  'refuses a fresh choice while a saved answer waits for Enter',
  async () => {
    const a = await start();
    await a.status('a');
    await askWhichBranch();
    const sent = await submitSavedAnswer(a.id, async () => {
      expect(await chooseOption(a.id, 0)).toBe(false);
    });
    expect(sent).toBe(true);
    expect(daemon.sessions.geminiMessages.pending(a.id)).toBeUndefined();
  },
);

it.skipIf(process.platform === 'win32').each(['a', 'fork'])(
  'holds a retry until the saved answer reaches conversation %s',
  async (conversation) => {
    const a = await start();
    await a.status('a');
    await askWhichBranch();
    const file = join(home, 'a.jsonl');
    writeFileSync(file, '');
    const queue = daemon.sessions.geminiMessages;
    const send = vi.spyOn(daemon.sessions.gemini, 'deliver').mockResolvedValueOnce(false);
    expect(await chooseOption(a.id, 0)).toBe(true);
    await queue.settle();
    const { id } = queue.pending(a.id)!;
    const sent = await submitSavedAnswer(a.id, async () => {
      queue.retry(a.id, id);
      if (conversation === 'fork') await a.status('fork');
    });
    await queue.settle();
    expect(sent).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe('');
    if (conversation === 'fork') {
      expect(queue.pending(a.id)).toMatchObject({ id, state: 'uncertain' });
      expect(a.session()).toMatchObject({ state: 'needs_you', attention: 'Which branch?' });
      const [{ text }] = send.mock.calls[0]!;
      writeFileSync(
        file,
        JSON.stringify({
          type: 'USER_INPUT',
          source: 'USER_EXPLICIT',
          status: 'DONE',
          content: '<USER_REQUEST>\n' + text + '\n</USER_REQUEST>',
        }) + '\n',
      );
      await a.status('a');
      await queue.settle();
    }
    expect(queue.pending(a.id)).toBeUndefined();
    expect(a.session()).toMatchObject({ state: 'working', attention: null });
  },
);

it.skipIf(process.platform === 'win32')(
  'preserves an identical new Gemini question while checking the selected answer',
  async () => {
    const a = await start();
    await a.status('a');
    await askWhichBranch();
    const queued = await delayRefresh(() => chooseOption(a.id, 0), askWhichBranch);
    await daemon.sessions.geminiMessages.settle();
    expect(queued).toBe(false);
    expect(a.session()).toMatchObject({ state: 'needs_you', attention: 'Which branch?' });
    expect(existsSync(join(home, 'a.jsonl'))).toBe(false);
  },
);

it.skipIf(process.platform === 'win32')(
  'does not count a queued answer as a working turn before handoff',
  async () => {
    const a = await start();
    await a.status('a');
    await askWhichBranch();
    const blocked = Promise.withResolvers<boolean>();
    vi.spyOn(daemon.sessions.gemini, 'deliver').mockReturnValueOnce(blocked.promise);
    expect(await chooseOption(a.id, 0)).toBe(true);
    try {
      expect(a.session().state).toBe('needs_you');
      expect(await chooseOption(a.id, 1)).toBe(false);
    } finally {
      blocked.resolve(false);
    }
    await daemon.sessions.geminiMessages.settle();
    expect(a.session().attention).toBe('Which branch?');
  },
);

it.skipIf(process.platform === 'win32')(
  'wakes a restored private message when the first PR read follows the idle status',
  async () => {
    const config = await rpc.request('config.get', {});
    await rpc.request('config.set', {
      config: { ...config, hosts: { github: { ...config.hosts.github, enabled: true } } },
    });
    const a = await start();
    await a.status('a');
    const { store } = daemon;
    const url = 'https://github.com/acme/widgets/pull/5';
    store.addArtifact(a.id, { kind: 'pr', title: '#5', url });
    const key = daemon.reviews.keyOf(url)!;
    const { detail } = prRead();
    store.saveHostItem(key, { kind: 'pr', title: 'PR', fetchedAt: 1, final: false, detail });
    const threadId = store.createThread({
      sessionId: a.id,
      root: cwd(),
      path: 'a',
      fromLine: 1,
      toLine: 1,
    });
    const id = store.addMessage({
      threadId,
      author: 'you',
      authorName: 'You',
      body: 'private note',
      privateReplyPending: true,
    });
    const prior = new GeminiQueue(store, () => undefined, vi.fn(), shellEnv);
    const queued = prior.enqueue(a.id, 'private note', {
      label: { from: 'owner', purpose: 'comment' },
      commentId: -id,
      discussion: { key, ref: 'conflict' },
      beforeSubmit: () => store.openDiscussion(key, 'conflict', 1),
    });
    await prior.stop();
    expect(await queued).toBe(false);
    await a.status('a');
    await daemon.sessions.geminiMessages.settle();
    expect(daemon.overview(a.id).pendingDelivery?.state).toBe('checking');
    await daemon.reviews.poll(true);
    await new Promise<void>((resolve) => setImmediate(resolve));
    await daemon.sessions.geminiMessages.settle();
    expect(daemon.overview(a.id).pendingDelivery).toBeUndefined();
    expect(readFileSync(join(home, 'a.jsonl'), 'utf8')).toContain('private note');
  },
);

it.skipIf(process.platform === 'win32')(
  'recovers a queued local comment after restart without sending it to the fork',
  async () => {
    const a = await start();
    await a.status('a');
    await a.status('fork');
    const { geminiMessages } = daemon.sessions;
    const pending = daemon.threads.create({
      sessionId: a.id,
      root: cwd(),
      path: 'example.ts',
      fromLine: 1,
      toLine: 1,
      body: 'Fix this line.',
    });
    await waitFor(() => !!geminiMessages.pending(a.id));
    const thread = daemon.store.threadsOf(a.id)[0]!;
    const rejected = expect(pending).rejects.toThrow(/queued for the original/);
    await geminiMessages.stop();
    await rejected;
    const send = vi.fn(async () => true);
    const restarted = new GeminiQueue(
      daemon.store,
      (id) => daemon.sessions.geminiDeliveryStatus(id),
      vi.fn(),
      shellEnv,
      send,
      (id, comment) => daemon.threads.confirmComment(id, comment),
    );
    restarted.wake(a.id);
    await restarted.settle();
    expect(send).not.toHaveBeenCalled();
    await a.status('a');
    restarted.wake(a.id);
    await restarted.settle();
    expect(send).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        conversationId: 'a',
        text: expect.stringContaining('Fix this line.'),
      }),
    );
    expect(daemon.store.getThread(thread.id)?.messages.map((m) => m.body)).toEqual([
      'Fix this line.',
    ]);
    expect(restarted.pending(a.id)).toBeUndefined();
  },
);

function chooseOption(sessionId: string, option: number) {
  return daemon.sessions.chooseOption(
    sessionId,
    option,
    daemon.overview(sessionId).session.questionId,
  );
}

async function askWhichBranch() {
  await invoke('a');
  await call('a', 'end_turn', {
    waiting_for: 'answer',
    question: 'Which branch?',
    options: ['main', 'release'],
  });
  await stop('a');
}

it('keeps the question and draft when the terminal rejects Enter', async () => {
  const a = await start();
  await a.status('a');
  await askWhichBranch();
  daemon.sessions.ownerTypes(a.terminal.id, 'Use release');
  vi.spyOn(daemon.host, 'write').mockImplementationOnce(() => {
    throw new Error('Write failed');
  });
  const submit = () => daemon.sessions.ownerTypes(a.terminal.id, '\r');
  expect(submit).toThrow('Write failed');
  expect(a.session()).toMatchObject({ state: 'needs_you', attention: 'Which branch?' });
  submit();
  expect(a.session()).toMatchObject({ state: 'working', attention: null });
});

it.skipIf(process.platform === 'win32')(
  'does not retry an uncertain choice after a typed answer and before the next status',
  async () => {
    const a = await start();
    await a.status('a');
    await askWhichBranch();
    writeFileSync(join(home, 'a.jsonl'), '');
    const queue = daemon.sessions.geminiMessages;
    const send = vi.spyOn(daemon.sessions.gemini, 'deliver').mockResolvedValue(false);
    expect(await chooseOption(a.id, 0)).toBe(true);
    await queue.settle();
    const { id } = queue.pending(a.id)!;

    daemon.sessions.ownerTypes(a.terminal.id, 'Use release');
    expect(a.session().attention).toBe('Which branch?');
    daemon.sessions.ownerTypes(a.terminal.id, '\r');
    queue.retry(a.id, id);
    await queue.settle();

    expect(send).toHaveBeenCalledOnce();
    expect(queue.pending(a.id)).toBeUndefined();
    expect(a.session()).toMatchObject({ state: 'working', attention: null });
  },
);

it.skipIf(process.platform === 'win32')(
  'clears a saved Gemini question without an ID for an answer accepted after detach',
  async () => {
    const a = await start();
    await a.status('a');
    daemon.store.updateSession(a.id, {
      state: 'needs_you',
      attentionKind: 'question',
      attention: 'Which branch?',
      attentionOptions: ['main', 'release'],
    });
    writeProgram(
      home,
      'agy',
      `if [ "$4" = "--prompt-interactive" ]; then
  touch "$HOME/sending"
  while [ ! -f "$HOME/accept" ]; do sleep 0.05; done
fi
${readFileSync(join(home, 'agy'), 'utf8')}`,
    );
    expect(await chooseOption(a.id, 0)).toBe(true);
    await waitFor(() => existsSync(join(home, 'sending')));
    daemon.host.write(a.terminal.id, 'quit\r');
    await waitFor(() => a.session().needsReopen);
    expect(a.session().attention).toBe('Which branch?');
    writeFileSync(join(home, 'accept'), '');
    await daemon.sessions.geminiMessages.settle();
    expect(a.session()).toMatchObject({
      needsReopen: true,
      state: 'idle',
      attention: null,
      attentionOptions: null,
    });
    await daemon.sessions.reopen(a.id);
    const resumed = await waitForLaunch(a.id);
    await resumed.status('a');
    expect(await chooseOption(a.id, 1)).toBe(false);
    expect(readFileSync(join(home, 'a.jsonl'), 'utf8').trim().split('\n')).toHaveLength(1);
  },
);

it.skipIf(process.platform === 'win32').each([
  { question: 'the original question', repeated: false },
  { question: 'a hidden question', repeated: false, hidden: true },
  { question: 'a new identical question', repeated: true },
])('reconciles an uncertain answer after restart with $question', async ({ repeated, hidden }) => {
  const a = await start();
  await a.status('a');
  await askWhichBranch();
  const send = vi.spyOn(daemon.sessions.gemini, 'deliver').mockResolvedValueOnce(false);
  expect(await chooseOption(a.id, 0)).toBe(true);
  await daemon.sessions.geminiMessages.settle();
  const [{ text, transcriptPath }] = send.mock.calls[0]!;
  rpc.close();
  await daemon.stop();
  await boot();
  await waitFor(() => {
    const terminal = daemon.sessions.agentTerminal(a.id);
    return !!terminal && terminal.id !== a.terminal.id;
  });
  const resumed = await waitForLaunch(a.id);
  await resumed.status('a');
  await daemon.sessions.geminiMessages.settle();
  expect(a.session().attention).toBe('Which branch?');
  expect(await chooseOption(a.id, 1)).toBe(false);
  if (repeated) await askWhichBranch();
  if (hidden) await stop('a', { fullyIdle: false });

  writeFileSync(
    transcriptPath,
    JSON.stringify({
      type: 'USER_INPUT',
      source: 'USER_EXPLICIT',
      status: 'DONE',
      content: '<USER_REQUEST>\n' + text + '\n</USER_REQUEST>',
    }) + '\n',
  );
  await resumed.status('a', hidden ? { agent_state: 'unknown' } : {});
  await daemon.sessions.geminiMessages.settle();
  expect(daemon.sessions.geminiMessages.pending(a.id)).toBeUndefined();
  expect(a.session()).toMatchObject(
    repeated
      ? { state: 'needs_you', attention: 'Which branch?', attentionOptions: ['main', 'release'] }
      : { state: 'working', attention: null, attentionOptions: null },
  );
  expect(await chooseOption(a.id, 1)).toBe(repeated);
  if (!repeated) {
    await resumed.status('a');
    expect(a.session().state).toBe('idle');
  }
});

async function uncertainDelivery(kind: 'choice' | 'comment' = 'choice') {
  const support = vi.spyOn(geminiInbox, 'supportsGeminiMessages').mockReturnValue(true);
  onTestFinished(() => support.mockRestore());
  const a = await start();
  await a.status('a');
  await askWhichBranch();
  const { gemini, geminiMessages: queue } = daemon.sessions;
  const send = vi.spyOn(gemini, 'deliver').mockResolvedValueOnce(false);
  if (kind === 'choice') expect(await chooseOption(a.id, 0)).toBe(true);
  else
    expect(
      daemon.sessions.sendToAgent(a.id, 'Run the tests', {
        label: { from: 'owner', purpose: 'comment' },
      }),
    ).toBe(true);
  await queue.settle();
  expect(queue.pending(a.id)?.state).toBe('uncertain');
  const [{ text, transcriptPath }] = send.mock.calls[0]!;
  const writeReceipt = (at: number) =>
    writeGeminiTurns(transcriptPath, [
      {
        type: 'USER_INPUT',
        source: 'USER_EXPLICIT',
        content: '<USER_REQUEST>\n' + text + '\n</USER_REQUEST>',
        at,
      },
    ]);
  return { a, queue, send, text, writeReceipt };
}

it.each(['before', 'after', 'retry after'])(
  'orders an undated Gemini receipt for a send %s partial cancellation',
  async (timing) => {
    const a = await start();
    await a.status('a');
    const { gemini, geminiMessages: queue } = daemon.sessions;
    const support = vi.spyOn(geminiInbox, 'supportsGeminiMessages').mockReturnValue(true);
    onTestFinished(() => support.mockRestore());
    const send = vi.spyOn(gemini, 'deliver').mockResolvedValue(false);
    const submit = async () => {
      expect(
        daemon.sessions.sendToAgent(a.id, 'Run the tests', {
          label: { from: 'owner', purpose: 'comment' },
        }),
      ).toBe(true);
      await queue.settle();
    };
    writeFileSync(join(home, 'a.jsonl'), '');
    if (timing !== 'after') await submit();
    const canceledAt = Date.now();
    await hook('a', 'Stop', { fullyIdle: false, terminationReason: 'USER_CANCELED' }, canceledAt);
    await waitFor(() => Date.now() > canceledAt);
    if (timing === 'after') await submit();
    if (timing === 'retry after') {
      queue.retry(a.id, queue.pending(a.id)!.id);
      await queue.settle();
    }
    const [{ text, transcriptPath }] = send.mock.calls.at(-1)!;
    writeFileSync(
      transcriptPath,
      JSON.stringify({
        type: 'USER_INPUT',
        source: 'USER_EXPLICIT',
        status: 'DONE',
        content: '<USER_REQUEST>\n' + text + '\n</USER_REQUEST>',
      }) + '\n',
    );
    queue.wake(a.id);
    await queue.settle();
    expect(queue.pending(a.id)).toBeUndefined();
    await a.status('a', { subagents: [{ status: 'running' }] });
    const report = call('a', 'end_turn', completionReport);
    if (timing === 'before') await expect(report).rejects.toMatchObject({ code: 'invalid' });
    else await report;
    await stop('a');
    expect(a.session().done?.summary).toBe(timing === 'before' ? undefined : 'Finished');
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it.each([
  'pending',
  'progress',
  'undated progress',
  'progress tied with previous Stop',
  'answered at Stop',
  'answered before another prompt',
])('reconciles a recovered choice on reconnect (%s)', async (state) => {
  const { a, queue, send, text } = await uncertainDelivery();
  await detachGemini(a);
  const [{ transcriptPath }] = send.mock.calls[0]!;
  const tied = state === 'progress tied with previous Stop';
  const time = new Date(tied ? daemon.store.geminiStops(a.id).at(-1)! : Date.now()).toISOString();
  const prompt = {
    type: 'USER_INPUT',
    source: 'USER_EXPLICIT',
    status: 'DONE',
    content: '<USER_REQUEST>\n' + text + '\n</USER_REQUEST>',
    ...((tied || state === 'progress') && { created_at: time }),
  };
  const unfinished = state === 'pending' || state.includes('progress');
  const answer = { ...(unfinished ? progress : finalAnswer), status: 'DONE', created_at: time };
  const rows = [JSON.stringify(prompt)];
  if (state !== 'pending') rows.push(JSON.stringify(answer));
  if (state === 'answered before another prompt')
    rows.push(
      JSON.stringify({
        ...prompt,
        content: '<USER_REQUEST>Next</USER_REQUEST>',
        created_at: time,
      }),
    );
  writeFileSync(transcriptPath, rows.join('\n') + '\n');
  if (state === 'answered at Stop') await stop('a');
  const written = Date.now();
  await waitFor(() => Date.now() > written);
  await daemon.sessions.reopen(a.id);
  const resumed = await waitForLaunch(a.id);
  await resumed.status('a');
  await queue.settle();
  expect(queue.pending(a.id)).toBeUndefined();
  await resumed.status('a');
  if (unfinished) {
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    expect(daemon.sessions.gemini.stopCheck(a.id)()).toBeUndefined();
    await call('a', 'end_turn', completionReport);
    await stop('a');
    expect(a.session().done?.summary).toBe('Finished');
  } else
    await expect(call('a', 'end_turn', completionReport)).rejects.toMatchObject({
      code: 'invalid',
    });
  expect((await daemon.sessions.restartStatus()).safe).toBe(true);
});

it.each(['retained turn', 'matching invocation'])(
  'records a recovered comment once when a subagent keeps the parent turn open (%s)',
  async (timing) => {
    const { a, queue, text, writeReceipt } = await uncertainDelivery('comment');
    const invoked = timing === 'matching invocation';
    await hook('a', 'PreInvocation', { lastUserInput: invoked ? text : 'Previous request' });
    await call('a', 'end_turn', completionReport);
    await a.status('a', { subagents: [{ status: 'running' }] });
    const earlier = Date.now();
    await waitFor(() => Date.now() > earlier);
    writeReceipt(Date.now());
    queue.wake(a.id);
    await queue.settle();
    expect(queue.pending(a.id)).toBeUndefined();
    if (!invoked) {
      await hook('a', 'Stop', { fullyIdle: true }, earlier);
      expect((await daemon.sessions.restartStatus()).safe).toBe(false);
      await call('a', 'end_turn', { waiting_for: 'answer', question: 'Deploy?' });
    }
    await stop('a');
    if (invoked) expect(a.session().done?.summary).toBe('Finished');
    else expect(a.session().attention).toBe('Deploy?');
  },
);

it.each(['background only', 'delayed Stop', 'older receipt', 'saved question'])(
  'recovers a Gemini comment without treating it as a choice (%s)',
  async (timing) => {
    const { a, queue, send, writeReceipt } = await uncertainDelivery('comment');
    const at = Date.now();
    if (timing !== 'saved question')
      await hook('a', 'Stop', { fullyIdle: false, terminationReason: 'USER_CANCELED' }, at);
    await waitFor(() => Date.now() > at + 2);
    writeReceipt(timing === 'older receipt' ? at - 1 : at + 2);
    queue.wake(a.id);
    await queue.settle();
    expect(queue.pending(a.id)).toBeUndefined();
    expect(send).toHaveBeenCalledOnce();
    if (timing === 'older receipt' || timing === 'saved question') {
      if (timing === 'older receipt') await stop('a');
      expect(a.session()).toMatchObject({
        state: 'needs_you',
        attention: 'Which branch?',
        attentionOptions: ['main', 'release'],
      });
      expect((await daemon.sessions.restartStatus()).safe).toBe(timing === 'older receipt');
      return;
    }
    if (timing === 'delayed Stop') await hook('a', 'Stop', { fullyIdle: true }, at + 1);
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    await a.status('a', { subagents: [{ status: 'running' }] });
    await call('a', 'end_turn', completionReport);
    await stop('a');
    expect(a.session()).toMatchObject({ state: 'idle', done: { summary: 'Finished' } });
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it.each(['reconnect', 'restart'])(
  'accepts end_turn for a receipt that predates the first idle report after %s',
  async (mode) => {
    const { a, writeReceipt } = await uncertainDelivery();
    if (mode === 'reconnect') await detachGemini(a);
    else {
      rpc.close();
      await daemon.stop();
    }
    writeReceipt(Date.now());
    if (mode === 'reconnect') await daemon.sessions.reopen(a.id);
    else {
      await boot();
      await waitFor(() => !a.session().needsReopen);
    }
    const resumed = await waitForLaunch(a.id);
    await resumed.status('a');
    await daemon.sessions.geminiMessages.settle();
    expect(daemon.sessions.geminiMessages.pending(a.id)).toBeUndefined();
    await call('a', 'end_turn', completionReport);
    await stop('a');
    expect(a.session()).toMatchObject({
      state: 'idle',
      attention: null,
      done: { summary: 'Finished' },
    });
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it('does not open a new turn for a receipt older than confirmed idle on reconnect', async () => {
  const { a, queue, writeReceipt } = await uncertainDelivery();
  await detachGemini(a);
  const earlier = Date.now();
  await daemon.sessions.reopen(a.id);
  const resumed = await waitForLaunch(a.id);
  await resumed.status('a');
  await resumed.status('a');
  writeReceipt(earlier);
  queue.wake(a.id);
  await queue.settle();
  expect(queue.pending(a.id)).toBeUndefined();
  await expect(call('a', 'end_turn', completionReport)).rejects.toMatchObject({ code: 'invalid' });
});

it.each(['before status', 'working parent', 'subagent'])(
  'accepts end_turn after recovering a choice without prior background activity (%s)',
  async (next) => {
    const { a, queue, send, writeReceipt } = await uncertainDelivery();
    const before = Date.now();
    await waitFor(() => Date.now() > before);
    writeReceipt(Date.now());
    queue.wake(a.id);
    await queue.settle();
    expect(queue.pending(a.id)).toBeUndefined();
    expect(send).toHaveBeenCalledOnce();
    if (next === 'working parent') await a.status('a', { agent_state: 'working' });
    if (next === 'subagent') await a.status('a', { subagents: [{ status: 'running' }] });
    await call('a', 'end_turn', completionReport);
    await stop('a');
    expect(a.session()).toMatchObject({
      state: 'idle',
      attention: null,
      done: { summary: 'Finished' },
    });
  },
);

it.each([
  'delayed Stop',
  'pending idle after partial Stop',
  'pending idle after subagent',
  'already idle',
])('checks restart safety when recovering a choice from the transcript (%s)', async (timing) => {
  const { a, queue, send, writeReceipt } = await uncertainDelivery();
  const beforeIdle = Date.now();
  if (timing === 'already idle') await a.status('a');
  if (timing === 'pending idle after partial Stop') await stop('a', { fullyIdle: false });
  else await a.status('a', { subagents: [{ status: 'running' }] });
  await queue.settle();
  const recover = async () => {
    writeReceipt(timing === 'already idle' ? beforeIdle : Date.now());
    queue.wake(a.id);
    await queue.settle();
    expect(queue.pending(a.id)).toBeUndefined();
    expect(send).toHaveBeenCalledOnce();
  };
  if (timing === 'delayed Stop') {
    const earlier = Date.now();
    await waitFor(() => Date.now() > earlier);
    await recover();
    await hook('a', 'Stop', { fullyIdle: true }, earlier);
  } else await delayRefresh(() => a.status('a'), recover);
  if (timing === 'already idle') {
    expect(a.session().state).toBe('idle');
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
    return;
  }
  expect((await daemon.sessions.restartStatus()).safe).toBe(false);
  expect(a.session()).toMatchObject({ state: 'working', attention: null });
  await a.status('a', { subagents: [{ status: 'running' }] });
  await call('a', 'end_turn', completionReport);
  await stop('a');
  expect(a.session().done?.summary).toBe('Finished');
  expect((await daemon.sessions.restartStatus()).safe).toBe(true);
});

it.each([
  { timing: 'after an ordinary Stop', offset: 2, accepted: true, ordinary: true },
  { timing: 'newer', offset: 1, accepted: true },
  { timing: 'older', offset: -1, accepted: false },
  { timing: 'simultaneous', offset: 0, accepted: false },
  { timing: 'already invoked', offset: 1, accepted: true, invoked: true },
  { timing: 'before another partial Stop', offset: 1, accepted: true, later: 'NO_TOOL_CALL' },
  { timing: 'before another cancellation', offset: 1, accepted: false, later: 'ERROR' },
])(
  'reconciles an uncertain choice receipt after a partial Stop ($timing)',
  async ({ offset, accepted, invoked, later, ordinary }) => {
    const { a, queue, send, text, writeReceipt } = await uncertainDelivery();
    const stopAt = Date.now();
    const terminationReason = ordinary ? 'NO_TOOL_CALL' : 'USER_CANCELED';
    await hook('a', 'Stop', { fullyIdle: false, terminationReason }, stopAt);
    const submittedAt = stopAt + offset;
    await waitFor(() => Date.now() > stopAt + 2);
    if (later) await hook('a', 'Stop', { fullyIdle: false, terminationReason: later }, stopAt + 2);
    if (invoked) {
      await hook('a', 'PreInvocation', { lastUserInput: text }, submittedAt);
      await call('a', 'end_turn', completionReport);
    }
    writeReceipt(submittedAt);
    const running = () => a.status('a', { subagents: [{ status: 'running' }] });
    if (ordinary) await a.status('a', { agent_state: 'unknown' });
    else await running();
    await queue.settle();
    expect(queue.pending(a.id)).toBeUndefined();
    expect(send).toHaveBeenCalledOnce();
    if (ordinary) {
      await hook('a', 'Stop', { fullyIdle: true }, stopAt + 1);
      expect((await daemon.sessions.restartStatus()).safe).toBe(false);
      expect(a.session().state).toBe('working');
    }
    await running();
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    if (!accepted)
      await expect(call('a', 'end_turn', completionReport)).rejects.toMatchObject({
        code: 'invalid',
      });
    else if (!invoked) await call('a', 'end_turn', completionReport);
    await stop('a');
    expect(a.session()).toMatchObject({
      state: 'idle',
      attention: null,
      attentionOptions: null,
      done: accepted ? { summary: 'Finished' } : null,
    });
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it('preserves a completed reply when the next prompt is only partially written', async () => {
  const a = await start();
  await a.status('a');
  const { prompt, threadId, messages } = pendingGeminiComment(a.id);
  const file = join(home, 'a.jsonl');
  writeGeminiTurns(file, [prompt, finalAnswer]);
  await stop('a');
  expect(messages()).toEqual(['Explain.', 'Final answer.']);
  daemon.store.updateThread(threadId, { resolved: true });
  writeFileSync(file, '{"ty', { flag: 'a' });
  await a.status('a');
  expect(messages()).toEqual(['Explain.', 'Final answer.']);
  writeGeminiTurns(file, [
    prompt,
    finalAnswer,
    { ...prompt, content: '<USER_REQUEST>Next</USER_REQUEST>' },
  ]);
  await a.status('a');
  expect(messages()).toEqual(['Explain.', 'Final answer.']);
});

it.each(['replacement', 'missing', 'no path'])(
  'does not recover a progress update when cancellation precedes transcript access (%s)',
  async (mode) => {
    const a = await start();
    await a.status('a', mode === 'no path' ? { transcript_path: null } : {});
    const { prompt, messages } = pendingGeminiComment(a.id);
    const file = join(home, mode === 'replacement' ? 'replacement.jsonl' : 'a.jsonl');
    const cancel = () => hook('a', 'Stop', { terminationReason: 'USER_CANCELED' }, 1101);
    if (mode === 'replacement') {
      writeFileSync(join(home, 'a.jsonl'), '');
      writeGeminiTurns(file, [prompt, progress]);
      await delayRefresh(() => a.status('a', { transcript_path: file }), cancel);
    } else {
      await a.status('fork');
      await cancel();
      writeGeminiTurns(file, [prompt, progress]);
    }
    await a.status('a', { transcript_path: file });
    expect(a.session().transcriptPath).toBe(file);
    expect(messages()).toEqual(['Explain.']);
    expect(daemon.store.requestsAwaitingAgent(a.id)).toHaveLength(1);
    writeGeminiTurns(file, [prompt, progress, prompt, finalAnswer]);
    await a.status('fork');
    await a.status('a', { transcript_path: file });
    expect(messages()).toEqual(['Explain.', 'Final answer.']);
  },
);

it('matches a queued follow-up to its own answer after a delayed Gemini Stop', async () => {
  const a = await start();
  await a.status('a');
  const { prompt, threadId, messages } = pendingGeminiComment(a.id);
  const file = join(home, 'a.jsonl');
  writeGeminiTurns(file, [prompt, progress]);
  await a.status('fork');
  await a.status('a');
  expect(messages()).toEqual(['Explain.', 'Investigating.']);
  const support = vi.spyOn(geminiInbox, 'supportsGeminiMessages').mockReturnValue(true);
  const deliver = vi
    .spyOn(daemon.sessions.gemini, 'deliver')
    .mockImplementationOnce(async ({ text }) => {
      const at = Date.now();
      writeGeminiTurns(file, [
        prompt,
        progress,
        { ...finalAnswer, at: at + 1 },
        { ...prompt, content: '<USER_REQUEST>\n' + text + '\n</USER_REQUEST>', at: at + 2 },
        { ...finalAnswer, content: 'Second answer.', at: at + 3 },
      ]);
      await waitFor(() => Date.now() > at + 3);
      return true;
    });
  try {
    await daemon.threads.reply(threadId, 'More detail.');
  } finally {
    deliver.mockRestore();
    support.mockRestore();
  }
  await a.status('a');
  await stop('a');
  expect(messages()).toEqual(['Explain.', 'Final answer.', 'More detail.', 'Second answer.']);
  expect(daemon.store.requestsAwaitingAgent(a.id)).toEqual([]);
});

it.each([true, false])(
  'keeps one explicit reply after progress and a delayed Gemini Stop (private %s)',
  async (privateReply) => {
    const a = await start();
    await a.status('a');
    const { prompt, ownerId, threadId, messages } = pendingGeminiComment(a.id, privateReply);
    const file = join(home, 'a.jsonl');
    writeGeminiTurns(file, [prompt, progress]);
    await a.status('fork');
    await a.status('a');
    expect(messages()).toEqual(['Explain.', 'Investigating.']);
    await daemon.threads.agentReply(
      a.id,
      privateReply ? -ownerId : threadId,
      'Sent directly.',
      false,
    );
    writeGeminiTurns(file, [prompt, progress, finalAnswer]);
    await stop('a');
    expect(messages()).toEqual(['Explain.', 'Sent directly.']);
    expect(daemon.store.requestsAwaitingAgent(a.id)).toEqual([]);
  },
);

it.each(['missing', 'replaced'])(
  'withdraws earlier progress after a delayed Gemini Stop while the transcript is %s',
  async (mode) => {
    const a = await start();
    await a.status('a');
    const first = pendingGeminiComment(a.id);
    const second = pendingGeminiComment(a.id);
    const file = join(home, 'a.jsonl');
    const older = [first.prompt, progress];
    const newer = [
      { ...second.prompt, at: 1300 },
      { ...finalAnswer, at: 1301 },
    ];
    writeGeminiTurns(file, mode === 'missing' ? [...older, ...newer] : older);
    await a.status('fork');
    await a.status('a');
    expect(first.messages()).toEqual(['Explain.', 'Investigating.']);
    if (mode === 'missing') rmSync(file);
    else {
      writeGeminiTurns(file, newer);
      await a.status('a');
    }
    expect(second.messages()).toEqual(['Explain.', 'Final answer.']);
    await hook('a', 'Stop', { terminationReason: 'USER_CANCELED' }, 1101);
    writeGeminiTurns(file, [...older, ...newer]);
    await a.status('a');
    expect(first.messages()).toEqual(['Explain.']);
    expect(second.messages()).toEqual(['Explain.', 'Final answer.']);
    expect(daemon.store.requestsAwaitingAgent(a.id).map((m) => m.id)).toEqual([first.ownerId]);
  },
);

it.each(['lookup failed', 'reply changed', 'posted'])(
  'checks the selected reply before posting after a delayed Gemini Stop (%s)',
  async (mode) => {
    const a = await start();
    await a.status('a');
    const { prompt, threadId, messages } = pendingGeminiComment(a.id, false, true);
    const original = daemon.store.getThread(threadId)!.host!;
    daemon.store.updateThread(threadId, { host: { ...original, entry: 'comment' } });
    const file = join(home, 'a.jsonl');
    writeGeminiTurns(file, [prompt, progress]);
    await a.status('fork');
    await a.status('a');
    const id = daemon.store.getThread(threadId)!.messages[1]!.id;
    const lookup = Promise.withResolvers<void>();
    const sent: string[] = [];
    const github = new GithubHost(async (query, variables) => {
      if (query.startsWith('mutation')) {
        sent.push(String(variables?.body));
        return { addComment: { commentEdge: { node: { id: 'posted' } } } };
      }
      await lookup.promise;
      return { repository: { issueOrPullRequest: { id: 'PR_5' } } };
    });
    const add = vi.spyOn(host, 'addComment').mockImplementation(github.addComment.bind(github));
    const posting = daemon.threads.postToHost(id);
    expect(add).toHaveBeenCalledOnce();
    if (mode === 'lookup failed') {
      lookup.reject(new Error('Cannot read item'));
      await expect(posting).rejects.toThrow('Cannot read item');
    } else if (mode === 'posted') {
      lookup.resolve();
      await posting;
    }
    writeGeminiTurns(file, [prompt, progress, finalAnswer]);
    await stop('a');
    if (mode === 'reply changed') {
      lookup.resolve();
      await expect(posting).rejects.toThrow(/no message/);
    }
    expect(sent).toEqual(mode === 'posted' ? [expect.stringContaining('Investigating.')] : []);
    expect(messages()).toEqual([
      'Explain.',
      mode === 'posted' ? 'Investigating.' : 'Final answer.',
    ]);
  },
);

it.each(['progress', 'running'])(
  'preserves a completed reply while a rewrite shows only %s',
  async (mode) => {
    const a = await start();
    await a.status('a');
    const { prompt, threadId, messages } = pendingGeminiComment(a.id);
    const file = join(home, 'a.jsonl');
    writeGeminiTurns(file, [prompt, progress, finalAnswer]);
    await stop('a');
    const selected = daemon.store.getThread(threadId)!.messages[1]!;
    expect(selected.body).toBe('Final answer.');
    writeGeminiTurns(file, [
      prompt,
      { ...progress, status: mode === 'running' ? 'RUNNING' : 'DONE' },
    ]);
    await a.status('a');
    expect(messages()).toEqual(['Explain.', 'Final answer.']);
    expect(daemon.store.getMessage(selected.id)).toEqual(selected);
  },
);

it('preserves a completed reply and checks again when only an older prompt is visible', async () => {
  const a = await start();
  await a.status('a');
  const { prompt, threadId, messages } = pendingGeminiComment(a.id);
  const file = join(home, 'a.jsonl');
  writeGeminiTurns(file, [prompt, finalAnswer]);
  await daemon.threads.agentReply(a.id, threadId, 'Sent directly.', false);
  const at = Date.now() + 1;
  daemon.store.addMessage({ threadId, author: 'you', authorName: 'You', body: 'Follow up.', at });
  await a.status('fork');
  await a.status('a');
  expect(messages()).toEqual(['Explain.', 'Sent directly.', 'Follow up.']);
  writeGeminiTurns(file, [
    prompt,
    finalAnswer,
    { ...prompt, at: at + 1 },
    { ...finalAnswer, at: at + 2 },
  ]);
  await a.status('a');
  expect(messages()).toEqual(['Explain.', 'Sent directly.', 'Follow up.', 'Final answer.']);
});

it.each(['before', 'during', 'canceled'])(
  'recovers after a host refusal %s a delayed Gemini Stop',
  async (mode) => {
    const a = await start();
    await a.status('a');
    const { prompt, threadId, messages } = pendingGeminiComment(a.id, false, true);
    const file = join(home, 'a.jsonl');
    writeGeminiTurns(file, [prompt, progress]);
    await a.status('fork');
    await a.status('a');
    const id = daemon.store.getThread(threadId)!.messages[1]!.id;
    const post = Promise.withResolvers<string>();
    vi.spyOn(host, 'reply').mockReturnValueOnce(post.promise);
    const refused = expect(daemon.threads.postToHost(id)).rejects.toThrow('slow down');
    const reject = () => post.reject(new RateLimitError('slow down', Date.now() + 1000));
    if (mode === 'before') {
      reject();
      await refused;
    }
    writeGeminiTurns(file, [prompt, progress, finalAnswer]);
    await stop('a', mode === 'canceled' ? { terminationReason: 'USER_CANCELED' } : {});
    if (mode !== 'before') {
      expect(messages()).toEqual(['Explain.', 'Investigating.']);
      reject();
      await refused;
    }
    expect(messages()).toEqual(mode === 'canceled' ? ['Explain.'] : ['Explain.', 'Final answer.']);
  },
);

it('retries an incomplete planner response even after a later prompt', async () => {
  const a = await start();
  await a.status('a');
  const { prompt, messages } = pendingGeminiComment(a.id);
  const file = join(home, 'a.jsonl');
  const next = { ...prompt, content: '<USER_REQUEST>Next</USER_REQUEST>' };
  writeGeminiTurns(file, [prompt, { ...finalAnswer, status: 'RUNNING' }, next]);
  await a.status('fork');
  await a.status('a');
  expect(messages()).toEqual(['Explain.']);
  writeGeminiTurns(file, [prompt, finalAnswer, next]);
  await a.status('a');
  expect(messages()).toEqual(['Explain.', 'Final answer.']);
});

it.each(['reply', 'comment', 'partial'])(
  'checks GitHub mutation errors before revising a delayed Gemini Stop (%s)',
  async (mode) => {
    const { GraphqlError } = await import('../hosts/github/pull-requests.ts');
    const a = await start();
    await a.status('a');
    const { prompt, threadId, messages } = pendingGeminiComment(a.id, false, true);
    if (mode === 'comment') {
      const original = daemon.store.getThread(threadId)!.host!;
      daemon.store.updateThread(threadId, { host: { ...original, entry: 'comment' } });
    }
    const file = join(home, 'a.jsonl');
    writeGeminiTurns(file, [prompt, progress]);
    await a.status('fork');
    await a.status('a');
    const id = daemon.store.getThread(threadId)!.messages[1]!.id;
    const github = new GithubHost(async (query) => {
      if (!query.startsWith('mutation'))
        return { repository: { issueOrPullRequest: { id: 'PR_5' } } };
      const data =
        mode === 'partial'
          ? { addPullRequestReviewThreadReply: { comment: null } }
          : mode === 'comment'
            ? { addComment: null }
            : null;
      throw new GraphqlError('Denied', data, ['FORBIDDEN']);
    });
    vi.spyOn(host, 'reply').mockImplementation(github.reply.bind(github));
    vi.spyOn(host, 'addComment').mockImplementation(github.addComment.bind(github));
    await expect(daemon.threads.postToHost(id)).rejects.toThrow('Denied');
    writeGeminiTurns(file, [prompt, progress, finalAnswer]);
    await stop('a');
    expect(messages()).toEqual([
      'Explain.',
      mode === 'partial' ? 'Investigating.' : 'Final answer.',
    ]);
  },
);

it.each(['resolved', 'follow-up', 'restart'])(
  'preserves a completed reply when a later cancellation precedes its prompt (%s)',
  async (mode) => {
    const a = await start();
    await a.status('a');
    const { prompt, threadId, messages } = pendingGeminiComment(a.id);
    const file = join(home, 'a.jsonl');
    writeGeminiTurns(file, [prompt, finalAnswer]);
    await a.status('fork');
    await a.status('a');
    expect(messages()).toEqual(['Explain.', 'Final answer.']);
    if (mode !== 'follow-up') daemon.store.updateThread(threadId, { resolved: true });
    else
      daemon.store.addMessage({
        threadId,
        author: 'you',
        authorName: 'You',
        body: 'More.',
        at: 1150,
      });
    await hook('a', 'Stop', { terminationReason: 'USER_CANCELED' }, 1300);
    await a.status('a');
    if (mode === 'restart') {
      rpc.close();
      await daemon.stop();
    }
    writeGeminiTurns(file, [
      prompt,
      finalAnswer,
      { ...prompt, content: '<USER_REQUEST>Next</USER_REQUEST>', at: 1200 },
    ]);
    if (mode === 'restart') {
      await boot();
      await waitFor(() => !a.session().needsReopen);
      const again = await waitForLaunch(a.id);
      await again.status('a');
    } else await a.status('a');
    expect(messages()).toEqual([
      'Explain.',
      'Final answer.',
      ...(mode === 'follow-up' ? ['More.'] : []),
    ]);
    expect(daemon.store.getThread(threadId)!.resolved).toBe(mode !== 'follow-up');
    expect(daemon.store.requestsAwaitingAgent(a.id)).toHaveLength(mode === 'follow-up' ? 1 : 0);
  },
);

it.each([
  [false, false],
  [true, false],
  [false, true],
  [true, true],
])(
  'preserves a completed reply when a later prompt adds a direct reply (private %s, prompt delayed %s)',
  async (privateReply, delayed) => {
    const a = await start();
    await a.status('a');
    const { prompt, threadId, ownerId, messages } = pendingGeminiComment(a.id, privateReply);
    const file = join(home, 'a.jsonl');
    writeGeminiTurns(file, [prompt, finalAnswer]);
    await a.status('fork');
    await a.status('a');
    expect(messages()).toEqual(['Explain.', 'Final answer.']);
    const save = () =>
      writeGeminiTurns(file, [
        prompt,
        finalAnswer,
        { ...prompt, content: '<USER_REQUEST>Add detail</USER_REQUEST>' },
      ]);
    if (delayed) {
      await stop('a');
      await hook('a', 'PreInvocation', { lastUserInput: 'Add detail', invocationNum: 0 });
    } else save();
    await a.status('a', { agent_state: 'working' });
    await daemon.threads.agentReply(
      a.id,
      privateReply ? -ownerId : threadId,
      'More detail.',
      false,
    );
    if (delayed) save();
    await stop('a');
    expect(messages()).toEqual(['Explain.', 'Final answer.', 'More detail.']);
  },
);

it.each([false, true])(
  'preserves a completed reply when the first reconnect sees a cancellation before its prompt (later prompt %s)',
  async (later) => {
    const a = await start();
    await a.status('a');
    const { prompt, messages } = pendingGeminiComment(a.id);
    const file = join(home, 'a.jsonl');
    await a.status('fork');
    const tail = later
      ? [{ ...prompt, content: '<USER_REQUEST>Later</USER_REQUEST>', at: 1400 }]
      : [];
    writeGeminiTurns(file, [prompt, finalAnswer, ...tail]);
    await hook('a', 'Stop', { terminationReason: 'USER_CANCELED' }, 1300);
    await a.status('a');
    expect(messages()).toEqual(['Explain.']);
    writeGeminiTurns(file, [
      prompt,
      finalAnswer,
      { ...prompt, content: '<USER_REQUEST>Next</USER_REQUEST>', at: 1200 },
      ...tail,
    ]);
    await a.status('a');
    expect(messages()).toEqual(['Explain.', 'Final answer.']);
  },
);

it.each(['direct', 'transcript', 'delayed prompt'])(
  'retries an incomplete planner response only once after progress is withdrawn (%s)',
  async (source) => {
    const a = await start();
    await a.status('a');
    const { prompt, threadId, messages } = pendingGeminiComment(a.id);
    const file = join(home, 'a.jsonl');
    writeGeminiTurns(file, [prompt, progress]);
    await a.status('fork');
    await a.status('a');
    expect(messages()).toEqual(['Explain.', 'Investigating.']);
    writeGeminiTurns(file, [prompt, progress, { ...finalAnswer, status: 'RUNNING' }]);
    await a.status('a');
    expect(messages()).toEqual(['Explain.']);
    if (source !== 'transcript')
      await daemon.threads.agentReply(a.id, threadId, 'Sent directly.', false);
    writeGeminiTurns(file, [prompt, progress, finalAnswer]);
    await a.status('a');
    const expected = ['Explain.', source === 'transcript' ? 'Final answer.' : 'Sent directly.'];
    expect(messages()).toEqual(expected);
    const at = source === 'delayed prompt' ? 1200 : Date.now() + 1;
    writeGeminiTurns(file, [
      prompt,
      progress,
      finalAnswer,
      { ...prompt, content: '<USER_REQUEST>Next</USER_REQUEST>', at },
    ]);
    await a.status('a');
    await stop('a');
    expect(messages()).toEqual(
      source === 'delayed prompt' ? ['Explain.', 'Final answer.', 'Sent directly.'] : expected,
    );
  },
);

it('keeps a private request answered when a delayed Gemini Stop cancels only earlier progress', async () => {
  const a = await start();
  await a.status('a');
  const { prompt, ownerId, messages } = pendingGeminiComment(a.id, true);
  const file = join(home, 'a.jsonl');
  writeGeminiTurns(file, [prompt, progress]);
  await a.status('fork');
  await a.status('a');
  expect(messages()).toEqual(['Explain.', 'Investigating.']);
  writeGeminiTurns(file, [
    prompt,
    progress,
    { ...prompt, content: '<USER_REQUEST>Add detail</USER_REQUEST>', at: 1200 },
  ]);
  await a.status('a', { agent_state: 'working' });
  await daemon.threads.agentReply(a.id, -ownerId, 'Sent directly.', false);
  await hook('a', 'Stop', { terminationReason: 'USER_CANCELED' }, 1150);
  expect(messages()).toEqual(['Explain.', 'Sent directly.']);
  expect(daemon.store.requestsAwaitingAgent(a.id)).toEqual([]);
});

it.each([false, true])(
  'keeps one direct answer when a delayed Gemini Stop precedes the tool call (private %s)',
  async (privateReply) => {
    const a = await start();
    await a.status('a');
    const { prompt, threadId, ownerId, messages } = pendingGeminiComment(a.id, privateReply);
    const file = join(home, 'a.jsonl');
    writeGeminiTurns(file, [prompt, progress]);
    await a.status('fork');
    await a.status('a');
    await stop('a');
    expect(messages()).toEqual(['Explain.', 'Investigating.']);
    await daemon.threads.agentReply(
      a.id,
      privateReply ? -ownerId : threadId,
      'Sent directly.',
      false,
    );
    writeGeminiTurns(file, [prompt, progress, finalAnswer]);
    await a.status('a');
    expect(messages()).toEqual(['Explain.', 'Sent directly.']);
    expect(daemon.store.requestsAwaitingAgent(a.id)).toEqual([]);
  },
);

it.each(['same', 'later', 'later after Stop'])(
  'retries an incomplete planner response on a resolved thread (%s)',
  async (mode) => {
    const a = await start();
    await a.status('a');
    const { prompt, threadId, messages } = pendingGeminiComment(a.id);
    const file = join(home, 'a.jsonl');
    const next =
      mode === 'same' ? [] : [{ ...prompt, content: '<USER_REQUEST>Next</USER_REQUEST>' }];
    writeGeminiTurns(file, [prompt, progress]);
    await a.status('fork');
    await a.status('a');
    if (mode === 'later after Stop') await stop('a');
    expect(messages()).toEqual(['Explain.', 'Investigating.']);
    daemon.store.updateThread(threadId, { resolved: true });
    writeGeminiTurns(file, [prompt, progress, { ...finalAnswer, status: 'RUNNING' }, ...next]);
    await a.status('a');
    expect(messages()).toEqual(['Explain.']);
    writeGeminiTurns(file, [prompt, progress, finalAnswer, ...next]);
    await a.status('a');
    await stop('a');
    expect(messages()).toEqual(['Explain.', 'Final answer.']);
    expect(daemon.store.getThread(threadId)!.resolved).toBe(true);
  },
);

it.each(['before', 'after'])(
  'keeps a private reply answered when a delayed Gemini Stop comes %s a refusal',
  async (order) => {
    const a = await start();
    await a.status('a');
    const { prompt, ownerId, threadId, messages } = pendingGeminiComment(a.id, true, true);
    const file = join(home, 'a.jsonl');
    writeGeminiTurns(file, [prompt, progress]);
    await a.status('fork');
    await a.status('a');
    const id = daemon.store.getThread(threadId)!.messages[1]!.id;
    const post = Promise.withResolvers<string>();
    vi.spyOn(host, 'reply').mockReturnValueOnce(post.promise);
    const refused = expect(daemon.threads.postToHost(id)).rejects.toThrow('slow down');
    writeGeminiTurns(file, [
      prompt,
      progress,
      { ...prompt, content: '<USER_REQUEST>Next</USER_REQUEST>', at: 1200 },
    ]);
    await daemon.threads.agentReply(a.id, -ownerId, 'Sent directly.', false);
    const cancel = () => hook('a', 'Stop', { terminationReason: 'USER_CANCELED' }, 1150);
    if (order === 'before') await cancel();
    post.reject(new RateLimitError('slow down', Date.now() + 1000));
    await refused;
    if (order === 'after') await cancel();
    expect(messages()).toEqual(['Explain.', 'Sent directly.']);
    expect(daemon.store.requestsAwaitingAgent(a.id)).toEqual([]);
  },
);

it.each([
  [false, false],
  [true, false],
  [false, true],
  [true, true],
])(
  'keeps one direct answer when the transcript disappears before a delayed Gemini Stop (private %s, withdrawn %s)',
  async (privateReply, withdrawn) => {
    const a = await start();
    await a.status('a');
    const { prompt, threadId, ownerId, messages } = pendingGeminiComment(a.id, privateReply);
    const file = join(home, 'a.jsonl');
    writeGeminiTurns(file, [prompt, progress]);
    await a.status('fork');
    await a.status('a');
    expect(messages()).toEqual(['Explain.', 'Investigating.']);
    if (withdrawn) {
      writeGeminiTurns(file, [prompt, progress, { ...finalAnswer, status: 'RUNNING' }]);
      await a.status('a');
      expect(messages()).toEqual(['Explain.']);
    }
    rmSync(file);
    await daemon.threads.agentReply(
      a.id,
      privateReply ? -ownerId : threadId,
      'Sent directly.',
      false,
    );
    writeGeminiTurns(file, [prompt, progress, finalAnswer]);
    await a.status('a');
    await stop('a');
    expect(messages()).toEqual(['Explain.', 'Sent directly.']);
    expect(daemon.store.requestsAwaitingAgent(a.id)).toEqual([]);
  },
);

it.each(['direct', 'transcript'])(
  'retries an incomplete planner response during a refused post (%s)',
  async (source) => {
    const a = await start();
    await a.status('a');
    const { prompt, threadId, messages } = pendingGeminiComment(a.id, false, true);
    const file = join(home, 'a.jsonl');
    writeGeminiTurns(file, [prompt, progress]);
    await a.status('fork');
    await a.status('a');
    const id = daemon.store.getThread(threadId)!.messages[1]!.id;
    const post = Promise.withResolvers<string>();
    vi.spyOn(host, 'reply').mockReturnValueOnce(post.promise);
    const refused = expect(daemon.threads.postToHost(id)).rejects.toThrow('slow down');
    writeGeminiTurns(file, [prompt, progress, { ...finalAnswer, status: 'RUNNING' }]);
    await a.status('a');
    if (source === 'direct')
      await daemon.threads.agentReply(a.id, threadId, 'Sent directly.', false);
    writeGeminiTurns(file, [prompt, progress, finalAnswer]);
    await a.status('a');
    post.reject(new RateLimitError('slow down', Date.now() + 1000));
    await refused;
    await a.status('a');
    expect(messages()).toEqual([
      'Explain.',
      source === 'direct' ? 'Sent directly.' : 'Final answer.',
    ]);
    expect(daemon.store.requestsAwaitingAgent(a.id)).toEqual([]);
  },
);

it.each([false, true])(
  'preserves a completed reply when only working status signals the next prompt (private %s)',
  async (privateReply) => {
    const a = await start();
    await a.status('a');
    const { prompt, threadId, ownerId, messages } = pendingGeminiComment(a.id, privateReply);
    const file = join(home, 'a.jsonl');
    writeGeminiTurns(file, [prompt, finalAnswer]);
    await stop('a');
    expect(messages()).toEqual(['Explain.', 'Final answer.']);
    await a.status('a');
    await a.status('a', { agent_state: 'working' });
    await daemon.threads.agentReply(
      a.id,
      privateReply ? -ownerId : threadId,
      'More detail.',
      false,
    );
    writeGeminiTurns(file, [
      prompt,
      finalAnswer,
      { ...prompt, content: '<USER_REQUEST>Add detail</USER_REQUEST>' },
    ]);
    await stop('a');
    expect(messages()).toEqual(['Explain.', 'Final answer.', 'More detail.']);
  },
);

it.each([false, true])(
  'keeps one direct answer when a reminder follows a delayed Gemini Stop (working %s)',
  async (working) => {
    const a = await start();
    await a.status('a');
    const { prompt, threadId, text, messages } = pendingGeminiComment(a.id);
    const file = join(home, 'a.jsonl');
    writeGeminiTurns(file, [prompt, progress]);
    await hook('a', 'PreInvocation', { lastUserInput: text, invocationNum: 0 });
    const reminder = await stop('a');
    await a.status('fork');
    await a.status('a');
    expect(messages()).toEqual(['Explain.', 'Investigating.']);
    if (working) await a.status('a', { agent_state: 'working' });
    await hook('a', 'PreInvocation', {
      lastUserInput: JSON.parse(reminder!.stdout).reason,
      invocationNum: 1,
    });
    await daemon.threads.agentReply(a.id, threadId, 'Sent directly.', false);
    await stop('a');
    expect(messages()).toEqual(['Explain.', 'Sent directly.']);
  },
);

it('keeps one direct answer when only an older prompt is visible before a delayed Gemini Stop', async () => {
  const a = await start();
  await a.status('a');
  const { prompt, threadId, messages } = pendingGeminiComment(a.id);
  const file = join(home, 'a.jsonl');
  const earlier = { ...prompt, content: '<USER_REQUEST>Earlier</USER_REQUEST>', at: 900 };
  writeGeminiTurns(file, [earlier, prompt, progress]);
  await a.status('fork');
  await a.status('a');
  expect(messages()).toEqual(['Explain.', 'Investigating.']);
  writeGeminiTurns(file, [earlier]);
  await daemon.threads.agentReply(a.id, threadId, 'Sent directly.', false);
  writeGeminiTurns(file, [earlier, prompt, progress, finalAnswer]);
  await a.status('a');
  await stop('a');
  expect(messages()).toEqual(['Explain.', 'Sent directly.']);
});

it.each(['working', 'idle', 'reopen'])(
  'preserves a completed reply when working status follows reconnect without a Stop (%s)',
  async (mode) => {
    const a = await start();
    await a.status('a');
    const { prompt, threadId, messages } = pendingGeminiComment(a.id);
    const file = join(home, 'a.jsonl');
    writeGeminiTurns(file, [prompt, finalAnswer]);
    await a.status('fork');
    await a.status('a');
    expect(messages()).toEqual(['Explain.', 'Final answer.']);
    if (mode === 'reopen') {
      await detachGemini(a);
      await daemon.sessions.reopen(a.id);
      const resumed = await waitForLaunch(a.id);
      await resumed.status('a', { agent_state: 'working' });
    } else {
      await a.status('a', { agent_state: 'working' });
      if (mode === 'idle') await a.status('a');
    }
    await daemon.threads.agentReply(a.id, threadId, 'More detail.', false);
    writeGeminiTurns(file, [
      prompt,
      finalAnswer,
      { ...prompt, content: '<USER_REQUEST>Add detail</USER_REQUEST>' },
    ]);
    await stop('a');
    expect(messages()).toEqual(['Explain.', 'Final answer.', 'More detail.']);
  },
);

it('withdraws progress when a newer running step reaches the transcript after Stop', async () => {
  const a = await start();
  await a.status('a');
  const { prompt, messages } = pendingGeminiComment(a.id);
  const file = join(home, 'a.jsonl');
  writeGeminiTurns(file, [prompt, progress]);
  await a.status('fork');
  await a.status('a');
  await stop('a');
  expect(messages()).toEqual(['Explain.', 'Investigating.']);
  writeGeminiTurns(file, [prompt, progress, { ...finalAnswer, status: 'RUNNING' }]);
  await a.status('a');
  expect(messages()).toEqual(['Explain.']);
  expect(daemon.store.requestsAwaitingAgent(a.id)).toHaveLength(1);
  writeGeminiTurns(file, [prompt, progress, finalAnswer]);
  await a.status('a');
  expect(messages()).toEqual(['Explain.', 'Final answer.']);
  expect(daemon.store.requestsAwaitingAgent(a.id)).toEqual([]);
});

it('preserves a completed reply across an older running step without a Stop', async () => {
  const a = await start();
  await a.status('a');
  const { prompt, threadId, messages } = pendingGeminiComment(a.id);
  const file = join(home, 'a.jsonl');
  writeGeminiTurns(file, [prompt, progress, finalAnswer]);
  await a.status('fork');
  await a.status('a');
  const selected = daemon.store.getThread(threadId)!.messages[1]!;
  expect(selected.body).toBe('Final answer.');
  for (const status of ['RUNNING', 'DONE']) {
    writeGeminiTurns(file, [prompt, { ...progress, status }]);
    await a.status('a');
    expect(messages()).toEqual(['Explain.', 'Final answer.']);
    expect(daemon.store.getMessage(selected.id)).toEqual(selected);
  }
});

it('limits a reminder to one status-only continuation when hooks are missed', async () => {
  const a = await start();
  await a.status('a');
  await invoke('a');
  expect((await stop('a'))?.stdout).toContain('end_turn');
  await a.status('a');
  await a.status('a', { agent_state: 'working' });
  await call('a', 'end_turn', { waiting_for: 'answer', question: 'Old question?' });
  await a.status('a');
  await a.status('a', { agent_state: 'working' });
  await stop('a', { continuationActive: true });
  expect(a.session()).toMatchObject({ state: 'idle', attention: null });
});

it('ignores a detached client when a reconnect is waiting for the answer', async () => {
  const a = await start();
  await a.status('a');
  const { prompt, messages } = pendingGeminiComment(a.id);
  const file = join(home, 'a.jsonl');
  await detachGemini(a);
  writeGeminiTurns(file, [prompt]);
  await daemon.sessions.reopen(a.id);
  const resumed = await waitForLaunch(a.id);
  await resumed.status('a');
  writeGeminiTurns(file, [prompt, progress]);
  await a.status('a', { agent_state: 'working' });
  expect(messages()).toEqual(['Explain.']);
  writeGeminiTurns(file, [prompt, progress, finalAnswer]);
  await resumed.status('a');
  expect(messages()).toEqual(['Explain.', 'Final answer.']);
});

it.each(['public', 'private', 'before idle'])(
  'keeps one direct answer when an unfinished response resumes work (%s)',
  async (mode) => {
    const privateReply = mode === 'private';
    const a = await start();
    await a.status('a');
    const { prompt, threadId, ownerId, messages } = pendingGeminiComment(a.id, privateReply);
    const file = join(home, 'a.jsonl');
    writeGeminiTurns(file, [prompt, progress]);
    await a.status('fork');
    await a.status('a');
    expect(messages()).toEqual(['Explain.', 'Investigating.']);
    writeGeminiTurns(file, [prompt, progress, { ...finalAnswer, status: 'RUNNING' }]);
    if (mode !== 'before idle') {
      await a.status('a');
      expect(messages()).toEqual(['Explain.']);
    }
    await a.status('a', { agent_state: 'working' });
    await daemon.threads.agentReply(
      a.id,
      privateReply ? -ownerId : threadId,
      'Sent directly.',
      false,
    );
    writeGeminiTurns(file, [prompt, progress, finalAnswer]);
    await a.status('a');
    await stop('a');
    expect(messages()).toEqual(['Explain.', 'Sent directly.']);
    expect(daemon.store.requestsAwaitingAgent(a.id)).toEqual([]);
  },
);

it.each(['working', 'approval', 'tasks', 'reconnect'])(
  'withdraws progress during a busy status and waits for idle to save the answer (%s)',
  async (mode) => {
    const a = await start();
    await a.status('a');
    const { prompt, messages } = pendingGeminiComment(a.id);
    const file = join(home, 'a.jsonl');
    writeGeminiTurns(file, [prompt, progress]);
    await a.status('fork');
    await a.status('a');
    expect(messages()).toEqual(['Explain.', 'Investigating.']);
    if (mode === 'reconnect') await a.status('fork');
    const status = {
      agent_state: mode === 'tasks' ? 'idle' : 'working',
      task_count: mode === 'tasks' ? 1 : 0,
      tool_confirmation_pending: mode === 'approval',
    };
    writeGeminiTurns(file, [prompt, progress, { ...finalAnswer, status: 'RUNNING' }]);
    await a.status('a', status);
    expect(messages()).toEqual(['Explain.']);
    expect(daemon.store.requestsAwaitingAgent(a.id)).toHaveLength(1);
    writeGeminiTurns(file, [prompt, progress, finalAnswer]);
    await a.status('a', status);
    expect(messages()).toEqual(['Explain.']);
    await a.status('a');
    expect(messages()).toEqual(['Explain.', 'Final answer.']);
    expect(daemon.store.requestsAwaitingAgent(a.id)).toEqual([]);
  },
);

it.skipIf(process.platform === 'win32').each(['live', 'restart', 'late receipt'])(
  'uses the Gemini receipt time when a direct reply reaches a new thread (%s)',
  async (mode) => {
    const a = await start();
    await a.status('a');
    const send = vi.spyOn(daemon.sessions.gemini, 'deliver').mockResolvedValueOnce(false);
    const pending = daemon.threads.create({
      sessionId: a.id,
      root: cwd(),
      path: 'example.ts',
      fromLine: 1,
      toLine: 1,
      body: 'Explain.',
    });
    await waitFor(() => send.mock.calls.length === 1);
    const [{ text, transcriptPath }] = send.mock.calls[0]!;
    const threadId = daemon.store.threadsOf(a.id)[0]!.id;
    let client = a;
    if (mode === 'restart') {
      const rejected = expect(pending).rejects.toThrow(/Could not confirm delivery/);
      rpc.close();
      await daemon.stop();
      await rejected;
      await boot();
      await waitFor(() => !a.session().needsReopen);
      client = await waitForLaunch(a.id);
      await client.status('a');
    }
    await daemon.sessions.geminiMessages.settle();
    const at = Date.now() + 1;
    const prompt = {
      type: 'USER_INPUT',
      source: 'USER_EXPLICIT',
      content: '<USER_REQUEST>\n' + text + '\n</USER_REQUEST>',
    };
    if (mode !== 'late receipt') writeGeminiTurns(transcriptPath, [prompt], at);
    await waitFor(() => Date.now() > at);
    await daemon.threads.agentReply(a.id, threadId, 'Sent directly.', false);
    if (mode === 'late receipt') writeGeminiTurns(transcriptPath, [prompt, finalAnswer], at);
    await client.status('a');
    await daemon.sessions.geminiMessages.settle();
    if (mode !== 'restart') await pending;
    expect(daemon.store.requestsAwaitingAgent(a.id)).toEqual([]);
    const { messages } = daemon.store.getThread(threadId)!;
    expect(messages.map((m) => m.body)).toEqual(['Explain.', 'Sent directly.']);
    expect(messages[0]?.at).toBe(at);
  },
);

it.skipIf(process.platform === 'win32')(
  'matches the queued comment before assigning its progress to an earlier unanswered request',
  async () => {
    const a = await start();
    await a.status('a');
    const { prompt, threadId, messages } = pendingGeminiComment(a.id);
    const send = vi.spyOn(daemon.sessions.gemini, 'deliver').mockResolvedValueOnce(false);
    const pending = daemon.threads.reply(threadId, 'More detail.');
    await waitFor(() => send.mock.calls.length === 1);
    await daemon.sessions.geminiMessages.settle();
    const [{ text, transcriptPath }] = send.mock.calls[0]!;
    await a.status('fork');
    const at = Date.now();
    writeGeminiTurns(
      transcriptPath,
      [
        { ...prompt, at: 1100 },
        { ...prompt, content: '<USER_REQUEST>\n' + text + '\n</USER_REQUEST>' },
        progress,
      ],
      at,
    );
    await waitFor(() => Date.now() > at + 2);
    await a.status('a');
    await daemon.sessions.geminiMessages.settle();
    await pending;
    expect(messages()).toEqual(['Explain.', 'More detail.', 'Investigating.']);
    await daemon.threads.agentReply(a.id, threadId, 'Sent directly.', false);
    expect(messages()).toEqual(['Explain.', 'More detail.', 'Sent directly.']);
  },
);

it.each([false, true])(
  'consumes a reminder on a tool call even if no working status arrived (new turn %s)',
  async (next) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    expect((await stop('a'))?.stdout).toContain('end_turn');
    await a.status('a');
    await call('a', 'end_turn', { waiting_for: 'answer', question: 'Continue?' });
    if (next) await a.status('a');
    await a.status('a', { agent_state: 'working' });
    await stop('a', { continuationActive: true });
    expect(a.session()).toMatchObject(
      next ? { state: 'idle', attention: null } : { state: 'needs_you', attention: 'Continue?' },
    );
  },
);

it.skipIf(process.platform === 'win32')(
  'uses the first Gemini receipt even when the file disappears during sender shutdown',
  async () => {
    const a = await start();
    await a.status('a');
    const at = Date.now() - 500;
    const program = join(home, 'agy');
    writeFileSync(
      program,
      readFileSync(program, 'utf8').replace(
        'status:"DONE"',
        'status:"DONE",created_at:"' + new Date(at).toISOString() + '"',
      ),
    );
    const gemini = daemon.sessions.gemini;
    const deliver = gemini.deliver.bind(gemini);
    vi.spyOn(gemini, 'deliver').mockImplementationOnce(async (input) => {
      const result = await deliver(input);
      writeFileSync(input.transcriptPath, '');
      return result;
    });
    const thread = await daemon.threads.create({
      sessionId: a.id,
      root: cwd(),
      path: 'example.ts',
      fromLine: 1,
      toLine: 1,
      body: 'Explain.',
    });
    expect(thread.messages[0]?.at).toBe(at);
  },
);

it.each([
  { privateReply: false, running: false },
  { privateReply: false, running: true },
  { privateReply: true, running: false },
  { privateReply: true, running: true },
])(
  'keeps one direct answer when the next planner step arrives after the reply (private $privateReply, running $running)',
  async ({ privateReply, running }) => {
    const a = await start();
    await a.status('a');
    const { prompt, threadId, ownerId, messages } = pendingGeminiComment(a.id, privateReply);
    const file = join(home, 'a.jsonl');
    writeGeminiTurns(file, [prompt, progress]);
    await a.status('fork');
    await a.status('a');
    expect(messages()).toEqual(['Explain.', 'Investigating.']);
    await a.status('a', { agent_state: 'working' });
    await daemon.threads.agentReply(
      a.id,
      privateReply ? -ownerId : threadId,
      'Sent directly.',
      false,
    );
    if (running) {
      writeGeminiTurns(file, [prompt, progress, { ...finalAnswer, status: 'RUNNING' }]);
      await a.status('a', { agent_state: 'working' });
      expect(messages()).toEqual(['Explain.', 'Sent directly.']);
    }
    writeGeminiTurns(file, [prompt, progress, finalAnswer]);
    await stop('a');
    expect(messages()).toEqual(['Explain.', 'Sent directly.']);
    expect(daemon.store.requestsAwaitingAgent(a.id)).toEqual([]);
  },
);

it.each([
  { privateReply: false, stopped: true },
  { privateReply: true, stopped: true },
  { privateReply: false, stopped: false },
  { privateReply: true, stopped: false },
])(
  'keeps an earlier answer if a follow-up reply beats the next hook and status (private $privateReply, stopped $stopped)',
  async ({ privateReply, stopped }) => {
    const a = await start();
    await a.status('a');
    const { prompt, threadId, ownerId, messages } = pendingGeminiComment(a.id, privateReply);
    const file = join(home, 'a.jsonl');
    writeGeminiTurns(file, [prompt, finalAnswer]);
    if (stopped) await stop('a');
    else {
      await a.status('fork');
      await a.status('a');
    }
    expect(messages()).toEqual(['Explain.', 'Final answer.']);
    await call('a', 'reply_to_comment', {
      comment_id: privateReply ? -ownerId : threadId,
      text: 'More detail.',
      resolved: false,
    });
    const later = { ...prompt, content: '<USER_REQUEST>Next</USER_REQUEST>', at: Date.now() + 1 };
    writeGeminiTurns(file, [prompt, finalAnswer, later]);
    await a.status('a');
    expect(messages()).toEqual(['Explain.', 'More detail.']);
    writeGeminiTurns(file, [
      prompt,
      finalAnswer,
      { ...prompt, content: '<USER_REQUEST>Add detail</USER_REQUEST>' },
      later,
    ]);
    await a.status('a');
    expect(messages()).toEqual(['Explain.', 'Final answer.', 'More detail.']);
  },
);

it('keeps a private request answered when a newer step invalidates stopped progress', async () => {
  const a = await start();
  await a.status('a');
  const { prompt, ownerId, messages } = pendingGeminiComment(a.id, true);
  const file = join(home, 'a.jsonl');
  writeGeminiTurns(file, [prompt, progress]);
  await stop('a');
  expect(messages()).toEqual(['Explain.', 'Investigating.']);
  writeGeminiTurns(file, [
    prompt,
    progress,
    { ...finalAnswer, status: 'RUNNING' },
    { ...prompt, content: '<USER_REQUEST>Add detail</USER_REQUEST>' },
  ]);
  await call('a', 'reply_to_comment', {
    comment_id: -ownerId,
    text: 'More detail.',
    resolved: false,
  });
  await a.status('a');
  expect(messages()).toEqual(['Explain.', 'More detail.']);
  expect(daemon.store.requestsAwaitingAgent(a.id)).toEqual([]);
});

it.each([false, true])(
  'matches a comment after missing the previous owner Stop and idle sample (comment hook %s)',
  async (commentHook) => {
    const a = await start();
    await a.status('a');
    await hook('a', 'PreInvocation', { lastUserInput: 'Earlier request', invocationNum: 0 }, 900);
    const { text, prompt, threadId, messages } = pendingGeminiComment(a.id);
    if (commentHook)
      await hook('a', 'PreInvocation', { lastUserInput: text, invocationNum: 0 }, 1100);
    const file = join(home, 'a.jsonl');
    writeGeminiTurns(file, [prompt, progress]);
    await a.status('fork');
    await a.status('a');
    expect(messages()).toEqual(['Explain.', 'Investigating.']);
    await call('a', 'reply_to_comment', {
      comment_id: threadId,
      text: 'Sent directly.',
      resolved: false,
    });
    writeGeminiTurns(file, [prompt, progress, finalAnswer]);
    await stop('a');
    expect(messages()).toEqual(['Explain.', 'Sent directly.']);
  },
);

it.each([false, true])(
  'restores an earlier answer when the prompt for a cancellation and direct reply arrives late (private %s)',
  async (privateReply) => {
    const a = await start();
    await a.status('a');
    const { prompt, threadId, ownerId, messages } = pendingGeminiComment(a.id, privateReply);
    const file = join(home, 'a.jsonl');
    writeGeminiTurns(file, [prompt, finalAnswer]);
    await a.status('fork');
    await a.status('a');
    expect(messages()).toEqual(['Explain.', 'Final answer.']);
    await hook('a', 'Stop', { terminationReason: 'USER_CANCELED' }, 1300);
    expect(messages()).toEqual(['Explain.']);
    await call('a', 'reply_to_comment', {
      comment_id: privateReply ? -ownerId : threadId,
      text: 'More detail.',
      resolved: false,
    });
    writeGeminiTurns(file, [
      prompt,
      finalAnswer,
      { ...prompt, content: '<USER_REQUEST>Add detail</USER_REQUEST>', at: 1200 },
    ]);
    await a.status('a');
    expect(messages()).toEqual(['Explain.', 'Final answer.', 'More detail.']);
    expect(daemon.store.requestsAwaitingAgent(a.id)).toEqual([]);
  },
);

it.each(['same prompt', 'follow-up'])(
  'matches a direct reply during a refused post when the next prompt arrives late (%s)',
  async (source) => {
    const a = await start();
    await a.status('a');
    const { prompt, threadId, messages } = pendingGeminiComment(a.id, false, true);
    const file = join(home, 'a.jsonl');
    writeGeminiTurns(file, [prompt, finalAnswer]);
    await a.status('fork');
    await a.status('a');
    expect(messages()).toEqual(['Explain.', 'Final answer.']);
    const id = daemon.store.getThread(threadId)!.messages[1]!.id;
    const post = Promise.withResolvers<string>();
    vi.spyOn(host, 'reply').mockReturnValueOnce(post.promise);
    const refused = expect(daemon.threads.postToHost(id)).rejects.toThrow('slow down');
    await call('a', 'reply_to_comment', {
      comment_id: threadId,
      text: 'Sent directly.',
      resolved: false,
    });
    writeGeminiTurns(file, [
      prompt,
      finalAnswer,
      {
        ...prompt,
        content: '<USER_REQUEST>Next</USER_REQUEST>',
        at: source === 'follow-up' ? 1200 : Date.now() + 1,
      },
    ]);
    await a.status('a');
    post.reject(new RateLimitError('slow down', Date.now() + 1000));
    await refused;
    await a.status('a');
    expect(messages()).toEqual(
      source === 'follow-up'
        ? ['Explain.', 'Final answer.', 'Sent directly.']
        : ['Explain.', 'Sent directly.'],
    );
    expect(daemon.store.requestsAwaitingAgent(a.id)).toEqual([]);
  },
);

it.each(['missing', 'progress', 'running', 'stopped'])(
  'rechecks a missing response between prompts when a replacement transcript fills in (%s)',
  async (mode) => {
    const a = await start();
    await a.status('a');
    const { prompt, messages } = pendingGeminiComment(a.id);
    writeGeminiTurns(join(home, 'a.jsonl'), [prompt, progress]);
    await a.status('fork');
    await a.status('a');
    expect(messages()).toEqual(['Explain.', 'Investigating.']);
    if (mode === 'stopped') await stop('a');
    const file = join(home, 'replacement.jsonl');
    const next = { ...prompt, content: '<USER_REQUEST>Next</USER_REQUEST>', at: 1200 };
    writeGeminiTurns(file, mode === 'missing' ? [prompt, next] : [prompt, progress, next]);
    await a.status('a', { transcript_path: file });
    if (mode === 'running') {
      writeGeminiTurns(file, [prompt, progress, { ...finalAnswer, status: 'RUNNING' }, next]);
      await a.status('a', { transcript_path: file });
      expect(messages()).toEqual(['Explain.']);
    }
    writeGeminiTurns(file, [prompt, progress, finalAnswer, next]);
    await a.status('a', { transcript_path: file });
    expect(messages()).toEqual(['Explain.', 'Final answer.']);
  },
);

it.each([false, true])(
  'retires progress when a direct answer precedes the next prompt without another planner update (private %s)',
  async (privateReply) => {
    const a = await start();
    await a.status('a');
    const { prompt, threadId, ownerId, messages } = pendingGeminiComment(a.id, privateReply);
    const file = join(home, 'a.jsonl');
    writeGeminiTurns(file, [prompt, progress]);
    await a.status('fork');
    await a.status('a');
    expect(messages()).toEqual(['Explain.', 'Investigating.']);
    await a.status('a', { agent_state: 'working' });
    await daemon.threads.agentReply(
      a.id,
      privateReply ? -ownerId : threadId,
      'Sent directly.',
      false,
    );
    writeGeminiTurns(file, [
      prompt,
      progress,
      { ...prompt, content: '<USER_REQUEST>Next</USER_REQUEST>', at: Date.now() + 1 },
    ]);
    await a.status('a');
    expect(messages()).toEqual(['Explain.', 'Sent directly.']);
    expect(daemon.store.requestsAwaitingAgent(a.id)).toEqual([]);
  },
);

it.each(['filled in', 'shortened', 'filled in after cancellation', 'filled in after restart'])(
  'uses the newest known prompt boundary for a delayed cancellation when history is %s',
  async (change) => {
    const a = await start();
    await a.status('a');
    const { prompt, threadId, messages } = pendingGeminiComment(a.id);
    const file = join(home, 'a.jsonl');
    const middle = { ...prompt, content: '<USER_REQUEST>Follow-up</USER_REQUEST>', at: 1200 };
    const next = { ...prompt, content: '<USER_REQUEST>Next</USER_REQUEST>', at: 1400 };
    writeGeminiTurns(file, [prompt, finalAnswer, next]);
    await a.status('fork');
    await a.status('a');
    expect(messages()).toEqual(['Explain.', 'Final answer.']);
    daemon.store.updateThread(threadId, { resolved: true });
    const complete = [prompt, finalAnswer, middle, next];
    if (change === 'filled in') writeGeminiTurns(file, complete);
    if (change === 'shortened') writeGeminiTurns(file, [prompt, finalAnswer]);
    await hook(
      'a',
      'Stop',
      { terminationReason: 'USER_CANCELED' },
      change === 'shortened' ? 1500 : 1300,
    );
    if (change.startsWith('filled in after')) {
      await a.status('a');
      expect(messages()).toEqual(['Explain.']);
      if (change === 'filled in after cancellation') {
        rmSync(file);
        await hook('a', 'Stop', { terminationReason: 'USER_CANCELED' }, 1300);
      }
      if (change === 'filled in after restart') {
        rpc.close();
        await daemon.stop();
        await boot();
        await waitFor(() => !a.session().needsReopen);
      }
      writeGeminiTurns(file, complete);
    } else expect(messages()).toEqual(['Explain.', 'Final answer.']);
    const current = await waitForLaunch(a.id);
    await current.status('a');
    expect(messages()).toEqual(['Explain.', 'Final answer.']);
  },
);

it.each(['completed', 'running', 'missing', 'refused', 'posted', 'late final', 'late Stop'])(
  'separates two answers when the second prompt appears after its response (%s)',
  async (mode) => {
    const a = await start();
    await a.status('a');
    const first = pendingGeminiComment(a.id, false, mode === 'refused' || mode === 'posted');
    const second = pendingGeminiComment(a.id);
    const file = join(home, 'a.jsonl');
    const next = { ...second.prompt, at: 1200 };
    const later = { ...finalAnswer, at: 1300, content: 'Second answer.' };
    const early = mode === 'late final' ? progress : finalAnswer;
    writeGeminiTurns(file, [first.prompt, early]);
    await a.status('fork');
    await a.status('a');
    expect(first.messages()).toEqual(['Explain.', early.content]);
    const stopped = mode === 'posted' || mode === 'late final';
    if (stopped)
      await hook('a', 'Stop', { fullyIdle: true, terminationReason: 'NO_TOOL_CALL' }, 1150);
    writeGeminiTurns(file, [first.prompt, finalAnswer, later]);
    await a.status('a');
    if (mode === 'late Stop')
      await hook('a', 'Stop', { fullyIdle: true, terminationReason: 'NO_TOOL_CALL' }, 1150);
    if (stopped || mode === 'late Stop')
      expect(first.messages()).toEqual(['Explain.', 'Final answer.']);
    if (mode === 'posted')
      await daemon.threads.postToHost(daemon.store.getThread(first.threadId)!.messages[1]!.id);
    const post = Promise.withResolvers<string>();
    const id = daemon.store.getThread(first.threadId)!.messages[1]!.id;
    vi.spyOn(host, 'reply').mockReturnValueOnce(post.promise);
    const refused =
      mode === 'refused'
        ? expect(daemon.threads.postToHost(id)).rejects.toThrow('slow down')
        : undefined;
    if (mode === 'running' || mode === 'missing') {
      const earlier = mode === 'running' ? [{ ...finalAnswer, status: 'RUNNING' }] : [];
      writeGeminiTurns(file, [first.prompt, ...earlier, next, later]);
      await a.status('a');
      expect(first.messages()).toEqual(['Explain.']);
    }
    writeGeminiTurns(file, [first.prompt, finalAnswer, next, later]);
    await a.status('a');
    if (refused) {
      post.reject(new RateLimitError('slow down', Date.now() + 1000));
      await refused;
    }
    expect(first.messages()).toEqual(['Explain.', 'Final answer.']);
    expect(second.messages()).toEqual(['Explain.', 'Second answer.']);
    expect(daemon.store.requestsAwaitingAgent(a.id)).toEqual([]);
  },
);

it.each(['before', 'after'])(
  'withdraws canceled progress when a delayed prompt puts Stop on the next turn (cancellation %s prompt)',
  async (order) => {
    const a = await start();
    await a.status('a');
    const { prompt, messages } = pendingGeminiComment(a.id);
    const file = join(home, 'a.jsonl');
    writeGeminiTurns(file, [prompt, progress]);
    await hook('a', 'Stop', { fullyIdle: true, terminationReason: 'NO_TOOL_CALL' }, 1300);
    expect(messages()).toEqual(['Explain.', 'Investigating.']);
    const cancel = () => hook('a', 'Stop', { terminationReason: 'USER_CANCELED' }, 1150);
    if (order === 'before') await cancel();
    writeGeminiTurns(file, [
      prompt,
      progress,
      { ...prompt, content: '<USER_REQUEST>Next</USER_REQUEST>', at: 1200 },
    ]);
    if (order === 'after') await cancel();
    await a.status('a');
    expect(messages()).toEqual(['Explain.']);
    expect(daemon.store.requestsAwaitingAgent(a.id)).toHaveLength(1);
  },
);

it.each([false, true])(
  'keeps one direct answer at Stop when resumed work ends without another planner update (private %s)',
  async (privateReply) => {
    const a = await start();
    await a.status('a');
    const { prompt, threadId, ownerId, messages } = pendingGeminiComment(a.id, privateReply);
    const file = join(home, 'a.jsonl');
    writeGeminiTurns(file, [prompt, progress]);
    await a.status('fork');
    await a.status('a');
    expect(messages()).toEqual(['Explain.', 'Investigating.']);
    await a.status('a', { agent_state: 'working' });
    await call('a', 'reply_to_comment', {
      comment_id: privateReply ? -ownerId : threadId,
      text: 'Sent directly.',
      resolved: false,
    });
    await stop('a', { continuationActive: true });
    expect(messages()).toEqual(['Explain.', 'Sent directly.']);
    expect(daemon.store.requestsAwaitingAgent(a.id)).toEqual([]);
  },
);

it.each(['manual', 'automatic'])(
  'keeps the original %s request when a later request precedes a corrected reply',
  async (kind) => {
    const a = await start();
    await a.status('a');
    const automatic = kind === 'automatic';
    const { threadId, prompt, messages } = pendingGeminiComment(a.id, false, true, automatic);
    const file = join(home, 'a.jsonl');
    writeGeminiTurns(file, [prompt, progress]);
    await a.status('fork');
    await a.status('a');
    expect(messages()).toEqual(['Explain.', 'Investigating.']);
    daemon.store.addMessage({
      threadId,
      author: 'you',
      authorName: automatic ? 'You' : 'Auto-fix',
      body: 'Next request.',
      at: 1200,
    });
    writeGeminiTurns(file, [prompt, progress, finalAnswer]);
    await a.status('a');
    expect(messages()).toEqual(['Explain.', 'Final answer.', 'Next request.']);
    await daemon.threads.postToHost(daemon.store.getThread(threadId)!.messages[1]!.id);
    const label = automatic ? 'Gemini Autofix' : 'Gemini';
    expect(host.writes).toEqual(['reply T1: [' + label + ']\n\nFinal answer.']);
    expect(daemon.store.postedAgentReplies(['C_posted']).get('C_posted')?.requestedBy).toBe(
      automatic ? 'Auto-fix' : 'You',
    );
  },
);

it.each(['live', 'restart', 'detached', 'fork'])(
  'remembers Stop before the first completed response is available (%s)',
  async (mode) => {
    const a = await start();
    await a.status('a');
    const { prompt, messages } = pendingGeminiComment(a.id);
    const file = join(home, 'a.jsonl');
    writeGeminiTurns(file, [prompt, { ...finalAnswer, status: 'RUNNING' }]);
    if (mode === 'detached') await detachGemini(a);
    if (mode === 'fork') await a.status('fork');
    await hook('a', 'Stop', { fullyIdle: true, terminationReason: 'NO_TOOL_CALL' }, 1150);
    expect(messages()).toEqual(['Explain.']);
    if (mode === 'detached') await daemon.sessions.reopen(a.id);
    if (mode === 'restart') {
      rpc.close();
      await daemon.stop();
      await boot();
      await waitFor(() => !a.session().needsReopen);
    }
    const current = mode === 'live' || mode === 'fork' ? a : await waitForLaunch(a.id);
    const later = { ...finalAnswer, content: 'Unrelated answer.', at: 1300 };
    writeGeminiTurns(file, [prompt, later]);
    await current.status('a');
    expect(messages()).toEqual(['Explain.']);
    writeGeminiTurns(file, [prompt, finalAnswer, later]);
    await current.status('a');
    expect(messages()).toEqual(['Explain.', 'Final answer.']);
  },
);

it.each([
  ['NO_TOOL_CALL', 'refresh'],
  ['NO_TOOL_CALL', 'checkout'],
  ['NO_TOOL_CALL', 'saved question'],
  ['NO_TOOL_CALL', 'fork'],
  ['USER_CANCELED', 'refresh'],
  ['USER_CANCELED', 'pending report'],
  ['ERROR', 'running'],
  ['ERROR', 'status only'],
  ['ERROR', 'fork'],
])(
  'keeps a request open when newer background work invalidates Stop (%s, %s)',
  async (terminationReason, timing) => {
    const a = await start();
    await a.status('a');
    if (timing === 'saved question') await askWhichBranch();
    const { text, prompt, messages } = pendingGeminiComment(a.id);
    const file = join(home, 'a.jsonl');
    const started = Date.now() + 1;
    const at = started + 2;
    await waitFor(() => Date.now() > at);
    if (timing !== 'saved question' && timing !== 'status only')
      await hook('a', 'PreInvocation', { lastUserInput: text }, started);
    writeGeminiTurns(file, [prompt, progress], started);
    const delayed = () => hook('a', 'Stop', { fullyIdle: true, terminationReason }, at);
    const running = () => a.status('a', { subagents: [{ status: 'running' }] });
    if (timing === 'refresh') await delayRefresh(delayed, running);
    else if (timing === 'pending report') await delayRefresh(running, delayed);
    else if (timing === 'checkout') {
      vi.spyOn(daemon['checkoutWatch'], 'check').mockImplementationOnce(async () => {
        await running();
        return null;
      });
      await delayed();
    } else {
      await running();
      if (timing === 'fork') await a.status('fork');
      await delayed();
    }
    expect(messages()).toEqual(['Explain.']);
    expect(daemon.store.requestsAwaitingAgent(a.id)).toHaveLength(1);
    expect(daemon.store.geminiStops(a.id)).not.toContain(at);
    writeGeminiTurns(file, [prompt, progress, { ...finalAnswer, at: at + 1 }], started);
    if (timing === 'fork') await running();
    await stop('a', { continuationActive: true });
    expect(messages()).toEqual(['Explain.', 'Final answer.']);
    expect(daemon.store.requestsAwaitingAgent(a.id)).toHaveLength(0);
    expect(daemon.store.geminiCancellations(a.id)).not.toContain(at);
  },
);

it.each(['invocation', 'status only'])(
  'reconciles an earlier cancellation while a newer prompt runs a subagent (%s)',
  async (source) => {
    const a = await start();
    await a.status('a');
    const first = pendingGeminiComment(a.id);
    const second = pendingGeminiComment(a.id);
    const file = join(home, 'a.jsonl');
    writeGeminiTurns(file, [first.prompt, progress]);
    await a.status('fork');
    await a.status('a');
    expect(first.messages()).toEqual(['Explain.', 'Investigating.']);
    const rows = [first.prompt, progress, { ...second.prompt, at: 1200 }];
    writeGeminiTurns(file, rows);
    if (source === 'invocation')
      await hook('a', 'PreInvocation', { lastUserInput: second.text }, 1200);
    await a.status('a', { subagents: [{ status: 'running' }] });
    await hook('a', 'Stop', { fullyIdle: true, terminationReason: 'USER_CANCELED' }, 1150);
    expect(first.messages()).toEqual(['Explain.']);
    expect(a.session().state).toBe('working');
    writeGeminiTurns(file, [...rows, { ...finalAnswer, at: 1300 }]);
    await stop('a', { continuationActive: true });
    expect(second.messages()).toEqual(['Explain.', 'Final answer.']);
    expect(first.messages()).toEqual(['Explain.']);
  },
);

it.each(['pending', 'accepted'])(
  'preserves newer background work across a delayed PreInvocation (%s report)',
  async (timing) => {
    const a = await start();
    await a.status('a');
    if (timing === 'accepted') await invoke('a');
    const promptAt = Date.now();
    const stopAt = promptAt + 1;
    await waitFor(() => Date.now() > stopAt);
    const running = () => a.status('a', { subagents: [{ status: 'running' }] });
    const prompt = () =>
      hook('a', 'PreInvocation', { lastUserInput: 'Run tests', invocationNum: 0 }, promptAt);
    if (timing === 'pending') await delayRefresh(running, prompt);
    else {
      await running();
      await prompt();
    }
    await call('a', 'end_turn', completionReport);
    await hook('a', 'Stop', { fullyIdle: true }, stopAt);
    expect(a.session()).toMatchObject({ state: 'working', done: null });
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    expect(daemon.store.geminiStops(a.id)).not.toContain(stopAt);
    await stop('a');
    expect(a.session()).toMatchObject({ state: 'idle', done: { summary: 'Finished' } });
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it.each(finalReports)(
  'keeps the $report.waiting_for report when a working parent stops listing its subagent',
  async ({ report, expected }) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await call('a', 'end_turn', report);
    await a.status('a');
    await a.status('a', { subagents: [{ status: 'running' }] });
    await a.status('a', { agent_state: 'working' });
    expect(a.session().state).toBe('working');
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    await stop('a');
    expect(a.session()).toMatchObject(expected);
  },
);

it.each(finalReports)(
  'rejects a Stop older than new input while a subagent keeps the $report.waiting_for turn active',
  async ({ report }) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await call('a', 'end_turn', report);
    const running = () => a.status('a', { subagents: [{ status: 'running' }] });
    await running();
    const earlierStop = Date.now();
    await waitFor(() => Date.now() > earlierStop);
    daemon.sessions.ownerTypes(a.terminal.id, 'Run the tests\r');
    await hook('a', 'Stop', { fullyIdle: true }, earlierStop);
    expect(a.session()).toMatchObject({ state: 'working', attention: null, done: null });
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    await running();
    await call('a', 'end_turn', { ...completionReport, summary: 'Tests passed' });
    await stop('a');
    expect(a.session()).toMatchObject({ state: 'idle', done: { summary: 'Tests passed' } });
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it.each(finalReports)(
  'keeps the $report.waiting_for report across an idle status and a non-idle Stop',
  async ({ report, expected }) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await call('a', 'end_turn', report);
    await a.status('a');
    expect(a.session().state).toBe('idle');
    const check = daemon.sessions.gemini.stopCheck(a.id);
    await stop('a', { fullyIdle: false });
    expect(a.session()).toMatchObject({ state: 'working', attention: null, done: null });
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    expect(check()).toBeUndefined();
    await a.status('a', { subagents: [{ status: 'running' }] });
    await stop('a');
    expect(a.session()).toMatchObject(expected);
    await a.status('a', { agent_state: 'working' });
    expect(a.session()).toMatchObject(expected);
  },
);

it.each([
  ['NO_TOOL_CALL', 'idle'],
  ['USER_CANCELED', 'idle'],
  ['ERROR', 'idle'],
  ['NO_TOOL_CALL', 'done'],
  ['USER_CANCELED', 'done'],
  ['ERROR', 'done'],
])(
  'blocks restart on the first partial %s Stop without an active turn after %s',
  async (terminationReason, previous) => {
    const a = await start();
    await a.status('a');
    if (previous === 'done') {
      await invoke('a');
      await call('a', 'end_turn', completionReport);
      await stop('a');
      expect(a.session().done?.summary).toBe('Finished');
    }
    expect(daemon.sessions.gemini.activeTurn(a.id)).toBeUndefined();
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
    const check = daemon.sessions.gemini.stopCheck(a.id);
    const at = Date.now();
    await hook('a', 'Stop', { terminationReason, fullyIdle: false }, at);
    expect(a.session()).toMatchObject({ state: 'working', attention: null, done: null });
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    expect(check()).toBeUndefined();
    await hook('a', 'Stop', { fullyIdle: true }, at - 1);
    expect(a.session().state).toBe('working');
    if (previous === 'idle') await stop('a');
    else await a.status('a');
    expect(a.session().state).toBe('idle');
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it.each([{ subagents: [{ status: 'running' }] }, { task_count: 1 }])(
  'accepts end_turn when a partial Stop precedes the first background report without hooks (%j)',
  async (work) => {
    const a = await start();
    await a.status('a');
    await stop('a', { fullyIdle: false });
    await a.status('a', work);
    await call('a', 'end_turn', completionReport);
    expect(a.session()).toMatchObject({ state: 'working', done: null });
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    await stop('a');
    expect(a.session()).toMatchObject({ state: 'idle', done: { summary: 'Finished' } });
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it.each([
  { terminationReason: 'USER_CANCELED', permission: false },
  { terminationReason: 'ERROR', permission: true },
])(
  'keeps known background work when $terminationReason omits fullyIdle',
  async ({ terminationReason, permission }) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await a.status('a', {
      subagents: [{ status: 'running' }],
      tool_confirmation_pending: permission,
    });
    await hook('a', 'Stop', { terminationReason });
    if (permission) expect(a.session().attentionKind).toBe('permission');
    else expect(a.session().state).toBe('working');
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    await expect(call('a', 'end_turn', completionReport)).rejects.toMatchObject({
      code: 'invalid',
    });
    await a.status('a');
    expect(a.session()).toMatchObject({ state: 'idle', attention: null, done: null });
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it.each(
  ['no turn', 'retained turn'].flatMap((turn) =>
    ['older input', 'newer input', 'newer turn'].map((timing) => ({ turn, timing })),
  ),
)('orders a cancellation without fullyIdle against $timing ($turn)', async ({ turn, timing }) => {
  const a = await start();
  await a.status('a');
  if (turn === 'retained turn') {
    await invoke('a');
    await a.status('a');
  }
  const earlier = Date.now();
  await waitFor(() => Date.now() > earlier);
  daemon.sessions.ownerTypes(a.terminal.id, 'Run the tests\r');
  if (timing === 'newer turn') await a.status('a', { agent_state: 'working' });
  const canceled = timing === 'older input';
  await hook('a', 'Stop', { terminationReason: 'USER_CANCELED' }, canceled ? Date.now() : earlier);
  const report = call('a', 'end_turn', completionReport);
  if (canceled) {
    await expect(report).rejects.toMatchObject({ code: 'invalid' });
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
    await a.status('a', { agent_state: 'working' });
    await expect(call('a', 'end_turn', completionReport)).rejects.toMatchObject({
      code: 'invalid',
    });
  } else await report;
  await stop('a');
  expect(a.session()).toMatchObject({
    state: 'idle',
    done: canceled ? null : { summary: 'Finished' },
  });
});

it.each(['USER_CANCELED', 'ERROR'])(
  'does not reopen a canceled turn for a surviving subagent after %s',
  async (terminationReason) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await stop('a', { fullyIdle: false, terminationReason });
    await a.status('a', { subagents: [{ status: 'running' }] });
    await expect(call('a', 'end_turn', completionReport)).rejects.toMatchObject({
      code: 'invalid',
    });
    await a.status('a', { agent_state: 'working' });
    expect(a.session().state).toBe('working');
    await expect(
      call('a', 'end_turn', { waiting_for: 'answer', question: 'Continue?' }),
    ).rejects.toMatchObject({ code: 'invalid' });
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    await stop('a');
    expect(a.session()).toMatchObject({ state: 'idle', done: null, attention: null });
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it.each(
  ['USER_CANCELED', 'ERROR'].flatMap((terminationReason) =>
    ['older', 'older after status', 'newer'].map((timing) => ({ terminationReason, timing })),
  ),
)(
  'keeps only input newer than a partial $terminationReason Stop after a missed Stop ($timing)',
  async ({ terminationReason, timing }) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await call('a', 'end_turn', { waiting_for: 'answer', question: 'Old question?' });
    const running = () => a.status('a', { subagents: [{ status: 'running' }] });
    await running();
    const earlier = Date.now();
    await waitFor(() => Date.now() > earlier);
    daemon.sessions.ownerTypes(a.terminal.id, 'Run the tests\r');
    const canceled = timing === 'newer';
    if (timing === 'older after status') await running();
    await hook(
      'a',
      'Stop',
      { fullyIdle: false, terminationReason },
      canceled ? Date.now() : earlier,
    );
    await running();
    expect(a.session()).toMatchObject({ state: 'working', attention: null });
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    const report = call('a', 'end_turn', completionReport);
    if (canceled) await expect(report).rejects.toMatchObject({ code: 'invalid' });
    else await report;
    await stop('a');
    expect(a.session()).toMatchObject({
      state: 'idle',
      attention: null,
      done: canceled ? null : { summary: 'Finished' },
    });
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it.each(['USER_CANCELED', 'NO_TOOL_CALL'])(
  'shows a pending approval on the first partial %s Stop without an active turn',
  async (terminationReason) => {
    const a = await start();
    await a.status('a');
    await delayRefresh(
      () => a.status('a', { subagents: [{ status: 'running' }], tool_confirmation_pending: true }),
      async () => {
        await stop('a', { terminationReason, fullyIdle: false });
        expect(a.session()).toMatchObject({ state: 'needs_you', attentionKind: 'permission' });
        expect((await daemon.sessions.restartStatus()).safe).toBe(false);
      },
    );
    expect(a.session().attentionKind).toBe('permission');
    await a.status('a', { subagents: [{ status: 'running' }] });
    expect(a.session()).toMatchObject({ state: 'working', attention: null });
    await stop('a');
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it.each(['idle status', 'final Stop'])(
  'ignores a first partial cancellation older than the latest %s',
  async (latest) => {
    const a = await start();
    await a.status('a');
    const at = Date.now();
    await waitFor(() => Date.now() > at);
    if (latest === 'idle status') await a.status('a');
    else {
      await invoke('a');
      await call('a', 'end_turn', completionReport);
      await stop('a');
    }
    await hook('a', 'Stop', { terminationReason: 'USER_CANCELED', fullyIdle: false }, at);
    expect(a.session().state).toBe('idle');
    if (latest === 'final Stop') expect(a.session().done?.summary).toBe('Finished');
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it.each(
  ['USER_CANCELED', 'ERROR'].flatMap((terminationReason) =>
    ['accepted', 'pending'].map((timing) => ({ terminationReason, timing })),
  ),
)(
  'keeps a newer $timing idle report when a partial $terminationReason Stop ends a turn',
  async ({ terminationReason, timing }) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    await call('a', 'end_turn', completionReport);
    const at = Date.now();
    await waitFor(() => Date.now() > at);
    const cancel = () => hook('a', 'Stop', { terminationReason, fullyIdle: false }, at);
    if (timing === 'pending') await delayRefresh(() => a.status('a'), cancel);
    else {
      await a.status('a');
      await cancel();
    }
    expect(a.session()).toMatchObject({ state: 'idle', attention: null });
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
    expect(daemon.sessions.gemini.stopCheck(a.id)()?.agentState).toBe('idle');
    await stop('a');
    expect(a.session().done).toBeNull();
  },
);

it.each(
  ['USER_CANCELED', 'ERROR'].flatMap((terminationReason) =>
    ['shown', 'pending', 'newer pending'].map((timing) => ({ terminationReason, timing })),
  ),
)(
  'keeps a $timing approval without a subagent list on a partial $terminationReason Stop',
  async ({ terminationReason, timing }) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    const at = Date.now();
    if (timing === 'newer pending') await waitFor(() => Date.now() > at);
    const approval = () => a.status('a', { tool_confirmation_pending: true });
    const cancel = async () => {
      await hook(
        'a',
        'Stop',
        { terminationReason, fullyIdle: false },
        timing === 'newer pending' ? at : Date.now(),
      );
      expect(a.session()).toMatchObject({ state: 'needs_you', attentionKind: 'permission' });
      expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    };
    if (timing === 'shown') {
      await approval();
      await cancel();
    } else await delayRefresh(approval, cancel);
    expect(a.session().attentionKind).toBe('permission');
    await stop('a');
    expect(a.session()).toMatchObject({ state: 'idle', attention: null });
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it.each(['repeated', 'out of order', 'fork'])(
  'keeps the newest partial cancellation after the turn ends (%s)',
  async (timing) => {
    const a = await start();
    await a.status('a');
    await hook('a', 'PreInvocation', { lastUserInput: 'Run tests' }, 50);
    const cancel = (at: number) =>
      hook('a', 'Stop', { terminationReason: 'USER_CANCELED', fullyIdle: false }, at);
    await cancel(100);
    if (timing === 'fork') await a.status('fork');
    await cancel(300);
    if (timing === 'out of order') await cancel(150);
    if (timing === 'fork') await a.status('a', { agent_state: 'unknown' });
    await hook('a', 'Stop', { fullyIdle: true }, 200);
    expect(a.session().state).toBe('working');
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    expect(daemon.store.geminiStops(a.id)).not.toContain(200);
    await hook('a', 'Stop', { fullyIdle: true }, 400);
    expect(a.session().state).toBe('idle');
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it.each(['NO_TOOL_CALL', 'USER_CANCELED', 'ERROR'])(
  'orders a partial %s Stop and an idle refresh in the same millisecond',
  async (terminationReason) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    const idle = () => a.status('a');
    const partial = () => stop('a', { terminationReason, fullyIdle: false });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    try {
      await delayRefresh(idle, partial);
      expect(a.session().state).toBe('working');
      expect((await daemon.sessions.restartStatus()).safe).toBe(false);
      expect(daemon.sessions.gemini.stopCheck(a.id)()).toBeUndefined();
      await delayRefresh(partial, idle);
      expect(a.session().state).toBe('idle');
      expect((await daemon.sessions.restartStatus()).safe).toBe(true);
      expect(daemon.sessions.gemini.stopCheck(a.id)()?.agentState).toBe('idle');
    } finally {
      clock.mockRestore();
    }
  },
);

it.each(['before', 'after'])(
  'orders an idle report received %s a repeated partial cancellation during refresh',
  async (timing) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    const cancel = (at: number) =>
      hook('a', 'Stop', { terminationReason: 'USER_CANCELED', fullyIdle: false }, at);
    const firstAt = Date.now();
    await cancel(firstAt);
    const earlier = firstAt + 1;
    await waitFor(() => Date.now() > earlier);
    await delayRefresh(
      () => a.status('a'),
      async () => {
        const received = Date.now();
        await waitFor(() => Date.now() > received);
        await cancel(timing === 'before' ? Date.now() : earlier);
      },
    );
    expect(a.session().state).toBe(timing === 'before' ? 'working' : 'idle');
    expect((await daemon.sessions.restartStatus()).safe).toBe(timing === 'after');
    await a.status('a');
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it.each(['accepted', 'pending'])(
  'preserves a newer running report across delayed partial cancellation (%s)',
  async (timing) => {
    const a = await start();
    await a.status('a');
    await invoke('a');
    const canceledAt = Date.now();
    const delayedAt = canceledAt + 1;
    await waitFor(() => Date.now() > delayedAt);
    const running = () => a.status('a', { subagents: [{ status: 'running' }] });
    const cancel = () =>
      hook('a', 'Stop', { terminationReason: 'USER_CANCELED', fullyIdle: false }, canceledAt);
    if (timing === 'pending') await delayRefresh(running, cancel);
    else {
      await running();
      await cancel();
    }
    await hook('a', 'Stop', { fullyIdle: true }, delayedAt);
    expect(a.session().state).toBe('working');
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    expect(daemon.store.geminiStops(a.id)).not.toContain(delayedAt);
    await stop('a');
    expect(a.session().state).toBe('idle');
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it.each([
  'working',
  'invocation',
  'checkout',
  'invocation with subagent',
  'checkout with subagent',
])('keeps a delayed Stop boundary when a newer turn starts during a check (%s)', async (change) => {
  const a = await start();
  await a.status('a');
  const { prompt, messages } = pendingGeminiComment(a.id);
  const file = join(home, 'a.jsonl');
  writeGeminiTurns(file, [prompt, finalAnswer]);
  await a.status('fork');
  await a.status('a');
  expect(messages()).toEqual(['Explain.', 'Final answer.']);
  const finish = () =>
    hook('a', 'Stop', { fullyIdle: true, terminationReason: 'NO_TOOL_CALL' }, 1150);
  const reportSubagent = async () => {
    if (change.endsWith('with subagent'))
      await a.status('a', { subagents: [{ status: 'running' }] });
  };
  if (change.startsWith('checkout')) {
    await hook('a', 'PreInvocation', { lastUserInput: 'Inspect this folder' }, 1100);
    const pending = Promise.withResolvers<string | null>();
    const check = vi.spyOn(daemon['checkoutWatch'], 'check').mockReturnValueOnce(pending.promise);
    const old = finish();
    await waitFor(() => check.mock.calls.length > 0);
    await hook('a', 'PreInvocation', { lastUserInput: 'Second request', invocationNum: 0 });
    await reportSubagent();
    pending.resolve(null);
    await old;
  } else {
    await delayRefresh(finish, async () => {
      if (change === 'working') await a.status('a', { agent_state: 'working' });
      else await invoke('a');
      await reportSubagent();
    });
  }
  expect(a.session().state).toBe('working');
  writeGeminiTurns(file, [
    prompt,
    finalAnswer,
    { ...finalAnswer, content: 'Unrelated answer.', at: 1300 },
  ]);
  await a.status('a');
  expect(messages()).toEqual(['Explain.', 'Final answer.']);
});

it.skipIf(process.platform === 'win32')(
  'keeps one direct answer when the receipt for a local follow-up arrives late',
  async () => {
    const a = await start();
    await a.status('a');
    const { threadId, messages, prompt } = pendingGeminiComment(a.id);
    await daemon.threads.agentReply(a.id, threadId, 'First answer.', false);
    const send = vi.spyOn(daemon.sessions.gemini, 'deliver').mockResolvedValueOnce(false);
    const pending = daemon.threads.reply(threadId, 'More detail.');
    await waitFor(() => send.mock.calls.length === 1);
    await daemon.sessions.geminiMessages.settle();
    const [{ text, transcriptPath }] = send.mock.calls[0]!;
    const at = Date.now() + 1;
    await waitFor(() => Date.now() > at);
    await daemon.threads.agentReply(a.id, threadId, 'Sent directly.', false);
    writeGeminiTurns(
      transcriptPath,
      [{ ...prompt, content: '<USER_REQUEST>\n' + text + '\n</USER_REQUEST>' }, finalAnswer],
      at,
    );
    await a.status('a');
    await daemon.sessions.geminiMessages.settle();
    await pending;
    expect(daemon.store.requestsAwaitingAgent(a.id)).toEqual([]);
    expect(messages()).toEqual(['Explain.', 'First answer.', 'More detail.', 'Sent directly.']);
  },
);

it('keeps the final answer when returning from a fork during a Stop reminder check', async () => {
  const a = await start();
  await a.status('a');
  const { prompt, text, messages } = pendingGeminiComment(a.id);
  const file = join(home, 'a.jsonl');
  writeGeminiTurns(file, [prompt, progress]);
  await hook('a', 'PreInvocation', { lastUserInput: text, invocationNum: 0 }, 1100);
  await a.status('fork');
  vi.spyOn(daemon['checkoutWatch'], 'check').mockImplementationOnce(async () => {
    await a.status('a');
    return null;
  });
  const result = await hook(
    'a',
    'Stop',
    { fullyIdle: true, terminationReason: 'NO_TOOL_CALL' },
    1150,
  );
  expect(JSON.parse(result!.stdout).decision).toBe('continue');
  await a.status('a', { agent_state: 'working' });
  writeGeminiTurns(file, [prompt, progress, { ...finalAnswer, at: 1200 }]);
  await stop('a', { continuationActive: true });
  expect(messages()).toEqual(['Explain.', 'Final answer.']);
});

it.each(['working', 'idle'])(
  'skips old answers and large tool results during unrelated %s status updates',
  async (state) => {
    const a = await start();
    await a.status('a');
    const { prompt, messages } = pendingGeminiComment(a.id);
    const file = join(home, 'a.jsonl');
    const next = { ...prompt, content: '<USER_REQUEST>Unrelated</USER_REQUEST>', at: 1200 };
    writeGeminiTurns(file, [prompt, finalAnswer, next]);
    await a.status('fork');
    await a.status('a');
    expect(messages()).toEqual(['Explain.', 'Final answer.']);
    const tool = { type: 'TOOL_RESULT', source: 'TOOL', content: 'x'.repeat(2_000_000), at: 1300 };
    writeGeminiTurns(file, [prompt, finalAnswer, next, tool]);
    const parse = vi.spyOn(JSON, 'parse');
    try {
      await a.status('a', { agent_state: state });
      const reads = parse.mock.calls.filter(
        ([line]) => line.includes('"type":"TOOL_RESULT"') || line.includes('"type":"USER_INPUT"'),
      );
      expect(reads).toHaveLength(0);
    } finally {
      parse.mockRestore();
    }
    expect(messages()).toEqual(['Explain.', 'Final answer.']);
  },
);

it('updates progress across a large tool result for the current prompt', async () => {
  const a = await start();
  await a.status('a');
  const { prompt, messages } = pendingGeminiComment(a.id);
  const file = join(home, 'a.jsonl');
  writeGeminiTurns(file, [prompt, progress]);
  await a.status('fork');
  await a.status('a');
  expect(messages()).toEqual(['Explain.', 'Investigating.']);
  const tool = { type: 'TOOL_RESULT', source: 'TOOL', content: 'x'.repeat(2_000_000) };
  writeGeminiTurns(file, [prompt, progress, tool, finalAnswer]);
  await a.status('a');
  expect(messages()).toEqual(['Explain.', 'Final answer.']);
});

it('stops reading at the last pending prompt after withdrawing canceled progress', async () => {
  const a = await start();
  await a.status('a');
  const { prompt, messages } = pendingGeminiComment(a.id);
  const file = join(home, 'a.jsonl');
  const tool = { type: 'TOOL_RESULT', source: 'TOOL', content: 'x'.repeat(2_000_000), at: 900 };
  writeGeminiTurns(file, [tool, prompt, progress]);
  await a.status('fork');
  await a.status('a');
  expect(messages()).toEqual(['Explain.', 'Investigating.']);
  await hook('a', 'Stop', { terminationReason: 'USER_CANCELED' }, 1150);
  expect(messages()).toEqual(['Explain.']);
  writeGeminiTurns(file, [tool, prompt, progress, finalAnswer]);
  const parse = vi.spyOn(JSON, 'parse');
  try {
    await a.status('a');
    expect(parse.mock.calls.some(([line]) => line.includes('"type":"USER_INPUT"'))).toBe(true);
    expect(parse.mock.calls.some(([line]) => line.includes('"type":"TOOL_RESULT"'))).toBe(false);
  } finally {
    parse.mockRestore();
  }
  expect(messages()).toEqual(['Explain.']);
  expect(daemon.store.requestsAwaitingAgent(a.id)).toHaveLength(1);
});

it.each(['RUNNING', 'CANCELED'])(
  'withdraws progress when a partial last line follows a complete %s step',
  async (status) => {
    const a = await start();
    await a.status('a');
    const { prompt, messages } = pendingGeminiComment(a.id);
    const file = join(home, 'a.jsonl');
    writeGeminiTurns(file, [prompt, progress]);
    await a.status('fork');
    await a.status('a');
    expect(messages()).toEqual(['Explain.', 'Investigating.']);
    writeGeminiTurns(file, [prompt, progress, { ...finalAnswer, status }]);
    writeFileSync(file, '{"ty', { flag: 'a' });
    await a.status('a');
    expect(messages()).toEqual(['Explain.']);
    expect(daemon.store.requestsAwaitingAgent(a.id)).toHaveLength(1);
    writeGeminiTurns(file, [prompt, progress, finalAnswer]);
    await a.status('a');
    expect(messages()).toEqual(['Explain.', 'Final answer.']);
  },
);

it.each(['cancellation', 'direct answer'])(
  'skips unrelated history after withdrawing a reply on %s',
  async (reason) => {
    const a = await start();
    await a.status('a');
    const { prompt, threadId, messages } = pendingGeminiComment(a.id);
    const file = join(home, 'a.jsonl');
    writeGeminiTurns(file, [prompt, progress]);
    await a.status('fork');
    await a.status('a');
    expect(messages()).toEqual(['Explain.', 'Investigating.']);
    const canceled = reason === 'cancellation';
    if (canceled) await hook('a', 'Stop', { terminationReason: 'USER_CANCELED' }, 1150);
    else await daemon.threads.agentReply(a.id, threadId, 'Sent directly.', false);
    const expected = canceled ? ['Explain.'] : ['Explain.', 'Sent directly.'];
    expect(messages()).toEqual(expected);
    const next = {
      ...prompt,
      content: '<USER_REQUEST>Unrelated</USER_REQUEST>',
      at: Date.now() + 1,
    };
    const tool = { type: 'TOOL_RESULT', source: 'TOOL', content: 'x'.repeat(2_000_000) };
    writeGeminiTurns(file, [prompt, progress, next, tool]);
    const parse = vi.spyOn(JSON, 'parse');
    try {
      await a.status('a');
      expect(parse.mock.calls.some(([line]) => line.includes('"type":"TOOL_RESULT"'))).toBe(false);
    } finally {
      parse.mockRestore();
    }
    expect(messages()).toEqual(expected);
  },
);

it.each(['RUNNING', 'CANCELED'])(
  'rechecks earlier progress after a transcript rewrite puts a %s step before a large result',
  async (status) => {
    const a = await start();
    await a.status('a');
    const { prompt, messages } = pendingGeminiComment(a.id);
    const file = join(home, 'a.jsonl');
    const next = { ...prompt, content: '<USER_REQUEST>Unrelated</USER_REQUEST>', at: 1200 };
    const tool = { type: 'TOOL_RESULT', source: 'TOOL', content: 'x'.repeat(2_000_000), at: 1300 };
    writeGeminiTurns(file, [prompt, progress, next, tool]);
    await a.status('fork');
    await a.status('a');
    expect(messages()).toEqual(['Explain.', 'Investigating.']);
    writeGeminiTurns(file, [prompt, progress, { ...finalAnswer, status }, next, tool]);
    await a.status('a');
    expect(messages()).toEqual(['Explain.']);
    expect(daemon.store.requestsAwaitingAgent(a.id)).toHaveLength(1);
  },
);

it.each(['DONE', 'CANCELED'])(
  'matches a %s response across a large tool result when another prompt precedes idle',
  async (status) => {
    const a = await start();
    await a.status('a');
    const { prompt, messages } = pendingGeminiComment(a.id);
    const file = join(home, 'a.jsonl');
    const tool = { type: 'TOOL_RESULT', source: 'TOOL', content: 'x'.repeat(2_000_000) };
    const canceled = status === 'CANCELED';
    const initial = canceled ? [prompt, progress] : [prompt, tool];
    writeGeminiTurns(file, initial);
    await a.status('fork');
    await a.status('a', { agent_state: canceled ? 'idle' : 'working' });
    expect(messages()).toEqual(canceled ? ['Explain.', 'Investigating.'] : ['Explain.']);
    writeGeminiTurns(file, [
      ...initial,
      ...(canceled ? [tool] : []),
      { ...finalAnswer, status },
      { ...prompt, content: '<USER_REQUEST>Unrelated</USER_REQUEST>' },
      { ...finalAnswer, content: 'Unrelated answer.' },
    ]);
    await a.status('a');
    expect(messages()).toEqual(canceled ? ['Explain.'] : ['Explain.', 'Final answer.']);
    expect(daemon.store.requestsAwaitingAgent(a.id)).toHaveLength(canceled ? 1 : 0);
  },
);

it.each(['first idle', 'busy', 'idle'])(
  'checks a response appended before a large tool result on %s',
  async (state) => {
    const a = await start();
    await a.status('a');
    const { prompt, messages } = pendingGeminiComment(a.id);
    const file = join(home, 'a.jsonl');
    const pending = state === 'first idle';
    writeGeminiTurns(file, [prompt, progress]);
    await a.status('fork');
    await a.status('a', { agent_state: pending ? 'working' : 'idle' });
    expect(messages()).toEqual(pending ? ['Explain.'] : ['Explain.', 'Investigating.']);
    const tool = { type: 'TOOL_RESULT', source: 'TOOL', content: 'x'.repeat(2_000_000) };
    const next = { ...prompt, content: '<USER_REQUEST>Unrelated</USER_REQUEST>' };
    writeGeminiTurns(file, [
      prompt,
      progress,
      ...(pending
        ? [finalAnswer, next, tool, { ...finalAnswer, content: 'Unrelated answer.' }]
        : [{ ...finalAnswer, status: 'RUNNING' }, tool]),
    ]);
    await a.status('a', { agent_state: state === 'busy' ? 'working' : 'idle' });
    expect(messages()).toEqual(pending ? ['Explain.', 'Final answer.'] : ['Explain.']);
    expect(daemon.store.requestsAwaitingAgent(a.id)).toHaveLength(pending ? 0 : 1);
  },
);

it('refreshes both thread views when Gemini corrects only the answer time', async () => {
  const a = await start();
  await a.status('a');
  const { prompt, threadId } = pendingGeminiComment(a.id);
  const file = join(home, 'a.jsonl');
  writeGeminiTurns(file, [prompt, finalAnswer]);
  await a.status('fork');
  await a.status('a');
  const reply = daemon.store.getThread(threadId)!.messages[1]!;
  expect(reply.at).toBe(1101);
  const changed = vi.spyOn(daemon.notifier, 'changed');
  writeGeminiTurns(file, [prompt, finalAnswer, { ...finalAnswer, at: 1250 }]);
  await a.status('a');
  expect(daemon.store.getMessage(reply.id)?.at).toBe(1250);
  expect(changed).toHaveBeenCalledWith('changes', a.id);
  expect(changed).toHaveBeenCalledWith('git', a.id);
});

it('restores a withdrawn answer across a large tool result when the canceled prompt arrives late', async () => {
  const a = await start();
  await a.status('a');
  const { prompt, messages } = pendingGeminiComment(a.id);
  const file = join(home, 'a.jsonl');
  const tool = { type: 'TOOL_RESULT', source: 'TOOL', content: 'x'.repeat(2_000_000) };
  writeGeminiTurns(file, [prompt, finalAnswer, tool]);
  await a.status('fork');
  await a.status('a');
  expect(messages()).toEqual(['Explain.', 'Final answer.']);
  await hook('a', 'Stop', { terminationReason: 'USER_CANCELED' }, 1300);
  await a.status('a');
  expect(messages()).toEqual(['Explain.']);
  writeGeminiTurns(file, [
    prompt,
    finalAnswer,
    tool,
    { ...prompt, content: '<USER_REQUEST>Next</USER_REQUEST>', at: 1200 },
  ]);
  await a.status('a');
  expect(messages()).toEqual(['Explain.', 'Final answer.']);
  expect(daemon.store.requestsAwaitingAgent(a.id)).toEqual([]);
});

it('returns a review discussion to the owner on cancellation until Gemini starts the tagged request again', async () => {
  const a = await start();
  await a.status('a');
  const { text, threadId } = pendingGeminiComment(a.id, true, true);
  const review = daemon.store.getThread(threadId)!.host!;
  const key = daemon.reviews.keyOf(review.prUrl)!;
  daemon.store.openDiscussion(key, review.threadId, 1, a.id);
  const stopped = () => daemon.store.discussionWaits().get(key)?.get(review.threadId)?.stopped;
  await hook('a', 'PreInvocation', { lastUserInput: text });
  await stop('a', { terminationReason: 'USER_CANCELED' });
  expect(stopped()).toBe(true);
  await invoke('a');
  expect(stopped()).toBe(true);
  await hook('a', 'PreInvocation', { lastUserInput: text });
  expect(stopped()).toBe(false);
});

it('opens a request in a review again when it waited behind a working Gemini turn', async () => {
  const a = await start();
  await a.status('a');
  const record = reviewRecord({ sessionId: a.id });
  daemon.store.insertReview({
    ...record,
    suggestions: { at: 1, found: 0, state: 'asked' },
    following: {
      ...record.following,
      update: { state: 'asked', at: 1, body: '', decisions: null, basis: '' },
    },
  });
  const isAsked = () => {
    const { suggestions, following } = daemon.store.review(a.id)!;
    return [suggestions, following.update].map((request) => request?.state === 'asked');
  };
  await invoke('a');
  await stop('a', { terminationReason: 'USER_CANCELED' });
  expect(isAsked()).toEqual([false, false]);
  await hook('a', 'PreInvocation', { lastUserInput: reviewUpdateMessage(record, []) });
  expect(isAsked()).toEqual([false, true]);
  await stop('a', { terminationReason: 'USER_CANCELED' });
  await hook('a', 'PreInvocation', { lastUserInput: reviewProposeMessage(record, []) });
  expect(isAsked()).toEqual([true, false]);
});

it('recovers a private Gemini answer on the same transcript without a Stop hook', async () => {
  const config = await rpc.request('config.get', {});
  await rpc.request('config.set', {
    config: { ...config, hosts: { github: { ...config.hosts.github, enabled: true } } },
  });
  const a = await start();
  const file = join(home, 'a.jsonl');
  writeFileSync(file, '');
  await a.status('a');
  const url = 'https://github.com/acme/widgets/pull/5';
  daemon.store.addArtifact(a.id, { kind: 'pr', title: '#5', url });
  await daemon.reviews.poll(true);
  const support = vi.spyOn(geminiInbox, 'supportsGeminiMessages').mockReturnValue(true);
  const deliver = vi.spyOn(geminiInbox, 'sendToGemini').mockImplementationOnce(async ({ text }) => {
    const prompt = {
      type: 'USER_INPUT',
      source: 'USER_EXPLICIT',
      content: '<USER_REQUEST>\n' + text + '\n</USER_REQUEST>',
    };
    writeGeminiTurns(file, [prompt, finalAnswer], Date.now());
    return true;
  });
  try {
    const thread = await daemon.threads.ask({
      sessionId: a.id,
      key: daemon.reviews.keyOf(url)!,
      entry: { kind: 'comment', id: 'IC_1' },
      body: 'Explain.',
      fix: false,
    });
    const request = thread.messages.find((m) => m.author === 'you')!;
    const discussion = () => daemon.reviews.gitView(a.id).items.find((item) => item.url === url)!;
    expect(discussion().withAgent).toMatchObject([{ id: 'IC_1' }]);
    await a.status('a', { agent_state: 'working' });
    expect(daemon.store.getMessage(request.id)?.privateReplyPending).toBe(true);
    await a.status('a');
    await a.status('a');
    expect(
      daemon.store.getThread(thread.id)!.messages.filter((m) => m.author === 'agent'),
    ).toMatchObject([{ body: 'Final answer.', requestId: request.id, privateReplyPending: false }]);
    expect(daemon.store.requestsAwaitingAgent(a.id)).toEqual([]);
    expect(discussion().withAgent).toEqual([]);
    expect(discussion().waiting).toContainEqual(expect.objectContaining({ id: 'IC_1' }));
    await daemon.threads.agentReply(a.id, -request.id, 'All done.', true);
    expect(daemon.store.hasDiscussion(daemon.reviews.keyOf(url)!, 'IC_1')).toBe(false);
    expect(host.writes).toEqual([]);
  } finally {
    deliver.mockRestore();
    support.mockRestore();
  }
});

it.each([
  {
    source: 'terminal input',
    report: { waiting_for: 'answer', question: 'Continue?' },
    agent_state: 'working',
  },
  {
    source: 'saved prompt',
    report: { waiting_for: 'external', waiting_on: 'the build' },
    agent_state: 'tool_use',
  },
  { source: 'follow-up', report: completionReport, agent_state: 'reviewing' },
  { source: 'recovered comment', report: completionReport, agent_state: 'working' },
])(
  'drops the old report when the parent stays working after $source without Stop or invocation hooks',
  async ({ source, report, agent_state }) => {
    const recovered =
      source === 'recovered comment' ? await uncertainDelivery('comment') : undefined;
    const a = recovered?.a ?? (await start());
    await a.status('a', { agent_state: 'working' });
    await invoke('a');
    await call('a', 'end_turn', report);
    const earlier = Date.now();
    await waitFor(() => Date.now() > earlier);
    if (recovered) {
      recovered.writeReceipt(Date.now());
      recovered.queue.wake(a.id);
      await recovered.queue.settle();
      expect(recovered.queue.pending(a.id)).toBeUndefined();
    } else if (source === 'terminal input')
      daemon.sessions.ownerTypes(a.terminal.id, 'Run the tests\r');
    else if (source === 'saved prompt')
      expect(await daemon.sessions.sendPrompt(a.id, 'Run the tests', true)).toBe(true);
    else {
      const send = vi.spyOn(geminiInbox, 'sendToGemini').mockResolvedValueOnce(true);
      onTestFinished(() => send.mockRestore());
      expect(await daemon.sessions.gemini.deliver(followUpDelivery())).toBe(true);
    }
    if (source === 'saved prompt' || recovered)
      await hook('a', 'Stop', { fullyIdle: true }, earlier);
    expect(a.session()).toMatchObject({ state: 'working', attention: null, done: null });
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    await a.status('a', { agent_state });
    await stop('a');
    expect(a.session()).toMatchObject({ state: 'idle', attention: null, done: null });
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it('keeps the new report when the parent stays working and end_turn precedes the next status', async () => {
  const a = await start();
  await a.status('a', { agent_state: 'working' });
  await invoke('a');
  await call('a', 'end_turn', { waiting_for: 'answer', question: 'Continue?' });
  daemon.sessions.ownerTypes(a.terminal.id, 'Run the tests\r');
  await call('a', 'end_turn', completionReport);
  await a.status('a', { agent_state: 'working' });
  await stop('a');
  expect(a.session()).toMatchObject({
    state: 'idle',
    attention: null,
    done: { summary: 'Finished' },
  });
});

it.each(finalReports)(
  'drops the old $report.waiting_for report when only a subagent runs after input to a working parent',
  async ({ report }) => {
    const a = await start();
    await a.status('a', { agent_state: 'working' });
    await invoke('a');
    await call('a', 'end_turn', report);
    daemon.sessions.ownerTypes(a.terminal.id, 'Run the tests\r');
    await a.status('a', { subagents: [{ status: 'running' }] });
    expect(a.session().state).toBe('working');
    expect((await daemon.sessions.restartStatus()).safe).toBe(false);
    await stop('a');
    expect(a.session()).toMatchObject({
      state: 'idle',
      attention: null,
      attentionOptions: null,
      done: null,
    });
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it('rejects an idle refresh started before an unconfirmed Gemini send returned', async () => {
  const a = await start();
  await a.status('a');
  const result = Promise.withResolvers<boolean>();
  const send = vi.spyOn(geminiInbox, 'sendToGemini').mockReturnValueOnce(result.promise);
  onTestFinished(() => send.mockRestore());
  const delivery = daemon.sessions.gemini.deliver(followUpDelivery());
  await delayRefresh(
    () => a.status('a'),
    async () => {
      result.resolve(false);
      expect(await delivery).toBe(false);
    },
  );
  expect((await daemon.sessions.restartStatus()).safe).toBe(false);
  await a.status('a');
  expect((await daemon.sessions.restartStatus()).safe).toBe(true);
});

it.each(['idle status', 'final Stop', 'receipt'])(
  'blocks restart after an unconfirmed Gemini send until a matching %s arrives',
  async (next) => {
    const a = await start();
    await a.status('a');
    const { gemini, geminiMessages: queue } = daemon.sessions;
    const safe = async () => (await daemon.sessions.restartStatus()).safe;
    const support = vi.spyOn(geminiInbox, 'supportsGeminiMessages').mockReturnValue(true);
    let receiptAt: number;
    const send = vi.spyOn(geminiInbox, 'sendToGemini').mockImplementationOnce(async () => {
      receiptAt = Date.now();
      if (next === 'receipt') await a.status('a');
      return false;
    });
    onTestFinished(() => {
      send.mockRestore();
      support.mockRestore();
    });
    const before = Date.now();
    await waitFor(() => Date.now() > before);
    expect(
      daemon.sessions.sendToAgent(a.id, 'Run the tests', {
        label: { from: 'owner', purpose: 'comment' },
      }),
    ).toBe(true);
    await queue.settle();
    expect(queue.pending(a.id)?.state).toBe('uncertain');
    expect(await safe()).toBe(false);
    expect(gemini.stopCheck(a.id)()).toBeUndefined();
    expect(gemini.idleForReplyRecovery(a.session())).toBe(false);
    if (next === 'idle status') {
      await a.status('fork');
      expect(await safe()).toBe(false);
      await a.status('a', { agent_state: 'unknown' });
      expect(await safe()).toBe(false);
      await a.status('a');
      expect(gemini.stopCheck(a.id)()?.agentState).toBe('idle');
    } else if (next === 'final Stop') {
      await hook('a', 'Stop', { fullyIdle: true }, before);
      expect(await safe()).toBe(false);
      await stop('a');
    } else {
      const [{ text, transcriptPath }] = send.mock.calls[0]!;
      writeGeminiTurns(transcriptPath, [
        {
          type: 'USER_INPUT',
          source: 'USER_EXPLICIT',
          content: '<USER_REQUEST>\n' + text + '\n</USER_REQUEST>',
          at: receiptAt!,
        },
      ]);
      queue.wake(a.id);
      await queue.settle();
      expect(queue.pending(a.id)).toBeUndefined();
      await a.status('a');
      expect(await safe()).toBe(false);
      await a.status('a', { agent_state: 'working' });
      await stop('a');
    }
    expect(await safe()).toBe(true);
  },
);

it.each(finalReports)(
  'drops the old $report.waiting_for report when Stop follows input to a working parent directly',
  async ({ report }) => {
    const a = await start();
    await a.status('a', { agent_state: 'working' });
    await invoke('a');
    await call('a', 'end_turn', report);
    daemon.sessions.ownerTypes(a.terminal.id, 'Run the tests\r');
    await stop('a');
    expect(a.session()).toMatchObject({
      state: 'idle',
      attention: null,
      attentionOptions: null,
      waitingSince: null,
      done: null,
    });
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  },
);

it.each([
  'live',
  'recovered',
  'recovered with a later sender start',
  'recovered after another idle report',
  'canceled during shutdown',
  'finished during shutdown',
])('orders an undated Gemini receipt against idle in the same millisecond (%s)', async (timing) => {
  const a = await start();
  const { gemini, geminiMessages: queue } = daemon.sessions;
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
  const support = vi.spyOn(geminiInbox, 'supportsGeminiMessages').mockReturnValue(true);
  const recovered = timing.startsWith('recovered');
  if (timing === 'recovered with a later sender start') {
    const deliver = gemini.deliver.bind(gemini);
    const delayed = vi.spyOn(gemini, 'deliver').mockImplementationOnce((input) => {
      clock.mockReturnValue(Date.now() + 1);
      return deliver(input);
    });
    onTestFinished(() => delayed.mockRestore());
  }
  const send = vi.spyOn(geminiInbox, 'sendToGemini').mockImplementationOnce(async (input) => {
    if (recovered) return false;
    if (timing === 'canceled during shutdown')
      await stop('a', { terminationReason: 'USER_CANCELED', fullyIdle: undefined });
    if (timing === 'finished during shutdown') await stop('a');
    input.onAccepted?.(Number.NaN);
    return true;
  });
  onTestFinished(() => {
    send.mockRestore();
    support.mockRestore();
    clock.mockRestore();
  });
  await a.status('a');
  expect(
    daemon.sessions.sendToAgent(a.id, 'Run the tests', {
      label: { from: 'owner', purpose: 'comment' },
    }),
  ).toBe(true);
  await queue.settle();
  if (recovered) {
    expect(queue.pending(a.id)?.state).toBe('uncertain');
    if (timing === 'recovered after another idle report') await a.status('a');
    const [{ text, transcriptPath }] = send.mock.calls[0]!;
    writeFileSync(
      transcriptPath,
      JSON.stringify({
        type: 'USER_INPUT',
        source: 'USER_EXPLICIT',
        status: 'DONE',
        content: '<USER_REQUEST>\n' + text + '\n</USER_REQUEST>',
      }) + '\n',
    );
    queue.wake(a.id);
    await queue.settle();
  }
  expect(queue.pending(a.id)).toBeUndefined();
  const pending =
    timing === 'live' || (recovered && timing !== 'recovered after another idle report');
  expect((await daemon.sessions.restartStatus()).safe).toBe(!pending);
  await a.status('a');
  expect(gemini.stopCheck(a.id)()?.agentState).toBe(pending ? undefined : 'idle');
  expect(gemini.idleForReplyRecovery(a.session())).toBe(!pending);
  if (pending) {
    await call('a', 'end_turn', completionReport);
    await stop('a');
    expect(a.session().done?.summary).toBe('Finished');
    expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  }
});

it.each([
  { before: 'working', during: 'none', pending: true },
  { before: 'idle then working', during: 'none', pending: true },
  { before: 'invocation', during: 'none', pending: true },
  { before: 'final Stop', during: 'none', pending: true },
  { before: 'cancellation', during: 'none', pending: true },
  { before: 'idle', during: 'working', pending: false },
  { before: 'unknown', during: 'working', pending: false },
  { before: 'idle', during: 'invocation', pending: false },
  { before: 'working', during: 'final Stop', pending: false },
  { before: 'working', during: 'cancellation', pending: false },
])(
  'orders an undated send and a turn in the same millisecond (initial $before, during send $during)',
  async ({ before, during, pending }) => {
    const a = await start();
    const { gemini } = daemon.sessions;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    const working = () => a.status('a', { agent_state: 'working' });
    const startsDuringSend = during === 'working' || during === 'invocation';
    const send = vi.spyOn(geminiInbox, 'sendToGemini').mockImplementationOnce(async (input) => {
      if (startsDuringSend) {
        if (during === 'invocation') await invoke('a');
        else await working();
        await call('a', 'end_turn', completionReport);
      }
      if (during === 'final Stop') await stop('a', { continuationActive: true });
      if (during === 'cancellation') await stop('a', { terminationReason: 'USER_CANCELED' });
      input.onAccepted?.(Number.NaN);
      return true;
    });
    onTestFinished(() => {
      send.mockRestore();
      clock.mockRestore();
    });
    if (before !== 'working')
      await a.status('a', { agent_state: before === 'unknown' ? 'unknown' : 'idle' });
    if (before === 'working' || before === 'idle then working') await working();
    if (before === 'invocation') await invoke('a');
    if (before === 'final Stop') await stop('a');
    if (before === 'cancellation')
      await stop('a', { terminationReason: 'USER_CANCELED', fullyIdle: false });
    expect(await gemini.deliver(followUpDelivery())).toBe(true);
    await a.status('a');
    expect((await daemon.sessions.restartStatus()).safe).toBe(!pending);
    expect(gemini.stopCheck(a.id)()?.agentState).toBe(pending ? undefined : 'idle');
    expect(gemini.idleForReplyRecovery(a.session())).toBe(!pending);
    if (pending) await call('a', 'end_turn', completionReport);
    if (pending || startsDuringSend) {
      await stop('a');
      expect(a.session().done?.summary).toBe('Finished');
      expect((await daemon.sessions.restartStatus()).safe).toBe(true);
    }
  },
);

it('keeps the turn canceled when a retry finds an earlier receipt tied with cancellation', async () => {
  const a = await start();
  const { gemini } = daemon.sessions;
  const delivery = followUpDelivery();
  const at = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(at);
  const send = vi
    .spyOn(geminiInbox, 'sendToGemini')
    .mockResolvedValueOnce(false)
    .mockImplementationOnce(async (input) => {
      input.onAccepted?.(at);
      return true;
    });
  onTestFinished(() => {
    send.mockRestore();
    clock.mockRestore();
  });
  await a.status('a');
  expect(await gemini.deliver(delivery)).toBe(false);
  await stop('a', { terminationReason: 'USER_CANCELED' });
  clock.mockReturnValue(at + 1);
  expect(await gemini.deliver(delivery)).toBe(true);
  await a.status('a');
  expect((await daemon.sessions.restartStatus()).safe).toBe(true);
  await expect(call('a', 'end_turn', completionReport)).rejects.toMatchObject({ code: 'invalid' });
});
