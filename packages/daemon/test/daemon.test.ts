import { execFileSync, execSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { connect, createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_AGENTS,
  geminiSignInHint,
  PROJECT_CHANGED_NOTE,
  PROJECT_RULE,
  type Config,
  type Notifications,
  type RpcClient,
  type SessionAlert,
} from '@sessionhub/protocol';
import { connectToDaemon, requireProof, resolvePaths, type Paths } from '@sessionhub/protocol/node';
import { claudePreparer } from '../src/agents/claude-trust.ts';
import { messageRule } from '../src/agents/message-label.ts';
import { PROJECT_LAUNCH_RULE } from '../src/agents/project-skill.ts';
import { Daemon, FIRST_SNAPSHOT_WAIT_MS, type DaemonOptions } from '../src/daemon.ts';
import * as gitCommands from '../src/git/git.ts';
import { HostRegistry } from '../src/hosts/registry.ts';
import { readProcesses } from '../src/pty/background-commands.ts';
import * as sessionPrograms from '../src/pty/session-programs.ts';
import type { TerminalHost } from '../src/pty/terminal-host.ts';
import { ciDelivery } from '../src/review/ci-sender.ts';
import * as worktreeFiles from '../src/worktrees/copy-ignored-files.ts';
import * as folderUse from '../src/worktrees/folders-in-use.ts';
import { MARKER_FILE } from '../src/worktrees/hooks.ts';
import { readMainCheckout } from '../src/worktrees/main-checkout-watch.ts';
import * as sessionWorktrees from '../src/worktrees/session-worktree.ts';
import { windowsProcesses } from '@sessionhub/protocol/windows';
import { slashed, windowsLacks } from '../../../test/platform.ts';
import { waitTimeout } from '../../../test/timeouts.ts';
import { gitTestEnv } from '../src/worktrees/test-repo.ts';
import { FakeCodeHost, prRead } from './fake-code-host.ts';
import { withFirstOnPath, writeProgram } from './fake-program.ts';
import {
  fakeAgent,
  fakeAgentCommand,
  fakeCodex,
  isAlive,
  oneLine,
  sessionRecord,
} from './helpers.ts';
import { fakeClaude, waitFor, waitForAgentArgs } from './review-daemon.ts';
import { START_REPORT_MS, SUBMIT_DELAY_MS } from '../src/sessions/session-service.ts';

/** Waits while the daemon reads the files of the session at the start of a turn. */
const snapshotTime = () =>
  new Promise((done) => setTimeout(done, process.platform === 'win32' ? 1500 : 300));

function gitRepo(dir: string): void {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  writeFileSync(join(dir, 'restore.go'), 'package app\n\nfunc restore() {\n\treturn\n}\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
}

/** A connection to the daemon without the client, for a test that writes the frames itself. */
async function connectRaw({ socket, socketKey }: Paths): Promise<Socket> {
  const connection = connect(socket);
  await new Promise((resolve) => connection.once('connect', resolve));
  if (socketKey !== null) await requireProof(connection, socketKey);
  return connection;
}

describe('daemon over its socket', () => {
  let home: string;
  let repo: string;
  let paths: Paths;
  let daemon: Daemon;
  let client: RpcClient;

  // The variables that a Claude Code session and Electron leave behind when the
  // daemon starts from inside them.
  const daemonEnv = () => ({
    PATH: process.env.PATH,
    HOME: home,
    TMPDIR: process.env.TMPDIR,
    SHELL: '/bin/sh',
    CLAUDECODE: '1',
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    CLAUDE_CODE_SSE_PORT: '4000',
    ELECTRON_RUN_AS_NODE: '1',
    // An owner setting that Claude Code reads, not one that it sets.
    CLAUDE_CODE_USE_BEDROCK: '1',
  });

  const startDaemon = async (options: Partial<DaemonOptions> = {}) => {
    daemon = new Daemon({ paths, env: daemonEnv(), pollHosts: false, ...options });
    await daemon.start();
    client = await connectToDaemon(paths, 2000);
  };

  const restartDaemon = async (
    beforeStart: () => void = () => {},
    options: Partial<DaemonOptions> = {},
  ) => {
    client.close();
    await daemon.stop();
    beforeStart();
    await startDaemon(options);
  };

  const hookEvent = (event: string, payload: Record<string, unknown>, patch = {}) => ({
    agent: 'claude',
    event,
    payload,
    sessionEnv: null,
    configDir: null,
    ancestors: [],
    at: Date.now(),
    ...patch,
  });

  /**
   * The ancestors of a hook that the agent of the session ran through `sh`. The agent is the
   * child of the shell of the agent terminal, on Windows below more than one `bash`.
   */
  const agentChain = (sessionId: string) => {
    const processes =
      process.platform === 'win32'
        ? windowsProcesses()
        : execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' })
            .split('\n')
            .map((line) => line.trim().split(/\s+/).map(Number))
            .map(([pid, ppid]) => ({ pid: pid!, ppid: ppid! }));
    const chain = [daemon.sessions.agentShellPid(sessionId)!];
    for (let child; (child = processes.find(({ ppid }) => ppid === chain[0]));)
      chain.unshift(child.pid);
    const shells = chain.slice(1).map(() => 'bash');
    return { ancestors: [900, ...chain], ancestorNames: ['sh', 'node', ...shells] };
  };

  /** Starts a session and waits until its agent runs. */
  const startSession = async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    await waitFor(() => daemon.host.buffer(terminal!.id).includes('fake agent ready'));
    // Without this read, macOS answers agentRunning from a timer that ticks once a second.
    await daemon.sessions.refreshAgents();
    await waitFor(() => daemon.sessions.agentRunning(session.id));
    return { session, terminal: terminal! };
  };

  const setConfig = async (patch: Partial<Config>) => {
    const config = await client.request('config.get', {});
    await client.request('config.set', { config: { ...config, ...patch } });
  };

  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), 'sessionhub-daemon-'));
    // The daemon stores the real path of a session folder, and tmpdir is a symlink
    // on macOS. home keeps its short path, so the socket path stays under the limit.
    mkdirSync(join(home, 'repo'));
    repo = realpathSync(join(home, 'repo'));
    gitRepo(repo);
    paths = resolvePaths({ HOME: home, SESSIONHUB_RUNTIME_DIR: join(home, 'run') });
    mkdirSync(paths.configDir, { recursive: true });
    writeFileSync(
      paths.config,
      JSON.stringify({
        agents: { fake: { command: fakeAgentCommand, resume: null } },
        defaultAgent: 'fake',
        hosts: { github: { enabled: false } },
        // The tests of session worktrees turn it on.
        worktrees: { startSessionsInWorktree: false },
      }),
    );
    await startDaemon();
  });

  afterEach(async () => {
    client.close();
    await daemon.stop();
  });

  it('alerts the desktop when a turn ends with a question even without a code host', async () => {
    const { session } = await startSession();
    const alerts: SessionAlert[] = [];
    client.on('session.alert', (alert) => alerts.push(alert));
    const env = { sessionEnv: session.id };
    await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Ship' }, env));
    await client.request('mcp.call', {
      caller: { ...env, parentPid: 0 },
      tool: 'end_turn',
      args: { waiting_for: 'answer', question: 'Which branch?' },
    });
    await client.request('hooks.event', hookEvent('Stop', { stop_hook_active: true }, env));
    const [waiting] = await client.request('sessions.list', {});
    expect(waiting).toMatchObject({ state: 'needs_you', attention: 'Which branch?' });
    await vi.waitFor(() =>
      expect(alerts).toEqual([
        {
          sessionId: session.id,
          title: expect.stringContaining(waiting!.title),
          body: 'Which branch?',
        },
      ]),
    );
  });

  it('keeps command arguments out of permission alerts and sends one per pending call', async () => {
    const { session } = await startSession();
    const alerts: SessionAlert[] = [];
    client.on('session.alert', (alert) => alerts.push(alert));
    const env = { sessionEnv: session.id };
    const request = (id: string) =>
      client.request(
        'hooks.event',
        hookEvent(
          'PermissionRequest',
          {
            tool_name: 'Bash',
            tool_use_id: id,
            tool_input: { command: 'print private-value' },
          },
          env,
        ),
      );
    await request('one');
    await vi.waitFor(() => expect(alerts).toHaveLength(1));
    expect(alerts[0]!.body).toMatch(/permission/i);
    expect(JSON.stringify(alerts)).not.toContain('private-value');
    await client.request(
      'hooks.event',
      hookEvent(
        'Notification',
        {
          notification_type: 'permission_prompt',
          tool_use_id: 'one',
          message: 'Please grant permission',
        },
        env,
      ),
    );
    await client.request('sessions.list', {});
    expect(alerts).toHaveLength(1);
    await request('two');
    await request('three');
    await vi.waitFor(() => expect(alerts).toHaveLength(3));
    await client.request('hooks.event', hookEvent('PostToolUse', { tool_use_id: 'three' }, env));
    await client.request('sessions.list', {});
    expect(alerts).toHaveLength(3);
    daemon.claude.recordPermissionAnswer(daemon.sessions.get(session.id), true);
    await client.request('hooks.event', hookEvent('PostToolUse', { tool_use_id: 'two' }, env));
    await client.request('sessions.list', {});
    expect(JSON.stringify(alerts)).not.toContain('private-value');
    expect(alerts).toHaveLength(3);
  });

  it.each([true, false])(
    'alerts for both permissions in one tick (tool IDs: %s)',
    async (identified) => {
      const { session } = await startSession();
      const alerts: SessionAlert[] = [];
      client.on('session.alert', (alert) => alerts.push(alert));
      const at = Date.now();
      for (const index of [0, 1]) {
        daemon.claude.handle(
          hookEvent(
            'PermissionRequest',
            { tool_name: 'Edit', tool_use_id: identified ? String(index) : undefined },
            { sessionEnv: session.id, at: at + index },
          ),
        );
      }
      await vi.waitFor(() => expect(alerts).toHaveLength(2));
    },
  );

  it.each([
    { events: ['PreToolUse', 'PermissionRequest', 'PreToolUse', 'PermissionRequest'] },
    { events: ['PreToolUse', 'PreToolUse', 'PermissionRequest', 'PermissionRequest'] },
  ])('alerts for both anonymous questions once with $events', async ({ events }) => {
    const { session } = await startSession();
    const alerts: SessionAlert[] = [];
    client.on('session.alert', (alert) => alerts.push(alert));
    const question = { tool_name: 'AskUserQuestion' };
    let at = Date.now();
    for (const event of events) {
      daemon.claude.handle(hookEvent(event, question, { sessionEnv: session.id, at: at++ }));
    }
    await vi.waitFor(() => expect(alerts).toHaveLength(2));
  });

  it('keeps the text of each dialog when two arrive in one tick', async () => {
    const { session } = await startSession();
    const prompts: string[] = [];
    client.on('session.alert', ({ body }) => prompts.push(body));
    for (const message of ['Choose setup', 'Choose scope']) {
      daemon.claude.handle(
        hookEvent(
          'Notification',
          { notification_type: 'elicitation_dialog', message },
          { sessionEnv: session.id },
        ),
      );
    }
    await vi.waitFor(() => expect(prompts).toEqual(['Choose setup', 'Choose scope']));
  });

  it('keeps the original question alert when a permission temporarily covers it', async () => {
    const { session } = await startSession();
    const prompts: string[] = [];
    client.on('session.alert', ({ body }) => prompts.push(body));
    const env = { sessionEnv: session.id };
    const question = {
      tool_name: 'AskUserQuestion',
      tool_use_id: 'question',
      tool_input: { questions: [{ question: 'Where next?' }] },
    };
    const edit = { tool_name: 'Edit', tool_use_id: 'edit' };
    await client.request('hooks.event', hookEvent('PreToolUse', question, env));
    await vi.waitFor(() => expect(prompts).toHaveLength(1));
    await client.request('hooks.event', hookEvent('PermissionRequest', edit, env));
    await vi.waitFor(() => expect(prompts).toHaveLength(2));
    await client.request('hooks.event', hookEvent('PostToolUse', edit, env));
    await client.request('sessions.list', {});
    expect(prompts).toEqual([
      expect.stringContaining('Where next?'),
      expect.stringMatching(/permission/i),
    ]);
  });

  it('ends a permission request that the owner allows in the terminal while the command runs', async () => {
    const { session } = await startSession();
    const env = { sessionEnv: session.id };
    const transcript = join(mkdtempSync(join(tmpdir(), 'transcript-')), 'session.jsonl');
    writeFileSync(transcript, '');
    const request = { tool_name: 'Bash', tool_input: { command: 'sleep 60' } };
    const call = { ...request, tool_use_id: 'sleep', transcript_path: transcript };
    await client.request('hooks.event', hookEvent('PreToolUse', call, env));
    await client.request('hooks.event', hookEvent('PermissionRequest', request, env));
    expect(daemon.sessions.get(session.id).state).toBe('needs_you');
    writeFileSync(transcript, '{"type":"call-started","toolUseId":"sleep"}\n');
    await vi.waitFor(
      () =>
        expect(daemon.sessions.get(session.id)).toMatchObject({
          state: 'working',
          attention: null,
        }),
      { timeout: 5000 },
    );
  });

  it('does not alert for a question when a reminder keeps the agent working', async () => {
    const { session } = await startSession();
    const prompts: string[] = [];
    client.on('session.alert', ({ body }) => prompts.push(body));
    const env = { sessionEnv: session.id };
    await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Ship' }, env));
    await client.request('mcp.call', {
      caller: { ...env, parentPid: 0 },
      tool: 'end_turn',
      args: { waiting_for: 'answer', question: 'Which branch?' },
    });
    const check = Promise.withResolvers<string>();
    vi.spyOn(daemon['checkoutWatch'], 'check').mockReturnValueOnce(check.promise);
    const answer = client.request('hooks.event', hookEvent('Stop', {}, env));
    await waitFor(() => daemon.sessions.get(session.id).state === 'needs_you');
    daemon.notifier.emit('changed', { topic: 'sessions', sessionId: null });
    check.resolve('The main checkout changed.');
    expect((await answer)?.stdout).toContain('block');
    expect(prompts).toEqual([]);
  });

  it('alerts once per prompt and again after the session resumes, leaving reviews to Git', async () => {
    const { session } = await startSession();
    const prompts: string[] = [];
    client.on('session.alert', ({ body }) => prompts.push(body));
    const change = async (patch: Partial<ReturnType<typeof sessionRecord>>) => {
      daemon.store.updateSession(session.id, patch);
      daemon.notifier.emit('changed', { topic: 'sessions', sessionId: null });
      await client.request('sessions.list', {});
    };
    await change({ state: 'needs_you', attentionKind: 'review', attention: 'New comment' });
    await change({ attentionKind: 'overdue', attention: 'Waited an hour' });
    await change({ title: 'Renamed' });
    await change({ attentionKind: 'question', attention: 'Push?' });
    await change({ state: 'working', attention: null });
    await change({ state: 'needs_you', attentionKind: 'question', attention: 'Push?' });
    expect(prompts).toEqual(['Waited an hour', 'Push?', 'Push?']);
  });

  it('does not replay a prompt that arrived with notifications disabled', async () => {
    const { session } = await startSession();
    const { reviews } = await client.request('config.get', {});
    const prompts: string[] = [];
    client.on('session.alert', ({ body }) => prompts.push(body));
    await setConfig({
      reviews: { ...reviews, notifications: { ...reviews.notifications, enabled: false } },
    });
    daemon.store.updateSession(session.id, { state: 'needs_you', attention: 'Continue?' });
    daemon.notifier.emit('changed', { topic: 'sessions', sessionId: null });
    await setConfig({ reviews });
    daemon.notifier.emit('changed', { topic: 'sessions', sessionId: null });
    await client.request('sessions.list', {});
    expect(prompts).toEqual([]);
  });

  it('does not repeat an alert when a pending permission is redisplayed', async () => {
    const { session } = await startSession();
    const alerts: SessionAlert[] = [];
    client.on('session.alert', (alert) => alerts.push(alert));
    const tool = { tool_name: 'Edit', tool_use_id: 'edit' };
    const hook = (event: string) =>
      client.request('hooks.event', hookEvent(event, tool, { sessionEnv: session.id }));
    await hook('PermissionRequest');
    await vi.waitFor(() => expect(alerts).toHaveLength(1));
    await hook('PermissionRequest');
    await client.request('sessions.list', {});
    expect(alerts).toHaveLength(1);
    await hook('PostToolUse');
    await hook('PermissionRequest');
    await vi.waitFor(() => expect(alerts).toHaveLength(2));
  });

  it('does not replay an outside permission reminder after a daemon restart', async () => {
    const alerts: SessionAlert[] = [];
    const listen = () => client.on('session.alert', (alert) => alerts.push(alert));
    listen();
    const tool = { session_id: 'outside', cwd: repo, tool_name: 'Edit', tool_use_id: 'edit' };
    const reminder = () =>
      client.request(
        'hooks.event',
        hookEvent('Notification', {
          ...tool,
          notification_type: 'permission_prompt',
          message: 'Allow editing?',
        }),
      );
    await client.request('hooks.event', hookEvent('PermissionRequest', tool));
    await vi.waitFor(() => expect(alerts).toHaveLength(1));
    await reminder();
    await restartDaemon();
    listen();
    await reminder();
    await client.request('sessions.list', {});
    expect(alerts).toHaveLength(1);
    await client.request(
      'hooks.event',
      hookEvent('PermissionRequest', { ...tool, tool_use_id: 'other' }),
    );
    await vi.waitFor(() => expect(alerts).toHaveLength(2));
  });

  it('alerts once for a redisplayed question and again for changed text or a new call', async () => {
    const { session } = await startSession();
    const alerts: SessionAlert[] = [];
    client.on('session.alert', (alert) => alerts.push(alert));
    const ask = (event: string, id: string, question: string) =>
      client.request(
        'hooks.event',
        hookEvent(
          event,
          {
            tool_name: 'AskUserQuestion',
            tool_use_id: id,
            tool_input: { questions: [{ question }] },
          },
          { sessionEnv: session.id },
        ),
      );
    await ask('PreToolUse', 'first', 'Deploy?');
    await vi.waitFor(() => expect(alerts).toHaveLength(1));
    await ask('PermissionRequest', 'first', 'Deploy?');
    await ask('PermissionRequest', 'first', 'Deploy?');
    await client.request('sessions.list', {});
    expect(alerts).toHaveLength(1);
    await ask('PermissionRequest', 'first', 'Retry?');
    await ask('PermissionRequest', 'second', 'Retry?');
    await vi.waitFor(() =>
      expect(alerts.map(({ body }) => body)).toEqual([
        'Asks: Deploy?',
        'Asks: Retry?',
        'Asks: Retry?',
      ]),
    );
  });

  it.each([false, true])(
    'alerts with the revised question when the hooks differ (first alert delivered: %s)',
    async (delivered) => {
      const { session } = await startSession();
      const prompts: string[] = [];
      client.on('session.alert', ({ body }) => prompts.push(body));
      const ask = (event: string, question: string) =>
        daemon.claude.handle(
          hookEvent(
            event,
            {
              tool_name: 'AskUserQuestion',
              tool_use_id: 'first',
              tool_input: { questions: [{ question }] },
            },
            { sessionEnv: session.id },
          ),
        );
      ask('PreToolUse', 'Deploy?');
      if (delivered) await vi.waitFor(() => expect(prompts).toEqual(['Asks: Deploy?']));
      ask('PermissionRequest', 'Retry?');
      const expected = delivered ? ['Asks: Deploy?', 'Asks: Retry?'] : ['Asks: Retry?'];
      await vi.waitFor(() => expect(prompts).toEqual(expected));
      ask('PermissionRequest', 'Retry?');
      await client.request('sessions.list', {});
      expect(prompts).toEqual(expected);
    },
  );

  it('replays a large terminal through the socket and releases a cancelled snapshot', async () => {
    const terminalId = 'scrollback';
    daemon.host.spawn({
      id: terminalId,
      shell: process.execPath,
      args: ['-e', 'process.stdout.write("abc12345".repeat(40000)+"done"); process.stdin.resume()'],
      env: { PATH: process.env.PATH ?? '' },
      cwd: repo,
    });
    await waitFor(() => daemon.host.buffer(terminalId).includes('done'));
    const legacy = await client.request('terminals.attach', { terminalId });
    const latest = await client.request('terminals.attach', {
      terminalId,
      latest: true,
      paged: true,
    });
    expect(latest.buffer).toContain('done');
    expect(latest.end).toBe(legacy.end);
    expect(latest.buffer.length).toBeLessThan(legacy.buffer.length / 2);
    expect(latest.replayId).toBeUndefined();
    expect(latest.older).toBeDefined();
    const earlier = await client.request('terminals.older', { terminalId, before: latest.older! });
    expect(earlier.buffer).toContain('abc12345');
    expect(earlier.older).toBeDefined();
    const first = await client.request('terminals.attach', { terminalId, paged: true });
    expect(first.replayId).toBeDefined();
    expect(first.end).toBe(legacy.end);
    let text = first.buffer;
    let id = first.replayId;
    while (id) {
      const page = await client.request('terminals.replay', { terminalId, replayId: id });
      expect(page.buffer.length).toBeLessThanOrEqual(96 * 1024);
      text += page.buffer;
      id = page.replayId;
    }
    expect(text).toBe(legacy.buffer);
    const next = await client.request('terminals.attach', { terminalId, paged: true });
    const request = { terminalId, replayId: next.replayId! };
    await client.request('terminals.replay', { ...request, cancel: true });
    await expect(client.request('terminals.replay', request)).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it('delivers only current input after a shell restarts under the same ID', async () => {
    const terminalId = 'restart';
    const start = () => {
      daemon.host.spawn({
        id: terminalId,
        shell: process.execPath,
        args: ['-e', 'process.stdin.resume()'],
        env: { PATH: process.env.PATH ?? '' },
        cwd: repo,
      });
      return client.request('terminals.attach', { terminalId });
    };
    const previous = await start();
    const current = await start();
    const write = vi.spyOn(daemon.host, 'write');
    await client.request('terminals.write', {
      terminalId,
      data: '\x1b[5;1R',
      parsed: { generation: previous.generation!, end: previous.end! },
    });
    await client.request('terminals.write', {
      terminalId,
      data: 'current',
      parsed: { generation: current.generation!, end: current.end! },
    });
    expect(write.mock.calls).toEqual([[terminalId, 'current']]);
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
    // The client listens before it attaches, as the app does. The first output can come
    // before the attach reply is handled, and a listener added after it would miss that output.
    const events: Notifications['terminal.data'][] = [];
    client.on('terminal.data', (event) => {
      if (event.terminalId === terminal!.id) events.push(event);
    });
    const attached = await client.request('terminals.attach', { terminalId: terminal!.id });
    const output = () => attached.buffer + events.map(({ data }) => data).join('');
    await waitFor(() => output().includes('fake agent ready'));

    await client.request('terminals.write', { terminalId: terminal!.id, data: 'hello\r' });
    await waitFor(() => output().includes('got: hello'));
    // Each output starts where the buffer and the outputs before it end.
    let position = attached.end;
    expect(attached.generation).toBeTypeOf('number');
    for (const { data, start, generation } of events) {
      expect(generation).toBe(attached.generation);
      expect(start).toBe(position);
      position = start! + data.length;
    }
  });

  it('shows a waiting session with a failed check as needing the owner in the list and the overview', async () => {
    client.close();
    await daemon.stop();
    await startDaemon({ hosts: new HostRegistry([new FakeCodeHost()]) });
    const { session } = await startSession();
    const oid = '3f2a9c1d0e';
    const check = { __typename: 'CheckRun', name: 'lint', status: 'COMPLETED' };
    const nodes = [{ ...check, conclusion: 'FAILURE', detailsUrl: null, databaseId: 1 }];
    const read = prRead({
      headRefOid: oid,
      commits: { nodes: [{ commit: { oid, statusCheckRollup: { contexts: { nodes } } } }] },
    } as never);
    const url = 'https://github.com/acme/widgets/pull/5';
    daemon.store.addArtifact(session.id, { kind: 'pr', title: '#5', url });
    daemon.store.saveHostItem('github:acme/widgets#5', {
      ...read,
      fetchedAt: Date.now(),
      final: false,
    });
    const wait = { state: 'waiting', attention: 'a review', waitingSince: 1 } as const;
    daemon.store.updateSession(session.id, wait);
    const shown = { state: 'needs_you', attention: 'widgets #5: lint failed' };
    expect(await client.request('sessions.list', {})).toMatchObject([shown]);
    const overview = await client.request('overview.get', { sessionId: session.id });
    expect(overview.session).toMatchObject(shown);
    // The restart check still sees the wait that a restart would cut off.
    expect((await client.request('restart.status', {})).midTurn).toMatchObject([wait]);
  });

  it('keeps the current question and latest message in the overview without sending activity', async () => {
    const sessionId = 'parent';
    const attention = 'Continue?';
    daemon.store.insertSession(
      sessionRecord({ id: sessionId, state: 'needs_you', attentionKind: 'question', attention }),
    );
    daemon.store.insertSession(sessionRecord({ id: 'child', parentId: sessionId }));
    daemon.store.addActivity(sessionId, attention, 'attention', 3);
    daemon.store.addActivity(sessionId, attention, 'attention', 4);
    daemon.store.addOwnerMessage(sessionId, 'older message', 5);
    const [message] = daemon.store.activityOf([sessionId]);
    for (let i = 0; i < 50; i++) daemon.store.addActivity(sessionId, 'event', 'info', 6);
    daemon.store.addOwnerMessage('child', 'to the child', 7);
    daemon.store.addActivity('child', attention, 'attention', 8);

    const overview = await client.request('overview.get', { sessionId, pagedActivity: true });
    expect(overview).toMatchObject({
      activity: [],
      activitySummary: {
        attentionAt: 4,
        latestOwnerMessageId: message!.id,
        ownerMessageMaxId: message!.id,
      },
    });
    const all = await client.request('activity.list', { sessionId, filter: 'all' });
    expect(all.entries).toHaveLength(50);
    expect(all.entries[0]!.sessionId).toBe('child');
    const { at, id } = all.entries.at(-1)!;
    const older = await client.request('activity.list', {
      sessionId,
      filter: 'all',
      before: { at, id },
    });
    expect(older.entries).toContainEqual(message);
    expect(await client.request('activity.list', { sessionId, filter: 'mine' })).toEqual({
      entries: [message],
      hasOlder: false,
      ownerMessageMaxId: message!.id,
    });
    const legacy = await client.request('overview.get', { sessionId });
    expect(legacy.activity).toContainEqual(message);
    expect(legacy.activitySummary).toBeUndefined();
  });

  it('locates files of the session from the folder of a terminal', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    expect(
      await client.request('files.locate', {
        terminalId: terminal!.id,
        paths: ['restore.go:3', 'restore.go', 'missing.go'],
      }),
    ).toEqual([null, { root: repo, path: 'restore.go' }, null]);
    await expect(
      client.request('files.locate', { terminalId: 'no-such-terminal', paths: ['restore.go'] }),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('reads a temporary Markdown copy only by its session and artifact id', async () => {
    const { id: sessionId } = await client.request('sessions.create', { cwd: repo });
    const file = join(home, 'proposal.md');
    writeFileSync(file, '# Proposal');
    await client.request(
      'hooks.event',
      hookEvent(
        'PostToolUse',
        { tool_name: 'Write', tool_input: { file_path: file } },
        { sessionEnv: sessionId },
      ),
    );
    const { artifacts } = await client.request('overview.get', { sessionId });
    const { id } = artifacts.find((a) => a.savedCopy)!;
    rmSync(file);
    const linked = process.platform === 'win32' ? file.toUpperCase().replaceAll('\\', '/') : file;
    await client.request('mcp.call', {
      caller: { sessionEnv: sessionId, parentPid: 0 },
      tool: 'report_status',
      args: {
        summary: 'Ready',
        phases: [{ title: 'Proposal', state: 'done', links: [linked, join(repo, 'proposal.md')] }],
      },
    });
    const overview = await client.request('overview.get', { sessionId });
    expect(overview.status?.phases[0]?.links).toEqual([
      { kind: 'artifact', artifactId: id },
      { kind: 'file', path: join(repo, 'proposal.md') },
    ]);
    expect(await client.request('artifacts.readCopy', { sessionId, id })).toEqual({
      content: '# Proposal',
    });
    await expect(client.request('artifacts.readCopy', { sessionId: 'other', id })).rejects.toThrow(
      'No saved copy',
    );
  });

  it('locates artifact paths from the session without a terminal id', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    expect(
      await client.request('files.locate', {
        sessionId: session.id,
        paths: [join(repo, 'restore.go'), join(home, 'outside.txt')],
      }),
    ).toEqual([{ root: repo, path: 'restore.go' }, null]);
  });

  it('locates a relative path from the repository root of a session in a subfolder', async () => {
    const cwd = join(repo, 'nested');
    mkdirSync(cwd);
    writeFileSync(join(cwd, 'restore.go'), 'package nested');
    const { id: sessionId } = await client.request('sessions.create', { cwd });
    expect(
      await client.request('files.locate', {
        sessionId,
        paths: ['restore.go', 'nested/restore.go'],
      }),
    ).toEqual([
      { root: repo, path: 'restore.go' },
      { root: repo, path: 'nested/restore.go' },
    ]);
  });

  it('locates and reads a text file outside the folders of the session when asked to', async () => {
    const { id: sessionId } = await client.request('sessions.create', { cwd: repo });
    const notes = join(realpathSync(home), 'notes.md');
    writeFileSync(notes, '# Notes');
    expect(
      await client.request('files.locate', {
        sessionId,
        paths: [notes, join(repo, 'restore.go'), home, join(home, 'gone.md')],
        outside: true,
      }),
    ).toEqual([
      { root: realpathSync(home), path: 'notes.md', outside: true },
      { root: repo, path: 'restore.go' },
      null,
      null,
    ]);
    const read = (path: string) => client.request('files.readOutside', { sessionId, path });
    expect(await read(notes)).toEqual({ content: '# Notes' });
    await expect(read('notes.md')).rejects.toMatchObject({ code: 'invalid' });
    await expect(read(join(home, 'gone.md'))).rejects.toMatchObject({ code: 'not_found' });
    await expect(read(home)).rejects.toMatchObject({ code: 'not_found' });
    writeFileSync(notes, Buffer.from([255]));
    await expect(read(notes)).rejects.toThrow('UTF-8');
  });

  it('gives the folders for a click, with that of the saved copies only for a copy', async () => {
    const { id: sessionId } = await client.request('sessions.create', { cwd: repo });
    const trusted = async (path: string) =>
      new Set(await client.request('files.trustedFolders', { sessionId, path }));
    const { savedCopies } = paths;
    expect(await trusted(join(home, 'chart.png'))).toEqual(new Set([repo]));
    expect(await trusted(join(savedCopies, 's-1'))).toContain(savedCopies);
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

  it('answers the Stop of a turn that changed files without reports with one reminder', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const env = { sessionEnv: session.id };
    await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Fix it' }, env));
    await snapshotTime();
    writeFileSync(join(repo, 'backup.sh'), 'echo backup\n');
    const answer = await client.request('hooks.event', hookEvent('Stop', {}, env));
    const output = JSON.parse(answer!.stdout) as { decision: string; reason: string };
    expect(output.decision).toBe('block');
    expect(output.reason).toContain('backup.sh');
    // The reminder keeps the turn going.
    expect(daemon.sessions.get(session.id).state).toBe('working');
  });

  describe('CI results in hook answers', () => {
    /** A review starts a turn while one check still runs. */
    const reviewDuringCi = async (windows: 'passed' | 'failed' = 'failed') => {
      const host = new FakeCodeHost();
      await restartDaemon(undefined, { hosts: new HostRegistry([host]) });
      const config = await client.request('config.get', {});
      await setConfig({
        agents: { fake: { command: fakeClaude(home), resume: null } },
        hosts: { github: { ...config.hosts.github, enabled: true } },
        reviews: { ...config.reviews, autoFix: true },
      });
      const { session, terminal } = await startSession();
      const env = { sessionEnv: session.id };
      const prompt = (prompt: string) =>
        client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt }, env));
      const endTurn = (wait = true) =>
        client.request('mcp.call', {
          caller: { ...env, parentPid: 0 },
          tool: 'end_turn',
          args: wait
            ? { waiting_for: 'external', waiting_on: 'CI on #5' }
            : { waiting_for: 'nothing' },
        });
      const stop = () =>
        client.request('hooks.event', hookEvent('Stop', { stop_hook_active: true }, env));
      const output = () => oneLine(daemon.host.buffer(terminal.id));
      const url = 'https://github.com/acme/widgets/pull/5';
      daemon.store.addArtifact(session.id, { kind: 'pr', title: '#5', url });
      const read = prRead({ body: '' });
      read.detail.checks = [
        { name: 'Windows', state: windows, url: null },
        { name: 'concurrent-exits', state: 'running', url: null },
      ];
      host.answer = () => read;
      const refresh = async () => {
        await daemon.reviews.poll(true);
        await daemon['autoFix'].run();
        await daemon['ciSender'].run();
      };
      await prompt('Push');
      await endTurn();
      await stop();
      await refresh();
      const review = async (id: number, body: string) => {
        read.detail.comments.push({
          id: `IC_new_${id}`,
          author: { login: 'erin', bot: false },
          body,
          createdAt: Date.now() + 1000,
          editedAt: null,
        });
        await refresh();
        await waitFor(() => output().split('got: Auto-fix')[id]?.includes(body) === true);
        expect(daemon.sessions.get(session.id).state).toBe('waiting');
        await prompt(`[sessionhub comment ${id}] ${body}`);
      };
      await review(1, 'Check the timeout.');
      expect(output()).not.toContain('[sessionhub checks');
      expect(daemon.reviews.ciRunning(session.id)).toBe(true);
      const finish = async () => {
        read.detail.checks[1]!.state = 'passed';
        await refresh();
        expect(daemon.store.ciResult('github:acme/widgets#5')).toBeNull();
        await refresh();
      };
      return { session, review, endTurn, stop, output, finish };
    };

    const expectOnePass = async (output: () => string) => {
      await waitFor(
        () => output().split('got: CI results')[1]?.includes('All 2 checks passed.') === true,
      );
      await waitFor(() => daemon.store.ciResult('github:acme/widgets#5')?.status === 'sent');
      await daemon['ciSender'].run();
      expect(output().match(/got: CI results/g)).toHaveLength(1);
    };

    it('delivers passing checks once after a review ends the wait and leaves the agent idle', async () => {
      const { session, endTurn, stop, finish, output } = await reviewDuringCi('passed');
      await endTurn(false);
      await stop();
      expect(daemon.sessions.get(session.id).state).toBe('idle');
      await finish();
      await expectOnePass(output);
    });

    it('delivers a pass during the review turn even if the agent never renews the wait', async () => {
      const { session, finish, endTurn, stop, output } = await reviewDuringCi('passed');
      await finish();
      expect((await afterTool(session.id))?.stdout).toContain('All 2 checks passed.');
      await endTurn(false);
      expect(await stop()).toBeNull();
      expect(output()).not.toContain('got: CI results');
    });

    it('keeps a pass for the agent when a late tool hook follows an interrupt', async () => {
      const { session, finish, output } = await reviewDuringCi('passed');
      const complete = await startTool(session.id);
      await finish();
      await client.request('hooks.event', hookEvent('Interrupt', {}, { sessionEnv: session.id }));
      expect(daemon.sessions.get(session.id).state).toBe('idle');
      expect(await complete()).toBeNull();
      expect(daemon.store.ciResult('github:acme/widgets#5')?.status).toBe('due');
      await daemon['ciSender'].run();
      await expectOnePass(output);
    });

    it.each(['idle', 'working'])(
      'keeps a pass when a tool is interrupted during the snapshot and the agent is %s',
      async (state) => {
        const { session, finish, output } = await reviewDuringCi('passed');
        await finish();
        const env = { sessionEnv: session.id };
        const complete = await startTool(session.id);
        vi.spyOn(daemon['checkoutWatch'], 'see').mockImplementationOnce(async () => {
          await client.request('hooks.event', hookEvent('Interrupt', {}, env));
          if (state === 'working')
            await client.request(
              'hooks.event',
              hookEvent('UserPromptSubmit', { prompt: 'Go' }, env),
            );
        });
        expect(await complete()).toBeNull();
        expect(daemon.sessions.get(session.id).state).toBe(state);
        expect(daemon.store.ciResult('github:acme/widgets#5')?.status).toBe('due');
        if (state === 'idle') {
          await daemon['ciSender'].run();
          await expectOnePass(output);
        } else {
          expect((await afterTool(session.id))?.stdout).toContain('All 2 checks passed.');
          expect(await afterTool(session.id)).toBeNull();
        }
      },
    );

    it.each([false, true])(
      'keeps a pass for the next prompt despite a late callback without a turn ID (blocked Stop: %s)',
      async (blocked) => {
        const { session, finish } = await reviewDuringCi('passed');
        if (!blocked) await finish();
        daemon.store.updateSession(session.id, {
          agent: 'codex',
          usesCodex: true,
          agentSessionId: 'native',
        });
        const at = Date.now();
        const env = { agent: 'codex', sessionEnv: session.id };
        const send = (event: string, offset: number, tool_use_id?: string) =>
          client.request(
            'hooks.event',
            hookEvent(event, { session_id: 'native', tool_use_id }, { ...env, at: at + offset }),
          );
        await send('PreToolUse', 0, 'old');
        await send('Interrupt', 1);
        expect(daemon.sessions.get(session.id).state).toBe('idle');
        await send('UserPromptSubmit', 2);
        expect(daemon.sessions.get(session.id).state).toBe('working');
        if (blocked) {
          vi.spyOn(daemon['checkoutWatch'], 'check').mockResolvedValueOnce('Check the checkout.');
          expect(JSON.parse((await send('Stop', 3))!.stdout).decision).toBe('block');
          expect(daemon.sessions.get(session.id).state).toBe('working');
          await finish();
        }
        await send('PreToolUse', 4, 'current');
        expect(await send('PostToolUse', 5, 'old')).toBeNull();
        expect(await send('PostToolUse', 6)).toBeNull();
        expect(daemon.store.ciResult('github:acme/widgets#5')?.status).toBe('due');
        expect((await send('PostToolUse', -1, 'current'))?.stdout).toContain(
          'All 2 checks passed.',
        );
        expect(await send('PostToolUse', 7, 'current')).toBeNull();
      },
    );

    it('sends the final failure when the review turn renews the wait before CI finishes', async () => {
      const { endTurn, stop, finish, output } = await reviewDuringCi();
      await endTurn();
      await stop();
      await finish();
      await waitFor(() => output().split('got: CI results')[1]?.includes('Windows') === true);
      expect(output()).toContain('[sessionhub checks · acme/widgets #5 · c3] 1 of 2 checks failed');
    });

    it('keeps the final failure when another review starts before the Stop answer', async () => {
      const { session, review, endTurn, stop, finish } = await reviewDuringCi();
      await endTurn();
      await finish();
      vi.spyOn(daemon['checkoutWatch'], 'check').mockImplementationOnce(async () => {
        await review(2, 'Check the retry too.');
        return null;
      });
      expect(await stop()).toBeNull();
      expect(daemon.store.ciResult('github:acme/widgets#5')?.status).toBe('due');
      const answer = await afterTool(session.id);
      expect(answer?.stdout).toContain(
        '[sessionhub checks · acme/widgets #5 · c3] 1 of 2 checks failed',
      );
      expect(await afterTool(session.id)).toBeNull();
    });

    it('holds the final failure until the newer Stop can answer', async () => {
      const { review, endTurn, stop, finish } = await reviewDuringCi();
      await endTurn();
      await finish();
      const first = Promise.withResolvers<null>();
      const second = Promise.withResolvers<null>();
      const check = vi.spyOn(daemon['checkoutWatch'], 'check').mockReturnValueOnce(first.promise);
      const stale = stop();
      await waitFor(() => check.mock.calls.length === 1);
      await review(2, 'Check the retry too.');
      await endTurn();
      check.mockClear().mockReturnValueOnce(second.promise);
      const current = stop();
      await waitFor(() => check.mock.calls.length === 1);
      first.resolve(null);
      expect(await stale).toBeNull();
      const sender = daemon['ciSender'];
      await waitFor(() => !sender['running']);
      await sender.run();
      second.resolve(null);
      expect((await current)?.stdout).toContain('[sessionhub checks · acme/widgets #5 · c3]');
    });

    const ciNotes = (text: string | null) =>
      vi.spyOn(daemon['ciSender'], 'take').mockReturnValue(text);

    it.each(['PostToolUse', 'Stop'] as const)(
      'separates the next question from an unread review when %s delivers CI results',
      async (event) => {
        const { session } = await startSession();
        const sessionId = session.id;
        const env = { sessionEnv: sessionId };
        const url = 'https://example.com/preview';
        daemon.store.addArtifact(sessionId, { kind: 'other', title: 'Preview', url });
        await client.request('mcp.call', {
          caller: { ...env, parentPid: 0 },
          tool: 'show_artifacts',
          args: { artifacts: [url] },
        });
        ciNotes('CI failed.');
        const answer =
          event === 'PostToolUse'
            ? await afterTool(sessionId)
            : await client.request('hooks.event', hookEvent(event, {}, env));
        expect(answer?.stdout).toContain('CI failed.');
        await client.request('mcp.call', {
          caller: { ...env, parentPid: 0 },
          tool: 'end_turn',
          args: { waiting_for: 'answer', question: 'Retry the checks?' },
        });
        const { artifactRequest } = await client.request('overview.get', { sessionId });
        expect(artifactRequest?.canPairWithQuestion).toBe(false);
      },
    );

    it('does not pair a question from a blocked Stop with a later review', async () => {
      const { session } = await startSession();
      const sessionId = session.id;
      const env = { sessionEnv: sessionId };
      const caller = { ...env, parentPid: 0 };
      await client.request('mcp.call', {
        caller,
        tool: 'end_turn',
        args: { waiting_for: 'answer', question: 'Merge the PR?' },
      });
      ciNotes('CI passed.');
      const blocked = await client.request('hooks.event', hookEvent('Stop', {}, env));
      expect(JSON.parse(blocked!.stdout)).toMatchObject({ decision: 'block' });
      ciNotes(null);
      const url = 'https://example.com/preview';
      daemon.store.addArtifact(sessionId, { kind: 'other', title: 'Preview', url });
      await client.request('mcp.call', {
        caller,
        tool: 'show_artifacts',
        args: { artifacts: [url] },
      });
      await client.request('hooks.event', hookEvent('Stop', { stop_hook_active: true }, env));
      const overview = await client.request('overview.get', { sessionId });
      expect(overview.session.attention).toBe('Merge the PR?');
      expect(overview.artifactRequest?.canPairWithQuestion).toBe(false);
    });

    it.each([
      ['Review the preview?', ['Yes', 'No'], true],
      ['Retry the checks?', ['Yes', 'No'], false],
      ['Review the preview?', ['Retry', 'Skip'], false],
    ] as const)(
      'pairs only a repeated review question after CI blocks Stop (%s, %j)',
      async (question, options, paired) => {
        const { session } = await startSession();
        const sessionId = session.id;
        const env = { sessionEnv: sessionId };
        const call = (tool: string, args: object) =>
          client.request('mcp.call', { caller: { ...env, parentPid: 0 }, tool, args });
        const url = 'https://example.com/preview';
        daemon.store.addArtifact(sessionId, { kind: 'other', title: 'Preview', url });
        await call('show_artifacts', { artifacts: [url] });
        await call('end_turn', {
          waiting_for: 'answer',
          question: 'Review the preview?',
          options: ['Yes', 'No'],
        });
        ciNotes('CI failed.');
        const blocked = await client.request('hooks.event', hookEvent('Stop', {}, env));
        expect(JSON.parse(blocked!.stdout)).toMatchObject({ decision: 'block' });
        ciNotes(null);
        await call('end_turn', { waiting_for: 'answer', question, options });
        await client.request('hooks.event', hookEvent('Stop', { stop_hook_active: true }, env));
        const { artifactRequest } = await client.request('overview.get', { sessionId });
        expect(artifactRequest?.canPairWithQuestion).toBe(paired);
      },
    );

    it('adds a ready CI result to the answer after a tool', async () => {
      const { session } = await startSession();
      ciNotes('[sessionhub checks · acme/app #5 · 3f2a9c1] 1 of 2 checks failed:');
      const answer = await afterTool(session.id);
      expect(JSON.parse(answer!.stdout)).toEqual({
        hookSpecificOutput: {
          hookEventName: 'PostToolUse',
          additionalContext: '[sessionhub checks · acme/app #5 · 3f2a9c1] 1 of 2 checks failed:',
        },
      });
    });

    it('answers nothing after a tool when no CI result is ready', async () => {
      const { session } = await startSession();
      const take = ciNotes(null);
      expect(await afterTool(session.id)).toBeNull();
      expect(take).toHaveBeenCalledWith(session.id);
    });

    /** Sessions a and b in one project, and a plan change that session a made. */
    const projectChangeByA = async () => {
      const a = await client.request('sessions.create', { cwd: repo });
      const b = await client.request('sessions.create', { cwd: repo });
      const { id: projectId } = await client.request('projects.create', { name: 'Export' });
      for (const sessionId of [a.id, b.id])
        daemon.projects.request(
          projectId,
          { kind: 'joinSession', sessionId },
          { sessionId: null, confirmed: [] },
        );
      await client.request('projects.changePlan', {
        projectId,
        changes: [{ kind: 'add', title: 'Export command', after: null, sessionId: null }],
        sessionId: a.id,
      });
      await waitFor(() => daemon.sessions.agentRunning(b.id));
      return { a, b, projectId };
    };
    const startTool = async (sessionId: string) => {
      const payload = { tool_name: 'Bash', tool_input: {}, tool_use_id: 'call' };
      const send = (event: string) =>
        client.request('hooks.event', hookEvent(event, payload, { sessionEnv: sessionId }));
      await send('PreToolUse');
      return () => send('PostToolUse');
    };
    const afterTool = async (sessionId: string) => (await startTool(sessionId))();

    it('delivers CI and project notes to the current turn even when the clock moves back', async () => {
      const { b } = await projectChangeByA();
      ciNotes('CI failed.');
      const at = Date.now();
      const send = (event: string, turn_id: string, offset: number) =>
        client.request(
          'hooks.event',
          hookEvent(event, { turn_id }, { sessionEnv: b.id, at: at + offset }),
        );
      await send('UserPromptSubmit', 'current', 0);
      expect(await send('PostToolUse', 'previous', -2000)).toBeNull();
      const answer = await send('PostToolUse', 'current', -1000);
      expect(JSON.parse(answer!.stdout).hookSpecificOutput.additionalContext).toBe(
        `CI failed.\n\n${PROJECT_CHANGED_NOTE}`,
      );
    });

    it.each(['show_artifacts', 'read_status', 'PostToolUse'])(
      'separates a review from a project update delivered through %s',
      async (delivery) => {
        const { a, b, projectId } = await projectChangeByA();
        const sessionId = b.id;
        const call = (tool: string, args = {}) =>
          client.request('mcp.call', {
            caller: { sessionEnv: sessionId, parentPid: 0 },
            tool,
            args,
          });
        const url = 'https://example.com/preview';
        daemon.store.addArtifact(sessionId, { kind: 'other', title: 'Preview', url });
        if (delivery !== 'show_artifacts') await call('read_project');
        const shown = await call('show_artifacts', { artifacts: [url] });
        if (delivery === 'show_artifacts') expect(shown.text).toContain(PROJECT_CHANGED_NOTE);
        else {
          await client.request('projects.changePlan', {
            projectId,
            changes: [{ kind: 'summary', text: 'Export CSV' }],
            sessionId: a.id,
          });
          const note =
            delivery === 'read_status'
              ? (await call('read_status')).text
              : (await afterTool(sessionId))?.stdout;
          expect(note).toContain(PROJECT_CHANGED_NOTE);
        }
        await call('end_turn', { waiting_for: 'answer', question: 'Accept the project changes?' });
        const { artifactRequest } = await client.request('overview.get', { sessionId });
        expect(artifactRequest?.canPairWithQuestion).toBe(false);
      },
    );

    it('adds the project change note to the next answer after a tool, once', async () => {
      ciNotes(null);
      const { a, b } = await projectChangeByA();
      const answer = await afterTool(b.id);
      expect(JSON.parse(answer!.stdout)).toEqual({
        hookSpecificOutput: {
          hookEventName: 'PostToolUse',
          additionalContext: PROJECT_CHANGED_NOTE,
        },
      });
      expect(await afterTool(b.id)).toBeNull();
      expect(await afterTool(a.id)).toBeNull();
    });

    it('keeps the change note from the late hook of an agent that stopped', async () => {
      ciNotes(null);
      const { b } = await projectChangeByA();
      const complete = await startTool(b.id);
      const [terminal] = await client.request('terminals.list', { sessionId: b.id });
      daemon.host.kill(terminal!.id);
      await waitFor(() => !daemon.sessions.agentRunning(b.id));
      expect(await complete()).toBeNull();
      expect(daemon.projects.changedSince(b.id)).toBe(true);
    });

    it('joins a CI result and the project change note with a blank line', async () => {
      const { b } = await projectChangeByA();
      ciNotes('CI failed.');
      const answer = await afterTool(b.id);
      expect(JSON.parse(answer!.stdout).hookSpecificOutput.additionalContext).toBe(
        `CI failed.\n\n${PROJECT_CHANGED_NOTE}`,
      );
    });

    it('blocks the Stop with the reminder and the CI result together', async () => {
      const session = await client.request('sessions.create', { cwd: repo });
      const env = { sessionEnv: session.id };
      ciNotes('CI failed.');
      await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Fix it' }, env));
      await snapshotTime();
      writeFileSync(join(repo, 'backup.sh'), 'echo backup\n');
      const answer = await client.request('hooks.event', hookEvent('Stop', {}, env));
      const output = JSON.parse(answer!.stdout) as { decision: string; reason: string };
      expect(output.decision).toBe('block');
      expect(output.reason).toContain('backup.sh');
      expect(output.reason).toMatch(/\n\nCI failed\.$/);
    });

    it('announces the working state of a blocked Stop to the list of sessions', async () => {
      const session = await client.request('sessions.create', { cwd: repo });
      const env = { sessionEnv: session.id };
      ciNotes('CI failed.');
      await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Fix it' }, env));
      const seen: string[] = [];
      const changed = daemon.notifier.changed.bind(daemon.notifier);
      daemon.notifier.changed = (topic, id) => (seen.push(topic), changed(topic, id));
      const update = daemon.store.updateSession.bind(daemon.store);
      daemon.store.updateSession = (id, patch) => (
        patch.state && seen.push(`state:${patch.state}`),
        update(id, patch)
      );
      await client.request('hooks.event', hookEvent('Stop', {}, env));
      expect(seen.slice(seen.lastIndexOf('state:working'))).toContain('sessions');
    });

    it('does not set a session that stopped during the Stop answer back to working', async () => {
      const session = await client.request('sessions.create', { cwd: repo });
      const env = { sessionEnv: session.id };
      vi.spyOn(daemon['ciSender'], 'take').mockImplementationOnce((id) => {
        daemon.store.updateSession(id, { state: 'ended' });
        return 'CI failed.';
      });
      await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Fix it' }, env));
      await client.request('hooks.event', hookEvent('Stop', {}, env));
      expect(daemon.sessions.get(session.id).state).toBe('ended');
    });

    it('blocks an idle Stop with passing checks even without a new wait', async () => {
      const { session, endTurn, stop, finish } = await reviewDuringCi('passed');
      await finish();
      await endTurn(false);
      const answer = await stop();
      expect(JSON.parse(answer!.stdout)).toMatchObject({
        decision: 'block',
        reason: expect.stringContaining('All 2 checks passed.'),
      });
      expect(daemon.sessions.get(session.id).state).toBe('working');
      expect(await afterTool(session.id)).toBeNull();
    });
  });

  it('clears a done report when it blocks the Stop, and asks for end_turn again', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const env = { sessionEnv: session.id };
    const caller = { sessionEnv: session.id, parentPid: 0 };
    await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Fix it' }, env));
    await snapshotTime();
    writeFileSync(join(repo, 'backup.sh'), 'echo backup\n');
    await client.request('mcp.call', {
      caller,
      tool: 'end_turn',
      args: {
        waiting_for: 'done',
        delivered: [{ item: 'Backup', delivered: 'A backup script' }],
        left_out: [{ item: 'Commit', reason: 'The owner commits', refers_to: repo }],
        summary: 'Done.',
      },
    });
    const doneOf = async () =>
      (await client.request('sessions.list', {})).find((item) => item.id === session.id)!.done;
    expect(await doneOf()).not.toBeNull();
    const answer = await client.request('hooks.event', hookEvent('Stop', {}, env));
    const output = JSON.parse(answer!.stdout) as { decision: string; reason: string };
    expect(output.reason).toContain('call end_turn again');
    expect(await doneOf()).toBeNull();
  });

  it('keeps the done report of a session that the owner stops while the Stop waits', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const env = { sessionEnv: session.id };
    const caller = { sessionEnv: session.id, parentPid: 0 };
    await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Fix it' }, env));
    await snapshotTime();
    await client.request('mcp.call', {
      caller,
      tool: 'end_turn',
      args: {
        waiting_for: 'done',
        delivered: [{ item: 'Fix', delivered: 'The fix' }],
        summary: 'Done.',
      },
    });
    const watch = (daemon as unknown as { checkoutWatch: { check: () => Promise<string | null> } })
      .checkoutWatch;
    const closing = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const wait = daemon.host.waitForExit.bind(daemon.host);
    vi.spyOn(daemon.host, 'waitForExit').mockImplementation(async (id, timeout) => {
      closing.resolve();
      await release.promise;
      await wait(id, timeout);
    });
    let stop: Promise<void> | undefined;
    vi.spyOn(watch, 'check').mockImplementation(async () => {
      stop = daemon.sessions.stop(session.id);
      await closing.promise;
      return 'A warning.';
    });
    try {
      const answer = await client.request('hooks.event', hookEvent('Stop', {}, env));
      expect(answer).toBeNull();
      expect(daemon.sessions.get(session.id).done?.summary).toBe('Done.');
      const url = 'https://github.com/acme/widgets/pull/8';
      await client.request(
        'hooks.event',
        hookEvent(
          'PostToolUse',
          {
            tool_name: 'Bash',
            tool_input: { command: 'gh pr create --fill' },
            tool_response: { stdout: url },
          },
          env,
        ),
      );
      expect(daemon.store.artifactsOf([session.id])).toMatchObject([{ kind: 'pr', url }]);
      await client.request('mcp.call', {
        caller,
        tool: 'add_artifact',
        args: { kind: 'pr', title: 'PR', url: 'https://github.com/acme/widgets/pull/9' },
      });
      expect(daemon.sessions.get(session.id).done?.summary).toBe('Done.');
    } finally {
      release.resolve();
      await stop;
    }
    expect(daemon.sessions.get(session.id)).toMatchObject({
      state: 'ended',
      done: { summary: 'Done.' },
    });
  });

  it('leaves a reopened session alone when the Stop of its old run returns', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const env = { sessionEnv: session.id };
    await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Fix it' }, env));
    await snapshotTime();
    const agent = { sessionId: session.id, kind: 'agent' as const, title: '', cwd: repo };
    daemon.store.insertTerminal({ ...agent, id: 'old-run' });
    writeFileSync(join(repo, 'backup.sh'), 'echo backup\n');
    const watch = (daemon as unknown as { checkoutWatch: { check: () => Promise<string | null> } })
      .checkoutWatch;
    const check = vi.spyOn(watch, 'check').mockImplementation(async () => {
      for (const terminal of daemon.store.terminalsOf(session.id))
        daemon.store.deleteTerminal(terminal.id);
      daemon.store.insertTerminal({ ...agent, id: 'new-run' });
      daemon.store.updateSession(session.id, { state: 'idle' });
      return 'A warning.';
    });
    const answer = await client.request('hooks.event', hookEvent('Stop', {}, env));
    check.mockRestore();
    expect(answer).toBeNull();
    expect(daemon.store.getSession(session.id)!.state).toBe('idle');
  });

  it('answers nothing to a Stop that follows a reminder', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const env = { sessionEnv: session.id };
    await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Fix it' }, env));
    await snapshotTime();
    writeFileSync(join(repo, 'backup.sh'), 'echo backup\n');
    expect(
      await client.request('hooks.event', hookEvent('Stop', { stop_hook_active: true }, env)),
    ).toBeNull();
  });

  it('answers nothing to the Stop of a session outside sessionhub', async () => {
    const event = (name: string, payload: Record<string, unknown>) =>
      hookEvent(name, { session_id: 'abc', cwd: repo, ...payload });
    await client.request('hooks.event', event('SessionStart', {}));
    await client.request('hooks.event', event('UserPromptSubmit', { prompt: 'Fix it' }));
    await snapshotTime();
    writeFileSync(join(repo, 'backup.sh'), 'echo backup\n');
    expect(await client.request('hooks.event', event('Stop', {}))).toBeNull();
  });

  it('answers a Stop with nothing when the reminder is turned off', async () => {
    await setConfig({ remindToReport: false });
    const session = await client.request('sessions.create', { cwd: repo });
    const env = { sessionEnv: session.id };
    await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Fix it' }, env));
    await snapshotTime();
    writeFileSync(join(repo, 'backup.sh'), 'echo backup\n');
    expect(await client.request('hooks.event', hookEvent('Stop', {}, env))).toBeNull();
  });

  it.skipIf(process.platform === 'win32')(
    'checks the same quoted Claude folder that Fish launches',
    async () => {
      await restartDaemon(undefined, { env: { ...daemonEnv(), SHELL: '/bin/fish' } });
      const configDir = join(home, "team's folder");
      const command = `CLAUDE_CONFIG_DIR='${configDir.replaceAll("'", "\\'")}' claude>log`;
      await setConfig({ agents: { team: { command, resume: null } } });
      expect(await client.request('install.status', { profile: 'team' })).toMatchObject([
        { agent: 'claude', configDir },
      ]);
      expect(await client.request('install.status', { agent: 'both' })).toContainEqual(
        expect.objectContaining({ configDir }),
      );
    },
  );

  it('offers setup for native Gemini profiles and reports missing agy separately', async () => {
    await restartDaemon(undefined, { env: { ...daemonEnv(), PATH: home } });
    await setConfig({
      agents: {
        gemini: { command: 'agy --server', resume: null },
        model: { command: 'agy --server --model gemini-pro', resume: null },
        setup: { command: 'export NO_COLOR=1 && agy --server', resume: null },
        strict: { command: "bash -euo pipefail -c 'agy --server'", resume: null },
        argument: { command: 'echo "agy --server"', resume: null },
        other: { command: 'gemini', resume: null },
      },
    });
    const target = { agent: 'gemini', configDir: join(home, '.gemini', 'config') } as const;
    for (const profile of ['gemini', 'model', 'setup', 'strict']) {
      expect(await client.request('install.status', { profile })).toMatchObject([
        { ...target, available: false, hooks: false },
      ]);
    }
    expect(await client.request('install.status', { profile: 'argument' })).toEqual([]);
    expect(await client.request('install.status', { profile: 'other' })).toEqual([]);
    expect(await client.request('install.status', { agent: 'both' })).not.toContainEqual(
      expect.objectContaining({ agent: 'gemini' }),
    );
    expect(await client.request('install.run', target)).toMatchObject({
      ...target,
      hooks: true,
      mcp: true,
      skills: true,
    });
    expect(await client.request('install.status', { agent: 'gemini' })).toMatchObject([
      { ...target, hooks: true, available: false },
    ]);
    expect(await client.request('install.remove', target)).toMatchObject({
      ...target,
      managed: false,
    });
  });

  it('keeps command lookups and heredoc examples out of Gemini setup', async () => {
    await setConfig({
      agents: {
        claude: { command: "cat <<'EOF'\nagy --server\nEOF\nclaude", resume: null },
        codex: { command: 'command -v agy >/dev/null && codex', resume: null },
      },
    });
    for (const profile of ['claude', 'codex']) {
      expect(await client.request('install.status', { profile })).toMatchObject([
        { agent: profile },
      ]);
    }
  });

  it.skipIf(process.platform === 'win32')(
    'keeps Fish lookups and unused helpers out of Gemini setup',
    async () => {
      await restartDaemon(undefined, { env: { ...daemonEnv(), PATH: home, SHELL: '/bin/fish' } });
      await setConfig({
        agents: {
          codex: { command: 'command -q agy; and codex', resume: null },
          claude: { command: 'function helper; agy; end; claude', resume: null },
        },
      });
      for (const profile of ['codex', 'claude']) {
        expect(await client.request('install.status', { profile })).toMatchObject([
          { agent: profile },
        ]);
      }
    },
  );

  it('checks Gemini sign-in in the same home for profile, list and folder requests', async () => {
    const variable = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
    const work = join(home, 'work home');
    mkdirSync(work);
    writeProgram(
      home,
      'agy',
      `[ "$*" = "login --status" ] || exit 2
      case "$${variable}" in *"work home") exit 1 ;; *) exit 0 ;; esac`,
    );
    await restartDaemon(undefined, {
      env: { ...daemonEnv(), USERPROFILE: home, PATH: home + delimiter + process.env.PATH },
    });
    await setConfig({
      agents: {
        gemini: { command: 'agy --server', resume: null },
        work: { command: `${variable}="${work}" agy --server`, resume: null },
      },
    });
    const target = { agent: 'gemini', configDir: join(work, '.gemini', 'config') } as const;
    const expected = { ...target, auth: 'signed-out' };
    const [status] = await client.request('install.status', { profile: 'work' });
    expect(status).toMatchObject(expected);
    expect(geminiSignInHint(status!)).toContain(`${variable} set to “${work}”`);
    const unknown = geminiSignInHint({ ...status!, auth: 'unknown' });
    expect(unknown).toContain('agy login --status');
    expect(unknown).toContain(`${variable} set to “${work}”`);
    expect(await client.request('install.status', { agent: 'gemini' })).toContainEqual(
      expect.objectContaining(expected),
    );
    expect(await client.request('install.status', target)).toMatchObject([expected]);
    expect(
      await client.request('install.status', { agent: 'gemini', configDir: '~/.gemini/config' }),
    ).toMatchObject([{ auth: 'signed-in' }]);
  });

  it('keeps Gemini setup away from the default home after a chained reference write', async () => {
    const variable = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
    await restartDaemon(undefined, { env: { ...daemonEnv(), SHELL: '/bin/bash' } });
    const command = `declare -n outer=inner inner=${variable}; outer=/work; agy --server`;
    await setConfig({ agents: { gemini: { command, resume: null } } });
    expect(await client.request('install.status', { profile: 'gemini' })).toMatchObject([
      { agent: 'gemini', configDir: '', problem: expect.stringContaining('--config-dir') },
    ]);
  });

  it('checks Gemini sign-in using the platform casing rules for an explicit folder', async () => {
    const windows = process.platform === 'win32';
    const work = join(home, 'other');
    mkdirSync(work);
    const variable = windows ? 'USERPROFILE' : 'HOME';
    writeProgram(home, 'agy', `case "$${variable}" in *other) exit 1 ;; *) exit 0 ;; esac`);
    await restartDaemon(undefined, {
      env: { ...daemonEnv(), USERPROFILE: home, PATH: home + delimiter + process.env.PATH },
    });
    const target = { agent: 'gemini', configDir: join(work, '.GEMINI', 'Config') } as const;
    const [status] = await client.request('install.status', target);
    expect(status?.auth).toBe(windows ? 'signed-out' : 'signed-in');
    expect(status?.loginHome).toEqual(
      windows ? { variable: 'USERPROFILE', path: work } : undefined,
    );
  });

  it.skipIf(process.platform === 'win32')(
    'checks Gemini sign-in in the profile home when only the config folder is linked',
    async () => {
      const work = join(home, 'work');
      const shared = join(home, '.gemini', 'config');
      const linked = join(work, '.gemini', 'config');
      mkdirSync(shared, { recursive: true });
      mkdirSync(join(work, '.gemini'), { recursive: true });
      symlinkSync(shared, linked);
      writeProgram(home, 'agy', 'case "$HOME" in */work) exit 1 ;; *) exit 0 ;; esac');
      await restartDaemon(undefined, { env: { ...daemonEnv(), PATH: home } });
      const profile = { command: `HOME="${work}" agy --server`, resume: null };
      await setConfig({ agents: { gemini: profile } });
      const list = () => client.request('install.status', { agent: 'gemini' });
      const login = { auth: 'signed-out', loginHome: { variable: 'HOME', path: work } };
      expect(await list()).toMatchObject([{ configDir: linked, ...login }]);
      const target = { agent: 'gemini', configDir: shared } as const;
      expect(await client.request('install.status', target)).toMatchObject([
        { ...target, ...login },
      ]);
      await setConfig({ agents: { gemini: { command: 'agy', resume: null }, work: profile } });
      expect(await list()).toHaveLength(1);
      expect((await list())[0]!.auth).toBeUndefined();
      expect(await client.request('install.status', { profile: 'work' })).toMatchObject([login]);
      expect(await client.request('install.status', { profile: 'gemini' })).toMatchObject([
        { auth: 'signed-in' },
      ]);
    },
  );

  it('leaves Gemini sign-in unset when PATH and explicit executables share a folder', async () => {
    const bin = join(home, 'other tools');
    mkdirSync(bin);
    const executable = join(bin, process.platform === 'win32' ? 'agy.cmd' : 'agy');
    writeProgram(home, 'agy', 'exit 0');
    writeProgram(bin, 'agy', 'exit 1');
    await restartDaemon(undefined, {
      env: { ...daemonEnv(), USERPROFILE: home, PATH: home + delimiter + process.env.PATH },
    });
    await setConfig({
      agents: {
        gemini: { command: 'agy --server', resume: null },
        absolute: { command: `"${executable}" --server`, resume: null },
      },
    });
    expect(await client.request('install.status', { profile: 'gemini' })).toMatchObject([
      { available: true, auth: 'signed-in' },
    ]);
    expect(await client.request('install.status', { profile: 'absolute' })).toMatchObject([
      { available: true, auth: 'signed-out' },
    ]);
    const target = { agent: 'gemini', configDir: join(home, '.gemini', 'config') } as const;
    for (const request of [{ agent: 'gemini' } as const, target]) {
      const statuses = await client.request('install.status', request);
      expect(statuses).toMatchObject([target]);
      expect(statuses[0]!.available).toBeUndefined();
      expect(statuses[0]!.auth).toBeUndefined();
      expect(geminiSignInHint(statuses[0]!)).toBeUndefined();
    }
  });

  it('checks Gemini sign-in with the exact launcher and profile PATH', async () => {
    const bin = join(home, 'other tools');
    mkdirSync(bin);
    const windows = process.platform === 'win32';
    if (windows) {
      writeFileSync(join(home, 'agy.cmd'), '@exit /b 0\r\n');
      writeFileSync(join(bin, 'agy.cmd'), '@exit /b 1\r\n');
    } else {
      writeProgram(home, 'agy', 'exit 0');
      writeProgram(home, 'agy.exe', 'exit 1');
      writeProgram(bin, 'agy', 'exit 1');
    }
    await restartDaemon(undefined, { env: { ...daemonEnv(), USERPROFILE: home, PATH: home } });
    const target = { agent: 'gemini', configDir: join(home, '.gemini', 'config') } as const;
    const profile = (command: string) =>
      setConfig({ agents: { gemini: { command, resume: null } } });
    const status = async () => (await client.request('install.status', { profile: 'gemini' }))[0]!;
    await profile('agy --server');
    expect(await status()).toMatchObject({ available: true, auth: 'signed-in' });
    if (windows) writeFileSync(join(home, 'agy.bat'), '@exit /b 1\r\n');
    else writeProgram(home, 'agy.bat', 'exit 1');
    await profile('agy.bat --server');
    expect(await status()).toMatchObject({
      ...target,
      available: true,
      auth: 'signed-out',
      loginCommand: 'agy.bat',
    });
    await profile('agy.com --server');
    expect(await status()).toMatchObject({ ...target, available: false, loginCommand: 'agy.com' });
    await profile('agy.exe --server');
    expect(await status()).toMatchObject(
      windows
        ? { available: false, loginCommand: 'agy.exe' }
        : { available: true, auth: 'signed-out', loginCommand: 'agy.exe' },
    );
    await profile(`env PATH="${bin}" agy --server`);
    for (const result of [
      await status(),
      ...(await client.request('install.status', target)),
      ...(await client.request('install.status', { agent: 'gemini' })),
    ]) {
      expect(result).toMatchObject({ available: true, auth: 'signed-out' });
      expect(geminiSignInHint(result)).toContain(bin);
    }
    await setConfig({
      agents: {
        gemini: { command: 'agy --server', resume: null },
        other: { command: `PATH="${bin}" agy --server`, resume: null },
      },
    });
    expect((await client.request('install.status', target))[0]!.auth).toBeUndefined();
    for (const command of ['unset PATH; agy', 'PATH= agy', 'unset PATH; agy.exe']) {
      await profile(command);
      const result = await status();
      expect(result).toMatchObject({ ...target, available: false });
      expect(result.auth).toBeUndefined();
      expect(geminiSignInHint(result)).toBeDefined();
    }
    await profile('bash -c \'unset PATH; : "${PATH:=' + slashed(bin) + '}"; agy --server\'');
    expect(await status()).toMatchObject({ ...target, available: true, auth: 'signed-out' });
    await profile("bash -c 'exit 0; HOME=/wrong agy --server'");
    expect(await client.request('install.status', { profile: 'gemini' })).toEqual([]);
    await profile(`unset PATH; "${join(bin, windows ? 'agy.cmd' : 'agy')}" --server`);
    expect(await status()).toMatchObject({ ...target, available: true, auth: 'signed-out' });
    for (const command of ['PATH="$TOOLS:$PATH" agy', 'PATH=./bin agy', 'env -u PATH agy']) {
      await profile(command);
      const result = await status();
      expect(result).toMatchObject(target);
      expect(result.available).toBeUndefined();
      expect(result.auth).toBeUndefined();
    }
  });

  it('checks Gemini sign-in with the configured executable outside PATH', async () => {
    const bin = join(home, 'my tools');
    mkdirSync(bin);
    const executable = join(bin, process.platform === 'win32' ? 'agy.cmd' : 'agy');
    const variable = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
    const work = join(home, 'work home');
    mkdirSync(work);
    writeProgram(
      bin,
      'agy',
      `[ "$*" = "login --status" ] || exit 2
      case "$${variable}" in *"work home") exit 1 ;; *) exit 0 ;; esac`,
    );
    const path = process.platform === 'win32' ? home + delimiter + process.env.PATH : home;
    await restartDaemon(undefined, { env: { ...daemonEnv(), USERPROFILE: home, PATH: path } });
    const target = { agent: 'gemini', configDir: join(work, '.gemini', 'config') } as const;
    await setConfig({
      agents: {
        gemini: { command: `"${executable}" --server`, resume: null },
        work: { command: `env ${variable}="${work}" "${executable}" --server`, resume: null },
      },
    });
    expect(await client.request('install.status', { profile: 'gemini' })).toMatchObject([
      { available: true, auth: 'signed-in' },
    ]);
    writeProgram(home, 'agy', 'exit 0');
    const expected = { ...target, available: true, auth: 'signed-out' };
    const [status] = await client.request('install.status', { profile: 'work' });
    expect(status).toMatchObject(expected);
    expect(geminiSignInHint(status!)).toContain(executable);
    expect(geminiSignInHint(status!)).toContain(work);
    expect(geminiSignInHint({ ...status!, auth: 'unknown' })).toContain(executable);
    expect(await client.request('install.status', { agent: 'gemini' })).toContainEqual(
      expect.objectContaining(expected),
    );
    expect(await client.request('install.status', target)).toMatchObject([expected]);
    if (process.platform === 'win32') {
      const mixed = { ...target, configDir: join(work, '.GEMINI', 'Config') };
      expect(await client.request('install.status', mixed)).toMatchObject([
        { ...mixed, available: true, auth: 'signed-out' },
      ]);
    }
    rmSync(executable);
    const [missing] = await client.request('install.status', { profile: 'work' });
    expect(missing?.available).toBe(false);
    expect(missing?.auth).toBeUndefined();
    expect(geminiSignInHint(missing!)).toContain(executable);
  });

  it('chooses Gemini setup only when the profile calls its shell function', async () => {
    const variable = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
    const work = join(home, 'work');
    const helper = 'launch() { agy --server; }; ';
    await restartDaemon(undefined, { env: { ...daemonEnv(), PATH: home } });
    await setConfig({
      agents: {
        codex: { command: helper + 'codex', resume: null },
        work: { command: helper + `FLAG=1 ${variable}="${work}" launch`, resume: null },
        dynamic: { command: `FLAG=1 ${variable}="$WORK_HOME"; agy`, resume: null },
      },
    });
    const check = (profile: string) => client.request('install.status', { profile });
    expect(await check('codex')).toMatchObject([{ agent: 'codex' }]);
    expect(await check('work')).toMatchObject([
      { agent: 'gemini', configDir: join(work, '.gemini', 'config') },
    ]);
    expect(await check('dynamic')).toMatchObject([
      { agent: 'gemini', configDir: '', problem: expect.stringContaining('--config-dir') },
    ]);
  });

  it('checks the Gemini profile search path before offering setup after exec', async () => {
    const bin = join(home, 'profile bin');
    const work = join(home, 'work');
    const variable = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
    mkdirSync(bin);
    if (process.platform === 'win32') {
      writeFileSync(join(bin, 'other.cmd'), '@exit /b 0\r\n');
      writeFileSync(join(home, 'agy.cmd'), '@exit /b 0\r\n');
    } else {
      writeProgram(bin, 'other', 'exit 0');
      writeProgram(home, 'agy', 'exit 0');
    }
    await restartDaemon(undefined, {
      env: { ...daemonEnv(), USERPROFILE: home, PATH: home, SHELL: '/bin/bash' },
    });
    await setConfig({
      agents: {
        skipped: { command: 'for x in a; do break; agy; done; codex', resume: null },
        absolute: { command: `exec "${join(bin, 'other')}"; agy`, resume: null },
        explicit: {
          command: `exec "${join(home, 'agy')}"; ${variable}="${work}" agy`,
          resume: null,
        },
        nested: {
          command: `for x in a; do for y in b; do break 2; done; agy; done; ${variable}="${work}" agy`,
          resume: null,
        },
        success: { command: `PATH="${bin}" exec other; agy`, resume: null },
        inherited: { command: `exec agy; ${variable}="${work}" agy`, resume: null },
        fallback: { command: `PATH="${bin}" exec agy; ${variable}="${work}" agy`, resume: null },
      },
    });
    const check = (profile: string) => client.request('install.status', { profile });
    expect(await check('skipped')).toEqual([]);
    expect(await check('absolute')).toEqual([]);
    expect(await check('explicit')).toMatchObject([
      { agent: 'gemini', configDir: join(home, '.gemini', 'config') },
    ]);
    expect(await check('nested')).toMatchObject([
      { agent: 'gemini', configDir: join(work, '.gemini', 'config') },
    ]);
    expect(await check('success')).toEqual([]);
    expect(await check('inherited')).toMatchObject([
      { agent: 'gemini', configDir: join(home, '.gemini', 'config') },
    ]);
    expect(await check('fallback')).toMatchObject([
      { agent: 'gemini', configDir: join(work, '.gemini', 'config') },
    ]);
  });

  it('keeps Codex setup for unreachable loop bodies and chained conditions', async () => {
    await restartDaemon(undefined, { env: { ...daemonEnv(), SHELL: '/bin/bash' } });
    for (const command of [
      'while false; do agy --server; done; codex',
      'until true; do agy; done; codex',
      'for item in; do agy; done; codex',
      'true && false && agy --server; codex',
      'if false; then :; elif true; then codex; else HOME=/unused agy; fi',
      'if false; then :; elif false; then agy; else codex; fi',
    ]) {
      await setConfig({ agents: { codex: { command, resume: null } } });
      expect(await client.request('install.status', { profile: 'codex' }), command).toMatchObject([
        { agent: 'codex' },
      ]);
    }
  });

  it('limits Gemini setup to the shell scope of the launch', async () => {
    if (process.platform === 'win32') writeFileSync(join(home, 'agy.cmd'), '@exit /b 0\r\n');
    else writeProgram(home, 'agy', 'exit 0');
    const variable = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
    const work = join(home, 'work home');
    await restartDaemon(undefined, {
      env: { ...daemonEnv(), USERPROFILE: home, PATH: home, SHELL: '/bin/bash' },
    });
    await setConfig({
      agents: {
        codex: {
          command: '(codex() { agy; }); [[ -n "$MODE" && agy == "$MODE" ]]; codex',
          resume: null,
        },
        aliased: { command: `alias agy='${variable}="${work}" agy'\nagy --server`, resume: null },
        sourced: { command: 'source ./profile && agy --server', resume: null },
        formatted: { command: `printf -v ${variable} '%s' "${work}"; agy --server`, resume: null },
        afterCase: {
          command: `case local in local) declare -gx ${variable}="${work}" ;; esac | cat; agy --server`,
          resume: null,
        },
        afterLoop: {
          command: `true | while true; do export ${variable}="${work}"; break; done; agy`,
          resume: null,
        },
        afterSubshell: { command: `(echo /work) | read ${variable}; agy --server`, resume: null },
        callback: {
          command: `change() { declare -gx ${variable}="${work}"; }; mapfile -C change -c 1 items <<< line; agy`,
          resume: null,
        },
        branchExit: { command: 'if test -n "$MODE"; then exit; agy; fi', resume: null },
        interactivePipe: { command: `{ set -n; ${variable}="${work}" agy; } | cat`, resume: null },
        redirectedGroup: {
          command: `{ declare -gx ${variable}="${work}"; } </missing; agy`,
          resume: null,
        },
        redirectedCall: {
          command: `setup() { declare -gx ${variable}="${work}"; }; setup </missing; agy`,
          resume: null,
        },
        aliasExit: { command: 'alias quit=exit\nquit; agy', resume: null },
        aliasExec: {
          command: `alias start='${variable}="${work}" exec agy'\nstart; ${variable}=/wrong agy`,
          resume: null,
        },
        failedFunction: {
          command: `bash -ec 'run() { false; ${variable}="/unused" agy; }; run'`,
          resume: null,
        },
        quotedItems: {
          command: `for a in x; do for b in "two words"; do break 2; done; agy; done; ${variable}="${work}" agy`,
          resume: null,
        },
        arrayInput: { command: `mapfile -t ${variable} <<< /work; agy`, resume: null },
        pattern: { command: `exec /tools/[ab]/agy; ${variable}="${work}" agy`, resume: null },
        debugTrap: { command: `trap '${variable}=/other' DEBUG; agy`, resume: null },
        append: { command: `declare -n ref=${variable}; export ref+=/work; agy`, resume: null },
        successful: {
          command: `exec "${process.execPath.replaceAll('\\', '/')}" -v; agy`,
          resume: null,
        },
        execfail: {
          command: `bash -O execfail -c 'exec "${process.execPath.replaceAll('\\', '/')}" -v; agy'`,
          resume: null,
        },
        missingAgy: {
          command: `exec /missing/agy; ${variable}="${work}" agy --server`,
          resume: null,
        },
        chain: {
          command: `exec /missing && agy || ${variable}="${work}" agy`,
          resume: null,
        },
        conditionalCall: { command: 'run() { return; agy; }; true && run', resume: null },
        options: { command: `getopts a ${variable} -a; agy`, resume: null },
        fallback: { command: `exec /missing; ${variable}="${work}" agy --server`, resume: null },
        replaced: {
          command: `${variable}="${work}" exec agy; ${variable}=/wrong agy`,
          resume: null,
        },
        afterArithmetic: { command: `( ((${variable}=42)) ); agy --server`, resume: null },
        insideLoop: { command: `echo work | while read ${variable}; do agy; done`, resume: null },
        claude: { command: 'agents=(agy); (( agy + 1 )); claude', resume: null },
        background: { command: `declare -gx ${variable}="${work}" & wait; agy`, resume: null },
        pipeline: { command: `declare -gx ${variable}="${work}" | cat; agy`, resume: null },
        loop: { command: `true | for ${variable} in "${work}"; do :; done; agy`, resume: null },
        wrapped: { command: `sh -c '${variable}="${work}" exec agy --server'`, resume: null },
        skipped: { command: 'if false; then agy() { codex; }; fi; agy', resume: null },
        work: { command: `run() { local ${variable}="${work}"; agy; }; run`, resume: null },
        returned: {
          command: `setup() { return; declare -gx ${variable}="${work}"; }; setup; agy --server`,
          resume: null,
        },
        global: {
          command: `setup() { declare -gx ${variable}="${work}"; }; setup; agy --server`,
          resume: null,
        },
        other: { command: `(export ${variable}="${work}"); agy`, resume: null },
      },
    });
    const check = (profile: string) => client.request('install.status', { profile });
    expect(await check('codex')).toMatchObject([{ agent: 'codex' }]);
    expect(await check('work')).toMatchObject([
      { agent: 'gemini', configDir: join(work, '.gemini', 'config') },
    ]);
    expect(await check('claude')).toMatchObject([{ agent: 'claude' }]);
    expect(await check('background')).toMatchObject([
      { agent: 'gemini', configDir: join(home, '.gemini', 'config') },
    ]);
    expect(await check('pipeline')).toMatchObject([
      { agent: 'gemini', configDir: join(home, '.gemini', 'config') },
    ]);
    expect(await check('aliased')).toMatchObject([
      { agent: 'gemini', configDir: '', problem: expect.stringContaining('--config-dir') },
    ]);
    expect(await check('sourced')).toMatchObject([
      { agent: 'gemini', configDir: '', problem: expect.stringContaining('--config-dir') },
    ]);
    expect(await check('formatted')).toMatchObject([
      { agent: 'gemini', configDir: '', problem: expect.stringContaining('--config-dir') },
    ]);
    expect(await check('afterCase')).toMatchObject([
      { agent: 'gemini', configDir: join(home, '.gemini', 'config'), hooks: false },
    ]);
    expect(await check('afterLoop')).toMatchObject([
      { agent: 'gemini', configDir: join(home, '.gemini', 'config'), hooks: false },
    ]);
    expect(await check('afterSubshell')).toMatchObject([
      { agent: 'gemini', configDir: join(home, '.gemini', 'config'), hooks: false },
    ]);
    expect(await check('branchExit')).toEqual([]);
    expect(await check('interactivePipe')).toMatchObject([
      { agent: 'gemini', configDir: join(work, '.gemini', 'config') },
    ]);
    expect(await check('aliasExit')).toEqual([]);
    expect(await check('aliasExec')).toMatchObject([
      { agent: 'gemini', configDir: join(work, '.gemini', 'config') },
    ]);
    expect(await check('failedFunction')).toEqual([]);
    expect(await check('quotedItems')).toMatchObject([
      { agent: 'gemini', configDir: join(work, '.gemini', 'config') },
    ]);
    expect(await check('conditionalCall')).toEqual([]);
    for (const profile of [
      'debugTrap',
      'append',
      'options',
      'arrayInput',
      'pattern',
      'callback',
      'redirectedGroup',
      'redirectedCall',
    ]) {
      expect(await check(profile)).toMatchObject([
        { agent: 'gemini', configDir: '', problem: expect.stringContaining('--config-dir') },
      ]);
    }
    expect(await check('successful')).toEqual([]);
    expect(await check('execfail')).toEqual([]);
    expect(await check('missingAgy')).toMatchObject([
      { agent: 'gemini', configDir: join(work, '.gemini', 'config') },
    ]);
    expect(await check('chain')).toMatchObject([
      { agent: 'gemini', configDir: join(work, '.gemini', 'config') },
    ]);
    expect(await check('fallback')).toMatchObject([
      { agent: 'gemini', configDir: join(work, '.gemini', 'config') },
    ]);
    expect(await check('replaced')).toMatchObject([
      { agent: 'gemini', configDir: join(work, '.gemini', 'config') },
    ]);
    expect(await check('afterArithmetic')).toMatchObject([
      { agent: 'gemini', configDir: join(home, '.gemini', 'config'), hooks: false },
    ]);
    expect(await check('insideLoop')).toMatchObject([
      { agent: 'gemini', configDir: '', problem: expect.stringContaining('--config-dir') },
    ]);
    expect(await check('loop')).toMatchObject([
      { agent: 'gemini', configDir: join(home, '.gemini', 'config'), hooks: false },
    ]);
    expect(await check('wrapped')).toMatchObject([
      { agent: 'gemini', configDir: join(work, '.gemini', 'config') },
    ]);
    expect(await check('skipped')).toMatchObject([
      { agent: 'gemini', configDir: join(home, '.gemini', 'config') },
    ]);
    expect(await check('returned')).toMatchObject([
      { agent: 'gemini', configDir: join(home, '.gemini', 'config') },
    ]);
    expect(await check('global')).toMatchObject([
      { agent: 'gemini', configDir: join(work, '.gemini', 'config') },
    ]);
    expect(await check('other')).toMatchObject([
      { agent: 'gemini', configDir: join(home, '.gemini', 'config') },
    ]);
  });

  it.skipIf(process.platform === 'win32')(
    'chooses Gemini setup in Zsh from the final pipeline stage',
    async () => {
      await restartDaemon(undefined, { env: { ...daemonEnv(), PATH: home, SHELL: '/bin/zsh' } });
      const work = join(home, 'work home');
      await setConfig({
        agents: {
          codex: { command: 'agents=(agy --server); codex', resume: null },
          claude: { command: '[[ -n "$HOME" && agy == "$MODE" ]]; claude', resume: null },
          evaluated: { command: 'eval "$SETUP"; agy --server', resume: null },
          literal: { command: `eval 'typeset -gx HOME="${work}"'; agy --server`, resume: null },
          isolated: { command: `typeset -gx HOME="${work}" | cat; agy --server`, resume: null },
          changed: { command: `true | typeset -gx HOME="${work}"; agy --server`, resume: null },
          dynamic: { command: 'print /work | read -r HOME; agy --server', resume: null },
        },
      });
      const check = (profile: string) => client.request('install.status', { profile });
      for (const profile of ['codex', 'claude'])
        expect(await check(profile)).toMatchObject([{ agent: profile }]);
      expect(await check('evaluated')).toMatchObject([
        { agent: 'gemini', configDir: '', problem: expect.stringContaining('--config-dir') },
      ]);
      expect(await check('literal')).toMatchObject([
        { agent: 'gemini', configDir: join(work, '.gemini', 'config') },
      ]);
      expect(await check('isolated')).toMatchObject([
        { configDir: join(home, '.gemini', 'config') },
      ]);
      expect(await check('changed')).toMatchObject([
        { configDir: join(work, '.gemini', 'config') },
      ]);
      expect(await check('dynamic')).toMatchObject([
        { agent: 'gemini', configDir: '', problem: expect.stringContaining('--config-dir') },
      ]);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'chooses Gemini setup in Zsh after alias expansion',
    async () => {
      await restartDaemon(undefined, { env: { ...daemonEnv(), PATH: home, SHELL: '/bin/zsh' } });
      const work = join(home, 'work home');
      await setConfig({
        agents: {
          codex: { command: 'alias agy=codex\nagy', resume: null },
          work: { command: `alias agy='HOME="${work}" agy'\nagy --server`, resume: null },
        },
      });
      expect(await client.request('install.status', { profile: 'codex' })).toMatchObject([
        { agent: 'codex' },
      ]);
      expect(await client.request('install.status', { profile: 'work' })).toMatchObject([
        { agent: 'gemini', configDir: join(work, '.gemini', 'config') },
      ]);
    },
  );

  it('connects Gemini in the profile home and refuses to guess a dynamic home', async () => {
    const work = join(home, 'work home');
    const variable = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
    await restartDaemon(undefined, { env: { ...daemonEnv(), PATH: home } });
    await setConfig({
      agents: {
        work: { command: `${variable}="${work}" agy --server`, resume: null },
        chained: {
          command: `bash -c 'HOME="${slashed(work)}" ${variable}=~/account agy --server'`,
          resume: null,
        },
        split: {
          command: `env -S '${variable}="${slashed(work)}" FLAG=1' agy --server`,
          resume: null,
        },
        conditional: {
          command: `if test -n "$WORK"; then declare -x ${variable}="${work}"; fi; agy --server`,
          resume: null,
        },
        loop: {
          command: `for ${variable} in "${work}" "${home}"; do agy --server; done`,
          resume: null,
        },
        cleared: { command: 'exec -c agy --server', resume: null },
        reset: { command: 'env -vi agy --server', resume: null },
        quotedSlash: { command: `${variable}=~"/other" agy --server`, resume: null },
        quoted: { command: `${variable}='~/other' agy --server`, resume: null },
        dynamic: { command: `env ${variable}="$WORK_HOME" agy --server`, resume: null },
        unset: { command: `env -u ${variable} agy --server`, resume: null },
        nested: {
          command: `env -u ${variable} bash -c 'declare ${variable}="${work}"; agy --server'`,
          resume: null,
        },
        reference: {
          command: `bash -c 'declare -n ref=${variable}; ref=/work; agy --server'`,
          resume: null,
        },
        arithmetic: { command: `bash -c 'let ${variable}=42; agy --server'`, resume: null },
        integer: {
          command: `bash -c 'declare -i count=0; count="${variable}=42"; agy --server'`,
          resume: null,
        },
        formattedInteger: {
          command: `bash -c 'declare -i n; printf -v n %s "${variable}=42"; agy --server'`,
          resume: null,
        },
        readInteger: {
          command: `bash -c 'declare -i n; read n <<< "${variable}=42"; agy --server'`,
          resume: null,
        },
        selection: {
          command: `ksh93 -c 'select ${variable} in /one /two; do agy --server; done'`,
          resume: null,
        },
        unexported: {
          command: `bash -c 'export -n ${variable}; declare ${variable}="${work}"; agy --server'`,
          resume: null,
        },
        exported: { command: `export ${variable}="$WORK_HOME" && agy --server`, resume: null },
      },
    });
    const check = (profile: string) => client.request('install.status', { profile });
    const target = { agent: 'gemini', configDir: join(work, '.gemini', 'config') } as const;
    expect(await check('work')).toMatchObject([{ ...target, hooks: false }]);
    expect(await client.request('install.run', target)).toMatchObject({ ...target, hooks: true });
    expect(await check('work')).toMatchObject([{ ...target, hooks: true }]);
    expect(await check('split')).toMatchObject([{ ...target, hooks: true }]);
    const account = { ...target, configDir: join(work, 'account', '.gemini', 'config') };
    expect(await check('chained')).toMatchObject([{ ...account, hooks: false }]);
    await client.request('install.run', account);
    expect(await check('chained')).toMatchObject([{ ...account, hooks: true }]);
    expect(existsSync(join(home, 'account', '.gemini'))).toBe(false);
    expect(existsSync(join(home, '.gemini'))).toBe(false);
    for (const name of [
      'dynamic',
      'unset',
      'unexported',
      'nested',
      'arithmetic',
      'integer',
      'formattedInteger',
      'readInteger',
      'reference',
      'selection',
      'exported',
      'cleared',
      'reset',
      'quotedSlash',
      'quoted',
      'conditional',
      'loop',
    ]) {
      expect(await check(name)).toMatchObject([
        { agent: 'gemini', configDir: '', problem: expect.stringContaining('--config-dir') },
      ]);
    }
  });

  it.skipIf(process.platform === 'win32')(
    'connects Gemini in the home decoded by env -S',
    async () => {
      await restartDaemon(undefined, { env: { ...daemonEnv(), PATH: home } });
      await setConfig({
        agents: {
          work: { command: `env -S 'HOME="${home}/work\\ttools" agy --server'`, resume: null },
        },
      });
      const [status] = await client.request('install.status', { profile: 'work' });
      const configDir = join(home, 'work\ttools', '.gemini', 'config');
      expect(status).toMatchObject({ agent: 'gemini', configDir });
      await client.request('install.run', { agent: 'gemini', configDir: status!.configDir });
      expect(existsSync(join(configDir, 'hooks.json'))).toBe(true);
      expect(existsSync(join(home, 'workttools'))).toBe(false);
    },
  );

  it('keeps Bash aliases for Codex out of Gemini setup', async () => {
    await restartDaemon(undefined, { env: { ...daemonEnv(), PATH: home, SHELL: '/bin/bash' } });
    const command = 'alias agy=codex\nagy';
    await setConfig({
      agents: {
        codex: { command, resume: null },
        custom: { command, resume: null },
        interactive: { command: `bash -ic '${command}'`, resume: null },
        conditional: {
          command: 'alias agy=codex\ntest -n "$RUN" && unalias agy\nagy',
          resume: null,
        },
        native: { command: 'alias agy=codex\ncommand agy --server', resume: null },
      },
    });
    const check = (profile: string) => client.request('install.status', { profile });
    expect(await check('codex')).toMatchObject([{ agent: 'codex' }]);
    expect(await check('custom')).toEqual([]);
    expect(await check('interactive')).toEqual([]);
    expect(await check('conditional')).toMatchObject([
      { configDir: '', problem: expect.stringContaining('--config-dir') },
    ]);
    expect(await check('native')).toMatchObject([{ agent: 'gemini' }]);
  });

  it('uses the Gemini home after a trailing-space Bash alias', async () => {
    const work = join(home, 'work home');
    const variable = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
    await restartDaemon(undefined, { env: { ...daemonEnv(), PATH: home, SHELL: '/bin/bash' } });
    await setConfig({
      agents: {
        dynamic: {
          command: `alias run='env ' agy='${variable}=$OTHER agy'\nrun agy`,
          resume: null,
        },
        work: {
          command: `alias run='env ' work='${variable}="${work}"'\nrun work agy --server`,
          resume: null,
        },
      },
    });
    expect(await client.request('install.status', { profile: 'work' })).toMatchObject([
      { agent: 'gemini', configDir: join(work, '.gemini', 'config') },
    ]);
    expect(await client.request('install.status', { profile: 'dynamic' })).toMatchObject([
      { agent: 'gemini', configDir: '', problem: expect.stringContaining('--config-dir') },
    ]);
  });

  it('keeps Gemini callbacks on the running daemon when the profile changes home', async () => {
    const work = join(home, 'work home');
    const variable = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
    const probe = join(home, 'callback.cjs');
    writeFileSync(probe, 'console.log(JSON.stringify(process.env))');
    await restartDaemon(undefined, {
      env: { ...daemonEnv(), PATH: home },
      cliCommand: { command: process.execPath, args: [probe], env: { ELECTRON_RUN_AS_NODE: '1' } },
    });
    await setConfig({
      agents: { work: { command: `${variable}="${work}" agy --server`, resume: null } },
    });
    const target = { agent: 'gemini', configDir: join(work, '.gemini', 'config') } as const;
    const ready = { ...target, hooks: true, mcp: true };
    expect(await client.request('install.run', target)).toMatchObject(ready);
    expect(await client.request('install.status', { profile: 'work' })).toMatchObject([ready]);
    expect(await client.request('install.status', { agent: 'gemini' })).toContainEqual(
      expect.objectContaining(ready),
    );
    const read = (file: string) => JSON.parse(readFileSync(join(target.configDir, file), 'utf8'));
    const hook = read('hooks.json').sessionhub.SessionStart[0].command;
    const mcp = read('mcp_config.json').mcpServers.sessionhub;
    const env = { HOME: work, USERPROFILE: work, SystemRoot: process.env.SystemRoot };
    const outputs = [
      execSync(hook, { env, encoding: 'utf8', timeout: 10000 }),
      execFileSync(mcp.command, mcp.args, {
        env: { ...env, ...mcp.env },
        encoding: 'utf8',
        timeout: 10000,
      }),
    ];
    for (const output of outputs) {
      const callback = JSON.parse(output);
      expect(callback).toMatchObject({ ELECTRON_RUN_AS_NODE: '1', [variable]: work });
      const resolved = resolvePaths(callback);
      expect(resolved.socket).toBe(paths.socket);
      expect(resolved.config).toBe(paths.config);
      expect(resolved.spool).toBe(paths.spool);
      const connection = await connectToDaemon(resolved, 2000);
      try {
        expect(await connection.request('install.status', target)).toMatchObject([ready]);
      } finally {
        connection.close();
      }
    }
  });

  it('lists distinct Gemini profile folders and targets repair and removal to one folder', async () => {
    await restartDaemon(undefined, { env: { ...daemonEnv(), PATH: home } });
    const variable = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
    const work = join(home, 'work');
    const other = join(home, 'other');
    const profile = (folder: string) => ({
      command: `${variable}="${folder}" agy --server`,
      resume: null,
    });
    await setConfig({
      agents: {
        work: profile(work),
        alias: profile(work + '/.'),
        other: profile(other),
        dynamic: profile('$WORK_HOME'),
        codex: { command: 'agy() { echo no; }; codex', resume: null },
        claude: {
          command: 'case "$MODE" in local) echo ok ;; agy) echo no ;; esac; claude',
          resume: null,
        },
      },
    });
    const target = (folder: string) =>
      ({ agent: 'gemini', configDir: join(folder, '.gemini', 'config') }) as const;
    const list = () => client.request('install.status', { agent: 'gemini' });
    const selected = target(work);
    await client.request('install.run', selected);
    const all = await list();
    expect(all).toHaveLength(2);
    expect(all).toContainEqual(expect.objectContaining({ ...selected, hooks: true }));
    expect(all).toContainEqual(expect.objectContaining({ ...target(other), managed: false }));
    expect(await client.request('install.status', target(home))).toMatchObject([
      { ...target(home), managed: false },
    ]);
    await client.request('install.run', target(home));
    expect(await list()).toHaveLength(3);
    const record = join(target(home).configDir, '.sessionhub.json');
    const original = readFileSync(record);
    writeFileSync(record, '{');
    const problem = expect.stringContaining('.sessionhub.json');
    expect(await list()).toContainEqual(
      expect.objectContaining({ ...target(home), managed: false, problem }),
    );
    expect((await client.request('install.run', target(home))).problem).toEqual(problem);
    expect((await client.request('install.remove', target(home))).problem).toEqual(problem);
    expect(readFileSync(record, 'utf8')).toBe('{');
    writeFileSync(record, original);
    rmSync(join(selected.configDir, 'hooks.json'));
    expect((await list()).find((status) => status.configDir === selected.configDir)?.hooks).toBe(
      false,
    );
    expect((await client.request('install.run', selected)).hooks).toBe(true);
    expect((await client.request('install.remove', selected)).managed).toBe(false);
    expect(await client.request('install.status', target(home))).toMatchObject([
      { ...target(home), hooks: true },
    ]);
  });

  it('checks the chosen profile before launch without guessing a dynamic home', async () => {
    const dir = join(home, 'work');
    await setConfig({
      defaultAgent: 'work',
      agents: {
        work: { command: `env CODEX_HOME="${dir}" codex`, resume: null },
        dynamic: { command: 'CODEX_HOME="$ROOT/work" codex', resume: null },
        other: { command: 'custom', resume: null },
        team: { command: 'CLAUDE_CONFIG_DIR=~/team claude', resume: null },
        isolated: { command: 'env HOME=/tmp/user codex', resume: null },
        custom: { command: 'HOME=/tmp/user claude', resume: null },
        codex: { command: 'export CODEX_HOME=/work/codex && codex', resume: null },
        claude: { command: 'export CLAUDE_CONFIG_DIR=/work/team && claude', resume: null },
      },
    });
    const check = (profile: string) => client.request('install.status', { profile });
    expect(await check('')).toMatchObject([{ agent: 'codex', configDir: dir, hooks: false }]);
    expect(existsSync(dir)).toBe(false);
    await client.request('install.run', { agent: 'codex', configDir: dir });
    expect(await check('work')).toMatchObject([
      { agent: 'codex', hooks: true, skills: true, mcp: true },
    ]);
    expect(await check('team')).toMatchObject([
      { agent: 'claude', configDir: join(home, 'team'), skills: false },
    ]);
    expect(await check('dynamic')).toMatchObject([
      { agent: 'codex', configDir: '', problem: expect.any(String) },
    ]);
    expect(await check('other')).toEqual([]);
    for (const name of ['isolated', 'custom', 'claude', 'codex'])
      expect
        .soft(await check(name))
        .toMatchObject([{ configDir: '', problem: expect.any(String) }]);
    expect(await client.request('install.status', { agent: 'both' })).toContainEqual(
      expect.objectContaining({ configDir: join(home, 'team') }),
    );
    expect(await client.request('install.status', { agent: 'both' })).toContainEqual(
      expect.objectContaining({ configDir: dir, available: expect.any(Boolean) }),
    );
  });

  it('includes extra Codex folders once alongside discovered homes', async () => {
    const extra = join(home, '.codex-work');
    const standard = join(home, '.codex');
    await setConfig({ codexConfigDirs: ['~/.codex-work', extra, standard] });
    const list = async () =>
      (await client.request('install.status', { agent: 'both' }))
        .filter((status) => status.agent === 'codex')
        .map((status) => status.configDir);
    expect((await list()).sort()).toEqual([standard, extra].sort());
    expect(existsSync(extra)).toBe(false);
    await setConfig({ codexConfigDirs: [] });
    expect(await list()).toEqual([standard]);
  });

  it('keeps the managed Codex path when an extra folder is a symlink to it', async () => {
    const configDir = join(home, '.codex-work');
    const alias = join(home, '.codex-alias');
    const installed = await client.request('install.run', { agent: 'codex', configDir });
    symlinkSync(configDir, alias, 'dir');
    await setConfig({ codexConfigDirs: [alias] });
    const statuses = await client.request('install.status', { agent: 'both' });
    const rows = statuses.filter(
      (status) => status.agent === 'codex' && [configDir, alias].includes(status.configDir),
    );
    expect(rows).toEqual([expect.objectContaining(installed)]);
  });

  it('lists an installed Codex home without a profile until removal', async () => {
    const params = { agent: 'codex' as const, configDir: join(home, '.codex-work') };
    await client.request('install.run', params);
    const list = () => client.request('install.status', { agent: 'both' });
    expect(await list()).toContainEqual(expect.objectContaining(params));
    await client.request('install.remove', params);
    expect(await list()).not.toContainEqual(expect.objectContaining(params));
  });

  it('installs, checks and removes Codex without a Claude configuration', async () => {
    const params = { agent: 'codex' as const, configDir: '~/.codex' };
    const installed = await client.request('install.run', params);
    expect(installed).toMatchObject({
      agent: 'codex',
      configDir: join(home, '.codex'),
      hooks: true,
      skills: true,
      mcp: true,
    });
    expect(await client.request('install.status', { agent: 'codex' })).toEqual([installed]);
    expect(await client.request('install.remove', params)).toMatchObject({
      hooks: false,
      skills: false,
      mcp: false,
    });
    expect(existsSync(join(home, '.claude'))).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('recognizes a custom Codex profile in Fish', async () => {
    await restartDaemon(undefined, { env: { ...daemonEnv(), SHELL: '/bin/fish' } });
    await setConfig({ agents: { work: { command: 'PROFILE=a`b codex', resume: null } } });
    expect(daemon.sessions.isCodex('work')).toBe(true);
  });

  describe('an agent that does not report after its start', () => {
    const useAgent = (command: string, resume: string | null = null) =>
      setConfig({ agents: { work: { command, resume } }, defaultAgent: 'work' });
    const start = async (command: string) => {
      await useAgent(command);
      return client.request('sessions.create', { cwd: repo });
    };
    const shown = async (id: string) =>
      (await client.request('sessions.list', {})).find((session) => session.id === id)!;
    const running = (id: string) => {
      const terminal = daemon.sessions.agentTerminal(id);
      return !!terminal && daemon.host.buffer(terminal.id).includes('fake agent ready');
    };
    /** Sends a hook of the agent, once that agent runs. */
    const report = async (id: string, event = 'SessionStart', payload = {}) => {
      await waitFor(() => running(id));
      await client.request(
        'hooks.event',
        hookEvent(event, { session_id: 'native', ...payload }, { sessionEnv: id }),
      );
    };
    const agentExits = (terminalId: string) =>
      vi.waitFor(async () => {
        await daemon.host.refreshForeground();
        expect(daemon.host.runsJob(terminalId)).toBe(false);
      }, 5000);
    /** Lets the time of the starts run out, once the agent of each session in `ids` runs. */
    const timeRunsOut = async (...ids: string[]) => {
      await waitFor(() => ids.every(running));
      await daemon.sessions.expireStarts(Date.now() + START_REPORT_MS);
    };

    it('needs the owner until its first hook, and alerts once', async () => {
      const alerts: SessionAlert[] = [];
      client.on('session.alert', (alert) => alerts.push(alert));
      const session = await start(fakeClaude(home));
      await waitFor(() => running(session.id));
      await daemon.sessions.expireStarts(Date.now());
      expect((await shown(session.id)).state).toBe('starting');
      await timeRunsOut(session.id);
      expect(await shown(session.id)).toMatchObject({
        state: 'needs_you',
        attention: expect.stringContaining('trust prompt'),
        attentionKind: 'startup',
      });
      const overview = await client.request('overview.get', { sessionId: session.id });
      expect(overview.session.state).toBe('needs_you');
      await vi.waitFor(() => expect(alerts).toHaveLength(1));
      expect(alerts[0]).toMatchObject({
        sessionId: session.id,
        body: expect.stringContaining('trust prompt'),
      });
      await timeRunsOut(session.id);
      await report(session.id);
      expect(await shown(session.id)).toMatchObject({ state: 'idle', attention: null });
      expect(alerts).toHaveLength(1);
    });

    it('does not need the owner when it reported in time', async () => {
      const session = await start(fakeClaude(home));
      await report(session.id);
      await timeRunsOut(session.id);
      expect(await shown(session.id)).toMatchObject({ state: 'idle', attention: null });
    });

    it('does not need the owner when its first hook leaves the session starting', async () => {
      const session = await start(fakeClaude(home));
      await report(session.id, 'Notification', { notification_type: 'other' });
      expect(daemon.sessions.get(session.id)).toMatchObject({ state: 'starting', hooksSeen: true });
      await timeRunsOut(session.id);
      expect((await shown(session.id)).state).toBe('starting');
    });

    it('needs the owner when it hangs again after a restart of the daemon', async () => {
      const session = await start(fakeClaude(home));
      await restartDaemon();
      await waitFor(() => !daemon.sessions.get(session.id).needsReopen);
      expect(daemon.sessions.get(session.id).state).toBe('idle');
      await timeRunsOut(session.id);
      expect(await shown(session.id)).toMatchObject({
        state: 'needs_you',
        attentionKind: 'startup',
      });
    });

    it('follows the command that started, not a profile that changed meanwhile', async () => {
      writeFileSync(join(home, '.bashrc'), 'sleep 1\n');
      await restartDaemon(undefined, { env: { ...daemonEnv(), SHELL: '/bin/bash' } });
      await useAgent(fakeClaude(home));
      const starting = client.request('sessions.create', { cwd: repo });
      await waitFor(() =>
        daemon.store.listSessions().some(({ id }) => daemon.sessions.agentTerminal(id)),
      );
      await useAgent(fakeAgentCommand);
      const session = await starting;
      await timeRunsOut(session.id);
      expect((await shown(session.id)).state).toBe('needs_you');
    });

    it('does not need the owner when the agent has no hooks', async () => {
      const session = await start(fakeAgentCommand);
      await timeRunsOut(session.id);
      expect((await shown(session.id)).state).toBe('starting');
    });

    it('needs the owner for a Codex with a prompt, but not for one that waits for a prompt', async () => {
      const waiting = await start(`${fakeCodex(home)} ${fakeAgent}`);
      const prompted = await client.request('sessions.create', { cwd: repo, prompt: 'Ship it.' });
      await timeRunsOut(waiting.id, prompted.id);
      expect((await shown(prompted.id)).state).toBe('needs_you');
      expect((await shown(waiting.id)).state).toBe('starting');
    });

    it('needs the owner for a Codex whose profile has the prompt', async () => {
      const session = await start(`${fakeCodex(home)} ${fakeAgent} -- 'Review the changes'`);
      await timeRunsOut(session.id);
      expect((await shown(session.id)).state).toBe('needs_you');
    });

    it('does not need the owner while no agent runs', async () => {
      const session = await start(fakeClaude(home));
      const terminal = daemon.sessions.agentTerminal(session.id)!;
      await timeRunsOut(session.id);
      expect((await shown(session.id)).state).toBe('needs_you');
      daemon.host.write(terminal.id, 'quit\r');
      await agentExits(terminal.id);
      await timeRunsOut();
      expect((await shown(session.id)).state).toBe('starting');
      expect(daemon.sessions.overdueStarts()).toEqual([]);
    });

    it('gets no notice when its agent exits before the time runs out', async () => {
      const command = join(home, 'claude');
      writeFileSync(command, '#!/bin/sh\necho gone\n', { mode: 0o755 });
      const session = await start(slashed(command));
      const terminal = daemon.sessions.agentTerminal(session.id)!;
      await waitFor(() => daemon.host.buffer(terminal.id).includes('gone'));
      await agentExits(terminal.id);
      await timeRunsOut();
      expect((await shown(session.id)).state).toBe('starting');
      const activity = daemon.store.activityOf([session.id]);
      expect(activity.filter((entry) => /trust prompt/.test(entry.text))).toEqual([]);
    });

    it('needs the owner while a wait on outside work goes on, and keeps the wait', async () => {
      const command = fakeClaude(home);
      await useAgent(command, `${command} --resume {id}`);
      const session = await client.request('sessions.create', { cwd: repo });
      await waitFor(() => running(session.id));
      const wait = { state: 'waiting', attention: 'CI on #5', waitingSince: Date.now() } as const;
      daemon.store.updateSession(session.id, { ...wait, agentSessionId: 'native' });
      await restartDaemon();
      await timeRunsOut(session.id);
      expect(await shown(session.id)).toMatchObject({
        state: 'needs_you',
        attentionKind: 'startup',
      });
      expect(daemon.sessions.get(session.id)).toMatchObject(wait);
      await report(session.id);
      expect(await shown(session.id)).toMatchObject(wait);
    });

    it('keeps a review request visible, and still alerts', async () => {
      const alerts: SessionAlert[] = [];
      const session = await start(fakeClaude(home));
      await restartDaemon();
      client.on('session.alert', (alert) => alerts.push(alert));
      await waitFor(() => !daemon.sessions.get(session.id).needsReopen);
      const review = { attention: 'widgets #5: lint failed', attentionKind: 'review' } as const;
      vi.spyOn(daemon.reviews, 'asShown').mockImplementation((sessions) =>
        sessions.map((one) =>
          one.state === 'idle' ? { ...one, ...review, state: 'needs_you' } : one,
        ),
      );
      await timeRunsOut(session.id);
      expect(await shown(session.id)).toMatchObject(review);
      await vi.waitFor(() => expect(alerts).toHaveLength(1));
      expect(alerts[0]!.body).toContain('trust prompt');
    });

    it('alerts about a start while a review that is stored needs the owner', async () => {
      const alerts: SessionAlert[] = [];
      client.on('session.alert', (alert) => alerts.push(alert));
      const session = await start(fakeClaude(home));
      const review = {
        state: 'needs_you',
        attention: 'New comment',
        attentionKind: 'review',
      } as const;
      daemon.store.updateSession(session.id, review);
      await timeRunsOut(session.id);
      expect(await shown(session.id)).toMatchObject(review);
      await vi.waitFor(() => expect(alerts).toHaveLength(1));
      expect(alerts[0]!.body).toContain('trust prompt');
      daemon.store.updateSession(session.id, {
        state: 'idle',
        attention: null,
        attentionKind: null,
      });
      expect((await shown(session.id)).attentionKind).toBe('startup');
    });

    it('alerts once about a start while a wait is overdue, and keeps the reminder', async () => {
      const alerts: SessionAlert[] = [];
      client.on('session.alert', (alert) => alerts.push(alert));
      const session = await start(fakeClaude(home));
      const overdue = {
        state: 'needs_you',
        attention: 'Waited an hour on CI',
        attentionKind: 'overdue',
      } as const;
      daemon.store.updateSession(session.id, overdue);
      daemon.notifier.changed('sessions');
      await timeRunsOut(session.id);
      expect(await shown(session.id)).toMatchObject(overdue);
      await vi.waitFor(() => expect(alerts).toHaveLength(2));
      const passes = vi.spyOn(daemon.sessions, 'overdueStarts');
      daemon.notifier.changed('sessions');
      await vi.waitFor(() => expect(passes).toHaveBeenCalled());
      await shown(session.id);
      expect(alerts.map(({ body }) => body)).toEqual([
        'Waited an hour on CI',
        expect.stringContaining('trust prompt'),
      ]);
    });

    it('alerts about the start, not about a dialog of the agent before it', async () => {
      const alerts: SessionAlert[] = [];
      client.on('session.alert', (alert) => alerts.push(alert));
      const session = await start(fakeClaude(home));
      vi.spyOn(daemon.claude, 'pendingToolPrompts').mockReturnValue(new Map([['old', null]]));
      await timeRunsOut(session.id);
      await vi.waitFor(() => expect(alerts).toHaveLength(1));
      expect(alerts[0]!.body).toContain('trust prompt');
    });

    it('needs the owner for an agent that replaces the shell', async () => {
      const session = await start(`exec ${fakeClaude(home)}`);
      await timeRunsOut(session.id);
      expect((await shown(session.id)).state).toBe('needs_you');
    });

    it('does not need the owner when an exec leaves the shell in place', async () => {
      await restartDaemon(undefined, { env: { ...daemonEnv(), SHELL: '/bin/bash' } });
      const session = await start(`exec ${slashed(join(home, 'missing', 'claude'))}`);
      const terminal = daemon.sessions.agentTerminal(session.id)!;
      await waitFor(() => oneLine(daemon.host.buffer(terminal.id)).includes('No such file'));
      await agentExits(terminal.id);
      await timeRunsOut();
      expect((await shown(session.id)).state).toBe('starting');
    });

    it.skipIf(windowsLacks('process groups'))(
      'does not need the owner while another job runs in the terminal of an agent that exited',
      async () => {
        const session = await start(fakeClaude(home));
        const terminal = daemon.sessions.agentTerminal(session.id)!;
        await waitFor(() => running(session.id));
        await daemon.sessions.expireStarts(Date.now());
        daemon.host.write(terminal.id, 'quit\r');
        await agentExits(terminal.id);
        daemon.host.write(terminal.id, `${fakeAgentCommand} --other-job\r`);
        await waitForAgentArgs(() =>
          daemon.host.buffer(terminal.id).split('--other-job').slice(1).join(''),
        );
        await timeRunsOut();
        expect(daemon.host.runsJob(terminal.id)).toBe(true);
        expect((await shown(session.id)).state).toBe('starting');
      },
    );

    it('shows as ended once the session stops', async () => {
      const session = await start(fakeClaude(home));
      await timeRunsOut(session.id);
      await client.request('sessions.stop', { sessionId: session.id });
      await timeRunsOut();
      expect((await shown(session.id)).state).toBe('ended');
      const activity = daemon.store.activityOf([session.id]);
      expect(activity.filter((entry) => /trust prompt/.test(entry.text))).toHaveLength(1);
    });
  });

  it('keeps an exec Codex profile visible to foreground checks and hooks', async () => {
    const command = fakeCodex(home);
    writeFileSync(join(home, '.bashrc'), 'CODEX_PROFILE=work\n');
    await restartDaemon(undefined, { env: { ...daemonEnv(), SHELL: '/bin/bash' } });
    await setConfig({
      agents: {
        work: {
          command: `exec ${command} ${fakeAgent} --profile "$CODEX_PROFILE" # work profile`,
          resume: null,
        },
      },
      defaultAgent: 'work',
    });
    const { session, terminal } = await startSession();
    await waitForAgentArgs(() => daemon.host.buffer(terminal.id));
    expect(daemon.host.buffer(terminal.id)).toContain('args: ["--profile","work","--no-daemon"]');
    await client.request(
      'hooks.event',
      hookEvent(
        'SessionStart',
        { session_id: 'native' },
        { agent: 'codex', sessionEnv: session.id },
      ),
    );
    expect(daemon.sessions.tracksTurns(session.id)).toBe(true);
  });

  it('discovers the expanded Codex home and leaves permission answers to the terminal', async () => {
    const command = fakeCodex(home);
    await setConfig({
      agents: {
        work: { command: `CODEX_HOME="$HOME/.work" ${command} ${fakeAgent}`, resume: null },
      },
      defaultAgent: 'work',
    });
    const { session } = await startSession();
    const profile = join(home, '.work');
    const env = { agent: 'codex', sessionEnv: session.id, configDir: profile };
    const transcript = join(home, 'rollout.jsonl');
    writeFileSync(
      transcript,
      JSON.stringify({
        timestamp: new Date().toISOString(),
        type: 'event_msg',
        payload: { type: 'agent_message', message: 'Ready to build' },
      }),
    );
    await client.request(
      'hooks.event',
      hookEvent('SessionStart', { session_id: 'main', transcript_path: transcript }, env),
    );
    await setConfig({
      agents: { claude: { command: 'claude', resume: null } },
      defaultAgent: 'claude',
    });
    await client.request(
      'hooks.event',
      hookEvent('PermissionRequest', { session_id: 'main', tool_name: 'Bash' }, env),
    );
    const overview = await client.request('overview.get', { sessionId: session.id });
    expect.soft(overview).toMatchObject({
      canAnswerPermission: false,
      lastMessage: 'Ready to build',
      session: { state: 'needs_you' },
    });
    expect.soft(daemon.sessions.tracksTurns(session.id)).toBe(true);
    expect.soft(daemon.sessions.hookNotes(session.id)).toBe(true);
    const homes = await client.request('install.status', { agent: 'codex' });
    expect(homes.map((item) => item.configDir)).toContain(profile);
    await client.request('sessions.stop', { sessionId: session.id });
    await expect(client.request('sessions.reopen', { sessionId: session.id })).rejects.toThrow(
      'Restore the original work profile',
    );
  });

  it('routes Codex instructions, hooks and MCP reports by session in a shared folder', async () => {
    const command = fakeCodex(home);
    await setConfig({
      agents: { work: { command: `${command} ${fakeAgent}`, resume: null } },
      defaultAgent: 'work',
    });
    const sessions = [await startSession(), await startSession()];
    const ids = sessions.map(({ session }) => session.id);
    for (const id of ids) {
      const env = { agent: 'codex', sessionEnv: id };
      const answer = await client.request(
        'hooks.event',
        hookEvent('SessionStart', { session_id: id }, env),
      );
      expect(JSON.parse(answer!.stdout!).hookSpecificOutput).toMatchObject({
        hookEventName: 'SessionStart',
        additionalContext: expect.stringContaining('sessionhub'),
      });
      expect(daemon.sessions.tracksTurns(id)).toBe(true);
      await client.request(
        'hooks.event',
        hookEvent('UserPromptSubmit', { prompt: id, session_id: id }, env),
      );
      const caller = { sessionEnv: id, parentPid: 0 };
      await client.request('mcp.call', { caller, tool: 'report_status', args: { summary: id } });
    }
    for (const id of ids) {
      const caller = { sessionEnv: id, parentPid: 0 };
      const result = await client.request('mcp.call', { caller, tool: 'read_status', args: {} });
      expect(JSON.parse(result.text).summary).toBe(id);
      expect(daemon.sessions.get(id).state).toBe('working');
    }
  });

  it.each([
    'codex',
    'env CODEX_HOME=/tmp/profile codex',
    'env -u OPENAI_API_KEY codex',
    'export CODEX_HOME=/tmp/profile && codex',
    'claude && codex',
    'claude --settings .claude/settings.json',
    'claude --mcp-config=.mcp.json',
    './claude',
    '"./my tools/claude"',
    '"/opt/my tools/claude" --settings .claude/settings.json',
    '"/opt/my tools/claude"&& codex',
    'wrapper',
  ])('refuses %s in untrusted reviews before creating a worktree', async (command) => {
    await setConfig({
      agents: { work: { command, resume: null } },
      defaultAgent: 'work',
    });
    await expect(
      daemon.sessions.create({ cwd: repo }, 'owner', { untrustedCode: true }),
    ).rejects.toThrow(/untrusted/);
  });

  it('refuses settings in the model arguments of an untrusted review', async () => {
    await setConfig({
      agents: {
        work: {
          command: 'claude',
          resume: null,
          model: '--settings .claude/settings.json --model {model}',
        },
      },
      defaultAgent: 'work',
    });
    await expect(
      daemon.sessions.create({ cwd: repo, model: 'test' }, 'owner', { untrustedCode: true }),
    ).rejects.toThrow(/untrusted/);
  });

  it.each(['interrupt', 'restart', 'stop', 'agent exit'])(
    'makes a decision question retryable after %s',
    async (action) => {
      const { id: projectId } = await client.request('projects.create', { name: 'Cache' });
      await client.request('sessions.create', { cwd: repo, projectId });
      daemon.projects.review(projectId, {
        kind: 'publish',
        requestId: 'first',
        summary: 'Cache',
        steps: [],
        phases: [],
        links: [],
        sections: [{ id: 'api', title: 'API', body: 'Rolling', notes: '', global: true }],
      });
      const decision = daemon.projects.review(projectId, {
        kind: 'propose',
        proposal: {
          title: 'Explain defaults',
          reason: 'Clarity',
          consequences: '',
          alternatives: '',
          plan: [{ kind: 'summary', text: 'Cache API' }],
          sections: [],
          links: [],
        },
      })!;
      await client.request('projects.review', {
        projectId,
        command: {
          kind: 'comment',
          decisionId: decision.id,
          revision: 1,
          text: '@agent Why?',
        },
      });
      await daemon.projects.discussions.stop();
      const agent = daemon.sessions
        .list()
        .find((s) => s.title === 'Discuss decision ' + decision.id)!;
      await waitFor(() => daemon.sessions.agentRunning(agent.id));
      const status = () =>
        daemon.projects.get(projectId).design!.decisions[0]!.comments[0]!.agentStatus;
      expect(status()).toBe('pending');
      daemon.store.updateSession(agent.id, {
        agent: 'codex',
        usesCodex: true,
        agentSessionId: 'native',
      });
      if (action === 'restart') {
        daemon.store.updateSession(agent.id, { state: 'working' });
        expect(daemon.sessions.recoverAfterStart().has(agent.id)).toBe(false);
        await restartDaemon();
        expect(daemon.sessions.get(agent.id).state).toBe('ended');
      } else if (action === 'stop') {
        await daemon.sessions.stop(agent.id);
      } else if (action === 'agent exit') {
        daemon.host.kill(daemon.sessions.agentTerminal(agent.id)!.id);
        await waitFor(() => daemon.sessions.get(agent.id).state === 'ended');
      } else
        await client.request(
          'hooks.event',
          hookEvent(
            'Interrupt',
            { session_id: 'native' },
            { agent: 'codex', sessionEnv: agent.id },
          ),
        );
      expect(status()).toBe('failed');
      const question = daemon.projects.get(projectId).design!.decisions[0]!.comments[0]!;
      expect(() =>
        daemon.projects.review(
          projectId,
          {
            kind: 'comment',
            decisionId: decision.id,
            revision: 1,
            text: 'Late reply',
            replyTo: question.id,
          },
          agent.id,
        ),
      ).toThrow();
      await client.request('projects.delete', { projectId });
    },
  );

  it('invalidates an outstanding completion check on Codex interruption', async () => {
    const { session } = await startSession();
    daemon.store.updateSession(session.id, {
      agent: 'codex',
      usesCodex: true,
      agentSessionId: 'native',
    });
    const newTurn = vi.spyOn(daemon.mcp, 'newTurn');
    await client.request(
      'hooks.event',
      hookEvent('Interrupt', { session_id: 'native' }, { agent: 'codex', sessionEnv: session.id }),
    );
    expect(newTurn).toHaveBeenCalledWith(session.id);
  });

  it('discards a Stop reminder when Codex interrupts the turn during the check', async () => {
    const { session } = await startSession();
    daemon.store.updateSession(session.id, {
      agent: 'codex',
      usesCodex: true,
      agentSessionId: 'native',
    });
    const send = (name: string) =>
      client.request(
        'hooks.event',
        hookEvent(name, { session_id: 'native' }, { agent: 'codex', sessionEnv: session.id }),
      );
    const inner = daemon as unknown as { turns: { end: () => Promise<string | null> } };
    const pending = Promise.withResolvers<string>();
    const check = vi.spyOn(inner.turns, 'end').mockReturnValue(pending.promise);
    const stop = send('Stop');
    await waitFor(() => check.mock.calls.length > 0);
    await send('Interrupt');
    pending.resolve('Report your work.');
    expect(await stop).toBeNull();
    expect(daemon.sessions.get(session.id).state).toBe('idle');
  });

  it('uses the default home when env unsets CODEX_HOME', async () => {
    await restartDaemon(undefined, { env: { ...daemonEnv(), CODEX_HOME: join(home, 'other') } });
    await setConfig({
      agents: { work: { command: 'env -u CODEX_HOME codex', resume: null } },
      defaultAgent: 'work',
    });
    expect(daemon.sessions.codexHome('work')).toBe(join(home, '.codex'));
  });

  it.each([false, true])(
    'preserves Codex launch context with hooks installed: %s',
    async (installed) => {
      await client.request('install.run', { agent: 'codex', configDir: join(home, '.codex') });
      const command = fakeCodex(home);
      const profile = join(home, 'work profile');
      if (installed) await client.request('install.run', { agent: 'codex', configDir: profile });
      await setConfig({
        agents: {
          work: { command: `env CODEX_HOME="${profile}" ${command} ${fakeAgent}`, resume: null },
        },
        defaultAgent: 'work',
        agentInstructions: '- Always test.',
      });
      const session = await client.request('sessions.create', { cwd: repo, prompt: 'Fix this.' });
      const [terminal] = await client.request('terminals.list', { sessionId: session.id });
      await waitFor(() => daemon.host.buffer(terminal!.id).includes('Fix this.'));
      expect(daemon.host.buffer(terminal!.id)).toContain('- Always test.');
      expect(daemon.sessions.get(session.id).configDir).toBe(profile);
      const homes = await client.request('install.status', { agent: 'codex' });
      expect(homes.map((item) => item.configDir)).toEqual([join(home, '.codex'), profile]);
    },
  );

  it('checks the complete Codex fallback prompt before starting a session', async () => {
    await setConfig({
      agents: { codex: { command: 'codex', resume: null } },
      defaultAgent: 'codex',
      agentInstructions: '- Always test.\0',
    });
    await expect(daemon.sessions.create({ cwd: repo, prompt: 'Fix this.' })).rejects.toThrow(/NUL/);
    expect(daemon.store.listSessions()).toHaveLength(0);
  });

  it.each(['Check the build', '[sessionhub checks 1] Failed'])(
    'keeps an unread artifact request separate from the next prompt "%s"',
    async (next) => {
      const { session } = await startSession();
      const sessionId = session.id;
      const env = { sessionEnv: sessionId };
      const call = (tool: string, args: Record<string, unknown>) =>
        client.request('mcp.call', { caller: { ...env, parentPid: 0 }, tool, args });
      const prompt = (prompt: string) =>
        client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt }, env));
      const ask = async () => {
        await call('end_turn', { waiting_for: 'answer', question: 'Approve the preview?' });
        await client.request('hooks.event', hookEvent('Stop', { stop_hook_active: true }, env));
        return client.request('overview.get', { sessionId });
      };
      await prompt('Prepare a preview');
      const url = 'https://example.com/page';
      await call('add_artifact', { kind: 'other', title: 'Page', url });
      await call('show_artifacts', { artifacts: [url] });
      const review = await ask();
      expect(review.artifactRequest?.canPairWithQuestion).toBe(true);
      await prompt(next);
      const later = await ask();
      expect(later.artifactRequest).toMatchObject({
        id: review.artifactRequest!.id,
        canPairWithQuestion: false,
      });
    },
  );

  it('marks artifacts for the owner through MCP until the owner dismisses the request', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const sessionId = session.id;
    const call = (tool: string, args: Record<string, unknown>) =>
      client.request('mcp.call', { caller: { sessionEnv: sessionId, parentPid: 0 }, tool, args });
    const url = 'https://example.com/page';
    await call('add_artifact', { kind: 'other', title: 'Page', url });
    await call('show_artifacts', { artifacts: [url], note: 'Try the form.' });
    const { artifacts, artifactRequest } = await client.request('overview.get', { sessionId });
    expect(artifactRequest).toMatchObject({
      artifactIds: [artifacts[0]!.id],
      note: 'Try the form.',
    });
    const requestId = artifactRequest!.id;
    await client.request('artifacts.dismissRequest', { sessionId, requestId });
    expect((await client.request('overview.get', { sessionId })).artifactRequest).toBeNull();
  });

  it('keeps the identity of a running Claude terminal after a profile edit', async () => {
    const { agents } = await client.request('config.get', {});
    const command = fakeClaude(home);
    await setConfig({ agents: { ...agents, fake: { ...agents.fake!, command } } });
    const { id: sessionId } = await client.request('sessions.create', { cwd: repo });
    await setConfig({ agents });
    const [agent] = await client.request('terminals.list', { sessionId });
    expect(agent?.usesClaude).toBe(true);
  });

  it('tells how to move through the history of an agent that it knows, and not of a shell', async () => {
    const marks = async (sessionId: string) =>
      (await client.request('terminals.list', { sessionId })).map(({ kind, history }) => [
        kind,
        history?.messageMark,
      ]);
    const useCommand = async (command: string) => {
      const { agents } = await client.request('config.get', {});
      await setConfig({ agents: { ...agents, fake: { ...agents.fake!, command } } });
    };
    const other = await client.request('sessions.create', { cwd: repo });
    const claude = slashed(join(home, 'claude'));
    writeFileSync(claude, `#!/bin/sh\nexec ${fakeAgentCommand}\n`);
    chmodSync(claude, 0o755);
    await useCommand(`${claude} --model opus`);
    const known = await client.request('sessions.create', { cwd: repo });
    await client.request('terminals.openShell', { sessionId: known.id });
    const expected = [
      ['agent', '❯ '],
      ['shell', undefined],
    ];
    expect(await marks(known.id)).toEqual(expected);
    // A new command in the settings does not change the agents that run.
    expect(await marks(other.id)).toEqual([['agent', undefined]]);
    await useCommand('another-agent');
    expect(await marks(known.id)).toEqual(expected);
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

  it('lets the agent name a session until the owner renames it', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const caller = { sessionEnv: session.id, parentPid: 0 };
    await client.request('mcp.call', {
      caller,
      tool: 'name_session',
      args: { title: 'Retry failed restores' },
    });
    const titleOf = async () =>
      (await client.request('sessions.list', {})).find((item) => item.id === session.id)!.title;
    expect(await titleOf()).toBe('Retry failed restores');
    await client.request('sessions.rename', { sessionId: session.id, title: 'My restores' });
    await client.request('mcp.call', { caller, tool: 'name_session', args: { title: 'Other' } });
    expect(await titleOf()).toBe('My restores');
  });

  it('keeps the title that the owner gave a new session when the agent names it', async () => {
    const session = await client.request('sessions.create', { cwd: repo, title: 'Login bug' });
    const { text } = await client.request('mcp.call', {
      caller: { sessionEnv: session.id, parentPid: 0 },
      tool: 'name_session',
      args: { title: 'Retry failed restores' },
    });
    expect(text).toBe('The owner named this session "Login bug", so the title stays.');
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

  it('offers the Changes list and reads a selected patch from its version', async () => {
    const hello = await client.request('hello', { client: 'test' });
    expect(hello.features).toContain('changes-summary');
    const { id: sessionId } = await client.request('sessions.create', { cwd: repo });
    writeFileSync(join(repo, 'notes.md'), '# Notes\n');
    const view = await client.request('changes.get', { sessionId, mode: 'summary' });
    const workspace = view.workspaces[0]!;
    const summary = workspace.diff.find((file) => file.path === 'notes.md')!;
    expect(summary).toMatchObject({ additions: 1, hunks: [], patchVersion: expect.any(String) });
    const selection = {
      sessionId,
      root: workspace.root,
      path: summary.path,
      version: summary.patchVersion!,
    };
    const patch = await client.request('changes.patch', selection);
    expect(patch.hunks).toMatchObject([{ lines: [{ text: '# Notes' }] }]);
    expect(await client.request('files.read', selection)).toEqual({ content: '# Notes\n' });
    writeFileSync(join(repo, 'notes.md'), 'Updated text');
    await expect(client.request('files.read', selection)).rejects.toMatchObject({
      code: 'outdated',
    });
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

  /**
   * Makes the worktree `.claude/worktrees/demo` of the repository in an ignored folder, as
   * an agent of the session would, with the marker that the git hook writes, and a new
   * file in it. Returns the real path of the worktree.
   */
  const makeMarkedWorktree = (sessionId: string): string => {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env: gitTestEnv });
    writeFileSync(join(repo, '.gitignore'), '.claude/\n');
    git('add', '.gitignore');
    git('commit', '-q', '-m', 'ignore');
    git('worktree', 'add', '-q', '.claude/worktrees/demo', '-b', 'demo');
    writeFileSync(join(repo, '.git/worktrees/demo', MARKER_FILE), `${sessionId}\n`);
    const worktree = realpathSync(join(repo, '.claude/worktrees/demo'));
    writeFileSync(join(worktree, 'demo.txt'), 'demo\n');
    return worktree;
  };

  it('shows a worktree that the session made in Changes, without the Worktrees tab', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const worktree = makeMarkedWorktree(session.id);

    const view = await client.request('changes.get', { sessionId: session.id });
    const workspace = view.workspaces.find((item) => item.root === worktree);
    expect(workspace?.changes.flatMap((change) => change.files.map((file) => file.path))).toEqual([
      'demo.txt',
    ]);
    await client.request('changes.get', { sessionId: session.id });
    expect(daemon.store.getSession(session.id)!.workspaces).toEqual([worktree]);
    expect(
      daemon.store
        .activityOf([session.id])
        .filter((entry) => entry.text === `Made the worktree ${worktree}`),
    ).toHaveLength(1);
  });

  it('counts the files of a worktree made in the turn in the reminder at its Stop', async () => {
    await restartDaemon(undefined, { reminderTimeoutMs: 20_000 });
    const session = await client.request('sessions.create', { cwd: repo });
    const env = { sessionEnv: session.id };
    await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Fix it' }, env));
    await snapshotTime();
    makeMarkedWorktree(session.id);
    const answer = await client.request('hooks.event', hookEvent('Stop', {}, env));
    const output = JSON.parse(answer!.stdout) as { decision: string; reason: string };
    expect(output.decision).toBe('block');
    expect(output.reason).toContain('demo.txt');
  });

  /** A linked worktree of the repository, not marked as made by a session. Returns its real path. */
  const linkedWorktree = (): string => {
    const worktree = join(home, 'repo-wt');
    execFileSync('git', ['worktree', 'add', '-q', worktree, '-b', 'session/wt'], {
      cwd: repo,
      env: gitTestEnv,
    });
    return realpathSync(worktree);
  };

  it.each(['MCP', 'Stop'])(
    'separates a review from a main checkout warning delivered through %s',
    async (delivery) => {
      const { id: sessionId } = await client.request('sessions.create', { cwd: linkedWorktree() });
      const env = { sessionEnv: sessionId };
      const caller = { ...env, parentPid: 0 };
      const url = 'https://example.com/preview';
      daemon.store.addArtifact(sessionId, { kind: 'other', title: 'Preview', url });
      await client.request('mcp.call', {
        caller,
        tool: 'show_artifacts',
        args: { artifacts: [url] },
      });
      writeFileSync(join(repo, 'backup.sh'), 'echo backup\n');
      const warning =
        delivery === 'MCP'
          ? (await client.request('mcp.call', { caller, tool: 'read_status', args: {} })).text
          : (await client.request('hooks.event', hookEvent('Stop', {}, env)))?.stdout;
      expect(warning).toContain('backup.sh');
      await client.request('mcp.call', {
        caller,
        tool: 'end_turn',
        args: { waiting_for: 'answer', question: 'Move the changes?' },
      });
      const { artifactRequest } = await client.request('overview.get', { sessionId });
      expect(artifactRequest?.canPairWithQuestion).toBe(false);
    },
  );

  it('warns once in the MCP reply of a worktree session that changed the main checkout', async () => {
    const session = await client.request('sessions.create', { cwd: linkedWorktree() });
    const caller = { sessionEnv: session.id, parentPid: 0 };
    const call = () =>
      client.request('mcp.call', { caller, tool: 'read_status', args: {} }).then((r) => r.text);
    expect(await call()).not.toContain('main checkout');
    writeFileSync(join(repo, 'backup.sh'), 'echo backup\n');
    const warned = await call();
    expect(warned).toContain('backup.sh');
    expect(warned).toContain('restore the main checkout');
    expect(daemon.store.getSession(session.id)).toMatchObject({
      attention: 'Changed files in the main checkout of repo',
      attentionKind: 'checkout',
    });
    expect(await call()).not.toContain('backup.sh');
  });

  it('answers an MCP call within the time limit when the main checkout reads slowly', async () => {
    let hold: Promise<void> | null = null;
    let release = () => {};
    await restartDaemon(() => {}, {
      readMainCheckout: async (main) => {
        const state = await readMainCheckout(main);
        await hold;
        return state;
      },
    });
    const session = await client.request('sessions.create', { cwd: linkedWorktree() });
    const caller = { sessionEnv: session.id, parentPid: 0 };
    const call = () =>
      client.request('mcp.call', { caller, tool: 'read_status', args: {} }).then((r) => r.text);
    await call();
    writeFileSync(join(repo, 'backup.sh'), 'echo backup\n');
    hold = new Promise((done) => (release = done));
    const started = Date.now();
    expect(await call()).not.toContain('backup.sh');
    expect(Date.now() - started).toBeLessThan(4000);
    hold = null;
    release();
    expect(await call()).toContain('backup.sh');
  });

  it('adds the main checkout warning to the Stop reminder of a worktree session', async () => {
    const session = await client.request('sessions.create', { cwd: linkedWorktree() });
    const env = { sessionEnv: session.id };
    await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Fix it' }, env));
    await snapshotTime();
    writeFileSync(join(repo, 'backup.sh'), 'echo backup\n');
    const answer = await client.request('hooks.event', hookEvent('Stop', {}, env));
    const output = JSON.parse(answer!.stdout) as { decision: string; reason: string };
    expect(output.decision).toBe('block');
    expect(output.reason).toContain('restore the main checkout');
    expect(output.reason).toContain('backup.sh');
  });

  it('keeps the main checkout attention through a Stop that the report reminder blocks', async () => {
    const worktree = linkedWorktree();
    const session = await client.request('sessions.create', { cwd: worktree });
    const env = { sessionEnv: session.id };
    const caller = { sessionEnv: session.id, parentPid: 0 };
    await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Fix it' }, env));
    await snapshotTime();
    writeFileSync(join(worktree, 'fix.txt'), 'fix\n');
    writeFileSync(join(repo, 'backup.sh'), 'echo backup\n');
    const { text } = await client.request('mcp.call', { caller, tool: 'read_status', args: {} });
    expect(text).toContain('backup.sh');
    await client.request('hooks.event', hookEvent('PostToolUse', { tool_name: 'Bash' }, env));
    const blocked = await client.request('hooks.event', hookEvent('Stop', {}, env));
    expect(JSON.parse(blocked!.stdout)).toMatchObject({ decision: 'block' });
    // The agent reports its work, and its turn ends.
    await client.request('hooks.event', hookEvent('PostToolUse', { tool_name: 'Bash' }, env));
    expect(
      await client.request('hooks.event', hookEvent('Stop', { stop_hook_active: true }, env)),
    ).toBeNull();
    expect(daemon.store.getSession(session.id)).toMatchObject({
      state: 'needs_you',
      attention: 'Changed files in the main checkout of repo',
      attentionKind: 'checkout',
    });
  });

  it('keeps the main checkout attention through an idle notification', async () => {
    const session = await client.request('sessions.create', { cwd: linkedWorktree() });
    const env = { sessionEnv: session.id };
    const caller = { sessionEnv: session.id, parentPid: 0 };
    await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Fix it' }, env));
    writeFileSync(join(repo, 'backup.sh'), 'echo backup\n');
    await client.request('mcp.call', { caller, tool: 'read_status', args: {} });
    await client.request('hooks.event', hookEvent('PostToolUse', { tool_name: 'Bash' }, env));
    await client.request('hooks.event', hookEvent('Stop', { stop_hook_active: true }, env));
    await client.request(
      'hooks.event',
      hookEvent('Notification', { notification_type: 'idle_prompt', message: 'Waiting' }, env),
    );
    expect(daemon.store.getSession(session.id)).toMatchObject({
      state: 'needs_you',
      attentionKind: 'checkout',
    });
  });

  it('answers the first hook of a session after the first snapshot of its main checkout', async () => {
    let hold: Promise<void> | null = null;
    let release = () => {};
    await restartDaemon(() => {}, {
      readMainCheckout: async (main) => {
        const state = await readMainCheckout(main);
        await hold;
        return state;
      },
    });
    const session = await client.request('sessions.create', { cwd: linkedWorktree() });
    const env = { sessionEnv: session.id };
    hold = new Promise((done) => (release = done));
    let answered = false;
    const first = client
      .request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Fix it' }, env))
      .then(() => (answered = true));
    // Less than FIRST_SNAPSHOT_WAIT_MS, after which the hook gets its answer anyway.
    await new Promise((done) => setTimeout(done, 300));
    expect(answered).toBe(false);
    hold = null;
    release();
    await first;
    writeFileSync(join(repo, 'backup.sh'), 'echo backup\n');
    const caller = { sessionEnv: session.id, parentPid: 0 };
    const { text } = await client.request('mcp.call', { caller, tool: 'read_status', args: {} });
    expect(text).toContain('backup.sh');
  });

  it('answers the first hook of a session at its limit when the main checkout never reads', async () => {
    let release = () => {};
    const hold = new Promise<void>((done) => (release = done));
    let markRead = () => {};
    const read = new Promise<void>((done) => (markRead = done));
    await restartDaemon(() => {}, {
      readMainCheckout: async (main) => {
        const state = await readMainCheckout(main);
        markRead();
        await hold;
        return state;
      },
    });
    const session = await client.request('sessions.create', { cwd: linkedWorktree() });
    // Only the test moves this clock, so the speed of the computer does not count.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const handling = 700;
    const handle = daemon.claude.handle.bind(daemon.claude);
    vi.spyOn(daemon.claude, 'handle').mockImplementation((...args) => {
      const handled = handle(...args);
      vi.advanceTimersByTime(handling);
      return handled;
    });
    let answered = false;
    const first = client
      .request(
        'hooks.event',
        hookEvent('UserPromptSubmit', { prompt: 'Fix it' }, { sessionEnv: session.id }),
      )
      .then(() => (answered = true));
    try {
      await read;
      vi.advanceTimersByTime(FIRST_SNAPSHOT_WAIT_MS - handling - 1);
      // The answer to a later request comes after an answer that the daemon already sent.
      await client.request('hello', { client: 'test' });
      expect(answered).toBe(false);
      vi.advanceTimersByTime(1);
      await client.request('hello', { client: 'test' });
      expect(answered).toBe(true);
    } finally {
      vi.useRealTimers();
      release();
      await first;
    }
  });

  it('gives no main checkout warning to a session whose folder is the main checkout', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const caller = { sessionEnv: session.id, parentPid: 0 };
    await client.request('mcp.call', { caller, tool: 'read_status', args: {} });
    writeFileSync(join(repo, 'backup.sh'), 'echo backup\n');
    const { text } = await client.request('mcp.call', { caller, tool: 'read_status', args: {} });
    expect(text).not.toContain('main checkout');
  });

  it('names the unexplained work of its worktree at the Stop of a turn that changed nothing', async () => {
    await restartDaemon(() => {}, { reminderTimeoutMs: 20_000 });
    const session = await client.request('sessions.create', { cwd: repo });
    const env = { sessionEnv: session.id };
    makeMarkedWorktree(session.id);
    await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Why?' }, env));
    await snapshotTime();
    const answer = await client.request('hooks.event', hookEvent('Stop', {}, env));
    const output = JSON.parse(answer!.stdout) as { decision: string; reason: string };
    expect(output.decision).toBe('block');
    expect(output.reason).toContain(
      'Earlier turns changed files that no explanation covers: demo.txt.',
    );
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

  it('distinguishes invalid UTF-8 from a literal replacement character for previews', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const params = { sessionId: session.id, root: repo, path: 'log.txt', requireUtf8: true };
    writeFileSync(join(repo, params.path), Buffer.from([255]));
    await expect(client.request('files.read', params)).rejects.toThrow('UTF-8');
    writeFileSync(join(repo, params.path), '�');
    expect(await client.request('files.read', params)).toEqual({ content: '�' });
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

  it('offers the listed folders, and reported folders that hold a Claude configuration', async () => {
    const listed = join(home, 'listed');
    await setConfig({ claudeConfigDirs: [listed] });
    const withSettings = join(home, 'with-settings');
    const withState = join(home, 'with-state');
    const empty = join(home, 'empty');
    for (const dir of [withSettings, withState, empty]) mkdirSync(dir);
    writeFileSync(join(withSettings, 'settings.json'), '{}');
    writeFileSync(join(withState, '.claude.json'), '{}');
    const reported = [withSettings, withState, empty, join(home, 'gone'), 'relative'];
    for (const [i, configDir] of reported.entries()) {
      await client.request('hooks.event', {
        agent: 'claude',
        event: 'SessionStart',
        payload: { session_id: `s${i}`, cwd: repo },
        sessionEnv: null,
        configDir,
        ancestors: [],
        at: Date.now(),
      });
    }
    const offered = (await client.request('install.status', {})).map((status) => status.configDir);
    expect(offered.sort()).toEqual([listed, withSettings, withState].sort());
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
    writeFileSync(
      paths.config,
      JSON.stringify({ editor: 'zed {file}:{line}', hosts: { github: { enabled: false } } }),
    );
    daemon.reloadConfig();
    expect((await client.request('config.get', {})).editor).toBe('zed {file}:{line}');
  });

  it('tells every window at once that a saved configuration changed', async () => {
    const changed = vi.spyOn(daemon.notifier, 'changed');
    await setConfig({ scanDepth: 4 });
    expect(changed).toHaveBeenCalledWith('sessions');
  });

  it('keeps the configuration when the file does not parse', async () => {
    writeFileSync(paths.config, '{ not json');
    daemon.reloadConfig();
    expect((await client.request('config.get', {})).defaultAgent).toBe('fake');
  });

  it('answers an unknown method with an error instead of closing the connection', async () => {
    for (const method of ['nope', 'github.refresh'])
      await expect(client.request(method as never, {} as never)).rejects.toMatchObject({
        code: 'unknown_method',
      });
    expect(await client.request('hello', { client: 'test' })).toMatchObject({ pid: process.pid });
  });
  it('names in its hello that an archive can keep the sessions that still run', async () => {
    expect(await client.request('hello', { client: 'test' })).toMatchObject({
      features: expect.arrayContaining(['archive-keeps-running']),
    });
  });
  it('survives frames that are not requests and only calls its own methods', async () => {
    const socket = await connectRaw(paths);
    socket.setEncoding('utf8');
    let answer = '';
    socket.on('data', (chunk: string) => (answer += chunk));
    // The decoder skips a line that is not a JSON object, and reads on.
    for (const frame of ['1', '"text"', 'null', '[]', '{ not json']) socket.write(frame + '\n');
    socket.write(JSON.stringify({ id: 'x', method: 'hello', params: {} }) + '\n');
    socket.write(JSON.stringify({ id: 7, method: 'toString', params: {} }) + '\n');
    await waitFor(() => answer.includes('\n'));
    socket.destroy();
    expect(JSON.parse(answer)).toMatchObject({ id: 7, error: { code: 'unknown_method' } });
    expect(await client.request('hello', { client: 'test' })).toMatchObject({ pid: process.pid });
  });

  it('answers with an error when the external terminal or the editor does not exist', async () => {
    await setConfig({
      externalTerminal: 'sessionhub-no-such-terminal {dir}',
      editor: 'sessionhub-no-such-editor {file}',
    });
    const session = await client.request('sessions.create', { cwd: repo });
    await expect(
      client.request('terminals.openExternal', { sessionId: session.id }),
    ).rejects.toMatchObject({ code: 'invalid', message: expect.stringContaining('not found') });
    await expect(
      client.request('files.openInEditor', {
        sessionId: session.id,
        root: repo,
        path: 'restore.go',
        line: 1,
      }),
    ).rejects.toMatchObject({ code: 'invalid' });
    expect(await client.request('hello', { client: 'test' })).toMatchObject({ pid: process.pid });
  });

  it('starts programs without the variables of a parent Claude Code session', async () => {
    await setConfig({
      externalTerminal: `sh -c "env > '{dir}/external.env'"`,
      agents: {
        fake: {
          command: fakeAgentCommand,
          resume: null,
          model: '--model {model}',
        },
      },
    });
    const session = await client.request('sessions.create', {
      cwd: repo,
      prompt: 'Fix it.',
      model: 'sonnet',
    });
    await client.request('terminals.openExternal', { sessionId: session.id });
    const shell = await client.request('terminals.openShell', { sessionId: session.id });
    await client.request('terminals.write', {
      terminalId: shell.id,
      data: `env > '${slashed(join(home, 'shell.env'))}'\r`,
    });
    const read = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8') : '');
    await waitFor(() => read(join(repo, 'external.env')).includes('PATH='));
    await waitFor(() => read(join(home, 'shell.env')).includes('PATH='));
    // A Claude that the owner starts in a shell tab is a session of its own.
    expect(read(join(home, 'shell.env'))).not.toContain('SESSIONHUB_SESSION=');
    for (const file of [join(repo, 'external.env'), join(home, 'shell.env')]) {
      expect(read(file)).not.toMatch(
        /^(CLAUDECODE|CLAUDE_CODE_ENTRYPOINT|CLAUDE_CODE_SSE_PORT|ELECTRON_RUN_AS_NODE)=/m,
      );
      expect(read(file)).toMatch(/^CLAUDE_CODE_USE_BEDROCK=1$/m);
    }
    expect(read(join(home, 'shell.env'))).not.toContain('SESSIONHUB_PROMPT');
    expect(read(join(home, 'shell.env'))).not.toContain('SESSIONHUB_MODEL');
  });

  it('opens the folder of a session in the editor, at line 1', async () => {
    await setConfig({ editor: `sh -c "echo '{file}' {line} '{dir}' > '{dir}/editor.out'"` });
    const session = await client.request('sessions.create', { cwd: repo });
    expect(await client.request('sessions.openInEditor', { sessionId: session.id })).toBeNull();
    const out = join(repo, 'editor.out');
    await waitFor(() => existsSync(out) && readFileSync(out, 'utf8').includes('\n'));
    expect(readFileSync(out, 'utf8')).toBe(`${session.cwd} 1 ${session.cwd}\n`);
  });

  it('refuses to open the editor for a session whose folder is gone', async () => {
    await setConfig({ editor: `sh -c "echo opened > '{dir}/editor.out'"` });
    const folder = join(home, 'gone');
    mkdirSync(folder);
    const session = await client.request('sessions.create', { cwd: folder });
    // Windows keeps a folder while a program works in it.
    await daemon.sessions.stop(session.id);
    rmSync(folder, { recursive: true, maxRetries: 10, retryDelay: 100 });
    await expect(
      client.request('sessions.openInEditor', { sessionId: session.id }),
    ).rejects.toMatchObject({ code: 'invalid', message: `${session.cwd} is not a folder` });
  });

  it('passes the prompt to the agent as one argument that the shell never reads', async () => {
    const marker = join(home, 'marker');
    const prompt = `please review\x15touch ${marker}\r\x03touch ${marker}\n'"$HOME`;
    const session = await client.request('sessions.create', { cwd: repo, prompt });
    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    await waitForAgentArgs(() => daemon.host.buffer(terminal!.id));
    expect(daemon.host.buffer(terminal!.id)).toContain(`args: ${JSON.stringify([prompt])}`);
    expect(existsSync(marker)).toBe(false);
  });

  it('refuses a prompt that the agent could read as an option or a subcommand', async () => {
    for (const prompt of ['--version', '-p hello', 'logout', 'continue', 'word '.repeat(21_000)]) {
      await expect(client.request('sessions.create', { cwd: repo, prompt })).rejects.toMatchObject({
        code: 'invalid',
      });
    }
    expect(await client.request('sessions.list', {})).toEqual([]);
  });

  it('accepts a prompt of one word that no agent reads as a subcommand', async () => {
    for (const prompt of ['/review', 'https://example.com/issues/1', '  -p hello', ' update ']) {
      await expect(
        client.request('sessions.create', { cwd: repo, prompt }),
      ).resolves.toHaveProperty('id');
    }
  });

  it('stores the real path of an absolute folder and refuses a relative one', async () => {
    const link = join(home, 'link');
    symlinkSync(repo, link);
    const session = await client.request('sessions.create', { cwd: link });
    expect(session.cwd).toBe(repo);
    for (const cwd of ['repo', '-n', './repo']) {
      await expect(client.request('sessions.create', { cwd })).rejects.toMatchObject({
        code: 'invalid',
      });
    }
  });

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

  it('tells the Changes view of the parent when a file of a child is marked reviewed', async () => {
    const parent = await client.request('sessions.create', { cwd: repo });
    const child = await daemon.sessions.create({ cwd: '.', prompt: 'A', parentId: parent.id });
    const changed = vi.spyOn(daemon.notifier, 'changed');
    await client.request('files.setReviewed', {
      sessionId: child.id,
      root: repo,
      path: 'a.txt',
      reviewed: true,
    });
    expect(changed).toHaveBeenCalledWith('changes', parent.id);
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

  it('archives every descendant and shows their artifacts in the overview', async () => {
    const parent = await client.request('sessions.create', { cwd: repo });
    const child = await daemon.sessions.create({ cwd: '.', prompt: 'A', parentId: parent.id });
    const grandchild = await daemon.sessions.create({ cwd: '.', prompt: 'B', parentId: child.id });
    daemon.store.addArtifact(grandchild.id, {
      kind: 'issue',
      title: 'app #3',
      url: 'https://github.com/acme/app/issues/3',
    });
    const overview = await client.request('overview.get', { sessionId: parent.id });
    expect(overview.children.map((session) => session.id)).toEqual([child.id]);
    expect(overview.artifacts.map((artifact) => artifact.title)).toEqual(['app #3']);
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

  it('rejects an agent name that is not in the configuration, also a name of Object', async () => {
    for (const agent of ['nope', 'toString', '__proto__']) {
      await expect(client.request('sessions.create', { cwd: repo, agent })).rejects.toMatchObject({
        code: 'invalid',
      });
    }
  });

  it('quotes the agent session id in the resume command', async () => {
    await setConfig({
      agents: {
        fake: {
          command: fakeAgentCommand,
          resume: `${fakeAgentCommand} --resume {id} "{id}"`,
        },
      },
    });
    const marker = join(home, 'marker');
    const id = `abc; touch ${marker} $&`;
    const session = await client.request('sessions.create', { cwd: repo });
    await client.request('sessions.stop', { sessionId: session.id });
    daemon.store.updateSession(session.id, { agentSessionId: id });
    await client.request('sessions.reopen', { sessionId: session.id });
    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    await waitForAgentArgs(() => daemon.host.buffer(terminal!.id));
    expect(daemon.host.buffer(terminal!.id)).toContain(
      `args: ${JSON.stringify(['--resume', id, id])}`,
    );
    expect(existsSync(marker)).toBe(false);
  });

  describe('the model of a session', () => {
    it('queries the configured CLI with lookup arguments only', async () => {
      const bin = join(home, 'work tools');
      mkdirSync(bin);
      writeProgram(
        bin,
        'claude',
        `read -r init
        test -z "$CLAUDECODE" || exit 1
        case "$*" in *--dangerously-skip-permissions*) exit 1 ;; esac
        echo '{"type":"control_response","response":{"request_id":"models","response":{"models":[{"value":"work","displayName":"Work"}]}}}'`,
      );
      writeProgram(home, 'claude', 'exit 1');
      await restartDaemon(undefined, {
        env: { ...daemonEnv(), PATH: home + delimiter + process.env.PATH },
      });
      const program = slashed(join(bin, process.platform === 'win32' ? 'claude.cmd' : 'claude'));
      await setConfig({
        agents: {
          claude: { command: `"${program}" --dangerously-skip-permissions`, resume: null },
        },
      });
      expect(await client.request('agents.models', { agent: 'claude' })).toEqual([
        { value: 'work', label: 'Work' },
      ]);
      await setConfig({ agents: { claude: { command: './claude', resume: null } } });
      await expect(client.request('agents.models', { agent: 'claude' })).rejects.toMatchObject({
        code: 'unavailable',
      });
    });

    it('looks up models in each configured agent folder', async () => {
      const bin = join(home, 'bin');
      mkdirSync(bin);
      writeProgram(
        bin,
        'claude',
        `read -r init
        case "$CLAUDE_CONFIG_DIR" in *work-claude) ;; *) exit 1 ;; esac
        echo '{"type":"control_response","response":{"request_id":"models","response":{"models":[{"value":"opus","displayName":"Opus"}]}}}'`,
      );
      writeProgram(
        bin,
        'codex',
        `read -r init
        case "$CODEX_HOME" in *work-codex) model=work ;; "") model=first ;; *) exit 1 ;; esac
        echo '{"id":1,"result":{}}'
        read -r ready
        read -r list
        printf '{"id":2,"result":{"data":[{"model":"%s","displayName":"Codex"}]}}\\n' "$model"`,
      );
      await restartDaemon(undefined, {
        env: { ...daemonEnv(), PATH: bin + delimiter + process.env.PATH },
      });
      await setConfig({
        agents: {
          claude: { command: 'CLAUDE_CONFIG_DIR=~/work-claude claude', resume: null },
          codex: { command: 'CODEX_HOME=~/work-codex codex --no-daemon', resume: null },
        },
      });
      expect(await client.request('agents.models', { agent: 'claude' })).toEqual([
        { value: 'opus', label: 'Opus' },
      ]);
      expect(await client.request('agents.models', { agent: 'codex' })).toEqual([
        { value: 'work', label: 'Codex' },
      ]);
      await setConfig({ agents: { codex: { command: 'codex', resume: null } } });
      expect(await client.request('agents.models', { agent: 'codex' })).toEqual([
        { value: 'first', label: 'Codex' },
      ]);
    });

    const fakeWithModel = (resume: string | null = null) => ({
      fake: {
        command: fakeAgentCommand,
        resume,
        model: '--model {model}',
      },
    });
    const agentArgs = async (sessionId: string) => {
      const [terminal] = await client.request('terminals.list', { sessionId });
      await waitForAgentArgs(() => daemon.host.buffer(terminal!.id));
      return daemon.host.buffer(terminal!.id);
    };

    describe('Gemini in Antigravity', () => {
      const launchArgs = async (sessionId: string) => {
        const [terminal] = await client.request('terminals.list', { sessionId });
        const args = await waitForAgentArgs(() => daemon.host.buffer(terminal!.id));
        const settings = args.indexOf('--settings');
        if (settings !== -1) args.splice(settings, 2);
        return args;
      };
      const useGemini = async (defaultModel?: string, shell = '/bin/sh') => {
        writeProgram(
          home,
          'agy',
          `
          case "$*" in
            --version) echo 1.6.3 ;;
            "server status")
              if test -f "$HOME/hold"; then
                touch "$HOME/checking"
                while test -f "$HOME/hold"; do sleep 0.02; done
              fi
              if test -f "$HOME/status"; then cat "$HOME/status"; else echo 'Status: inactive'; fi ;;
            "server start")
              test -z "$SESSIONHUB_SESSION$SESSIONHUB_PROCESS_OWNER$SESSIONHUB_MCP_TOKEN" || exit 1
              echo start >> "$HOME/starts"
              printf 'Status: running\\nMode: local\\nVersion: 1.6.3\\nAuth: ok\\n' > "$HOME/status"
              if test -f "$HOME/race"; then exit 1; fi ;;
            models) printf 'gemini-pro\\tPro\\n' ;;
            *--server*)
              if test -f "$HOME/attach-fail"; then echo 'connection refused' >&2; exit 1; fi
              exec ${fakeAgentCommand} "$@" ;;
            *) echo "$*" >> "$HOME/unexpected"; exit 1 ;;
          esac
        `,
        );
        await restartDaemon(undefined, {
          env: {
            ...daemonEnv(),
            SHELL: shell,
            PATH: home + delimiter + process.env.PATH,
            SESSIONHUB_SESSION: 'other',
            SESSIONHUB_MCP_TOKEN: 'other',
            SESSIONHUB_PROCESS_OWNER: 'other',
          },
        });
        await setConfig({
          agents: { gemini: { ...DEFAULT_AGENTS.gemini!, defaultModel } },
          defaultAgent: 'gemini',
        });
      };

      it('shares one local start and passes each prompt and requested model as a single argument', async () => {
        await useGemini('gemini-fast');
        const prompt = "Check '$HOME'\nand $(echo hello).";
        const [first, second] = await Promise.all([
          daemon.sessions.create({ cwd: repo, prompt, model: 'gemini-pro' }),
          daemon.sessions.create({ cwd: repo }),
        ]);
        expect(await launchArgs(first.id)).toEqual([
          '--server',
          '--model',
          'gemini-pro',
          '--prompt-interactive',
          prompt,
        ]);
        expect(await launchArgs(second.id)).toEqual(['--server', '--model', 'gemini-fast']);
        expect(readFileSync(join(home, 'starts'), 'utf8').trim()).toBe('start');
        expect(await client.request('agents.models', { agent: 'gemini' })).toEqual([
          { value: 'gemini-pro', label: 'Pro' },
        ]);
      });

      const useGeminiWorktree = async () => {
        await useGemini();
        await setConfig({
          worktrees: {
            ...(await client.request('config.get', {})).worktrees,
            startSessionsInWorktree: true,
          },
        });
      };

      const reportIdle = (id: string, taskCount: number, transcriptPath: string | null) =>
        client.request('gemini.status', {
          sessionId: id,
          launchId: daemon.sessions.agentTerminal(id)!.id,
          conversationId: 'original',
          agentState: 'idle',
          taskCount,
          toolConfirmationPending: false,
          transcriptPath,
          searchPath: home + delimiter + process.env.PATH,
        });

      const geminiWorktree = async () => {
        await useGeminiWorktree();
        const { id, cwd } = await daemon.sessions.create({ cwd: repo });
        expect(cwd).not.toBe(repo);
        await launchArgs(id);
        const status = (
          taskCount: number,
          transcriptPath: string | null = join(home, 'original.jsonl'),
        ) => reportIdle(id, taskCount, transcriptPath);
        return { id, cwd, status };
      };

      it.each(['offline', 'running', 'archived', 'idle'])(
        'removes a shared Gemini worktree only with fresh confirmation from the child (%s)',
        async (mode) => {
          await useGeminiWorktree();
          await setConfig({ agents: { ...fakeWithModel(), gemini: DEFAULT_AGENTS.gemini! } });
          const parent = await daemon.sessions.create({ cwd: repo, agent: 'fake' });
          expect(parent.cwd).not.toBe(repo);
          const child = await daemon.sessions.create({
            cwd: '.',
            agent: 'gemini',
            parentId: parent.id,
          });
          expect(child.cwd).toBe(parent.cwd);
          expect(daemon.store.getSession(child.id)?.createdWorktree).toBeNull();
          await launchArgs(child.id);
          await reportIdle(child.id, 0, null);
          if (mode === 'idle') {
            await daemon.sessions.archive(parent.id, 'archive');
            expect(existsSync(parent.cwd)).toBe(false);
            return;
          }
          if (mode === 'archived') {
            await daemon.sessions.archive(child.id, 'archive');
            await daemon.sessions.archive(parent.id, 'archive');
          } else {
            await daemon.sessions.stop(child.id);
            if (mode === 'offline') rmSync(join(home, 'status'));
            await expect(daemon.sessions.archive(parent.id, 'archive')).rejects.toThrow(
              /Antigravity/,
            );
            expect(daemon.store.getSession(child.id)?.state).toBe('ended');
          }
          expect(existsSync(join(parent.cwd, '.git'))).toBe(true);
        },
      );

      it('keeps the Gemini worktree after Stop when a running server cannot confirm the conversation is idle', async () => {
        const { id, cwd, status } = await geminiWorktree();
        await status(0);
        await daemon.sessions.stop(id);
        await expect(daemon.sessions.archive(id, 'archive')).rejects.toThrow(/Antigravity/);
        expect(daemon.store.getSession(id)?.state).toBe('ended');
        expect(existsSync(join(cwd, '.git'))).toBe(true);
      });

      it('keeps the Gemini worktree if the server disappears between Stop and Archive', async () => {
        const { id, cwd, status } = await geminiWorktree();
        await status(0);
        await daemon.sessions.stop(id);
        rmSync(join(home, 'status'));
        await expect(daemon.sessions.archiveEnded([id])).rejects.toThrow(/Antigravity/);
        expect(daemon.store.getSession(id)?.state).toBe('ended');
        expect(existsSync(join(cwd, '.git'))).toBe(true);
        await daemon.sessions.reopen(id);
        expect(await launchArgs(id)).toEqual(['--server', '--conversation', 'original']);
        await status(0);
        await daemon.sessions.archive(id, 'archive');
        expect(existsSync(cwd)).toBe(false);
      });

      it.each(['Enter', 'kitty Enter', 'saved prompt'])(
        'keeps the Gemini worktree after visible input until fresh status arrives (%s)',
        async (key) => {
          const { id, cwd, status } = await geminiWorktree();
          await status(0);
          const terminalId = daemon.sessions.agentTerminal(id)!.id;
          const write = (data: string) => client.request('terminals.write', { terminalId, data });
          if (key === 'saved prompt') {
            expect(
              await client.request('sessions.sendPrompt', {
                sessionId: id,
                text: 'Run the tests',
                submit: true,
              }),
            ).toBe(true);
          } else if (key === 'Enter') {
            await write('Run the tests\r');
          } else {
            await write('Run the tests');
            const pending = Promise.withResolvers<void>();
            const refresh = vi
              .spyOn(daemon.sessions, 'refreshAgents')
              .mockReturnValueOnce(pending.promise);
            const old = status(0);
            try {
              await waitFor(() => refresh.mock.calls.length > 0);
              await write('\x1b[13u');
            } finally {
              refresh.mockRestore();
              pending.resolve();
              await old;
            }
          }
          await expect(daemon.sessions.stop(id)).rejects.toThrow(/Antigravity/);
          await expect(daemon.sessions.archive(id, 'archive')).rejects.toThrow(/Antigravity/);
          expect(existsSync(join(cwd, '.git'))).toBe(true);
          await status(0);
          await daemon.sessions.archive(id, 'archive');
          expect(existsSync(cwd)).toBe(false);
        },
      );

      it('can archive a Gemini worktree with an unsubmitted multiline draft', async () => {
        const { id, cwd, status } = await geminiWorktree();
        await status(0);
        await client.request('terminals.write', {
          terminalId: daemon.sessions.agentTerminal(id)!.id,
          data: '\x1b[200~one\rtwo\x1b[201~',
        });
        await daemon.sessions.archive(id, 'archive');
        expect(existsSync(cwd)).toBe(false);
      });

      it('protects the Gemini worktree while a new task report is pending', async () => {
        const { id, cwd, status } = await geminiWorktree();
        await status(0);
        const pending = Promise.withResolvers<void>();
        const refresh = vi
          .spyOn(daemon.sessions, 'refreshAgents')
          .mockReturnValueOnce(pending.promise);
        const active = status(1);
        try {
          await waitFor(() => refresh.mock.calls.length > 0);
          await expect(daemon.sessions.archive(id, 'archive')).rejects.toThrow(/Antigravity/);
          expect(existsSync(join(cwd, '.git'))).toBe(true);
        } finally {
          refresh.mockRestore();
          pending.resolve();
          await active;
        }
        await expect(daemon.sessions.stop(id)).rejects.toThrow(/Antigravity/);
        await status(0);
        await daemon.sessions.archive(id, 'archive');
        expect(existsSync(cwd)).toBe(false);
      });

      it('keeps the Gemini worktree until its last task stops', async () => {
        const { id, cwd, status } = await geminiWorktree();
        await status(1);
        await expect(daemon.sessions.archive(id, 'archive')).rejects.toThrow(/Antigravity/);
        expect(existsSync(join(cwd, '.git'))).toBe(true);
        await status(0);
        await daemon.sessions.archive(id, 'archive');
        expect(existsSync(cwd)).toBe(false);
      });

      it.each([true, false])(
        'protects a legacy Gemini worktree after an upgrade with transcript = %s',
        async (withTranscript) => {
          const { id, cwd, status } = await geminiWorktree();
          await status(1, withTranscript ? join(home, 'original.jsonl') : null);
          daemon.store.setValue('gemini-conversation:' + id, null);
          daemon.store.updateSession(id, { state: 'ended', endedAt: Date.now() });
          await restartDaemon();
          expect(daemon.store.getSession(id)?.agentSessionId).toBe('original');
          await expect(daemon.sessions.archiveEnded([id])).rejects.toThrow(/Antigravity/);
          expect(daemon.store.getSession(id)?.state).toBe('ended');
          expect(existsSync(join(cwd, '.git'))).toBe(true);
        },
      );

      it('protects the Gemini worktree when the client exits before reporting a prompt', async () => {
        await useGeminiWorktree();
        writeFileSync(join(home, 'attach-fail'), '');
        const { id, cwd } = await daemon.sessions.create({
          cwd: repo,
          prompt: 'Inspect the checkout.',
        });
        await waitFor(() => !!daemon.sessions.terminals(id)[0]?.geminiFailed);
        const shell = daemon.sessions.agentTerminal(id)!.id;
        rmSync(join(home, 'attach-fail'));
        await expect(daemon.sessions.reopen(id)).rejects.toThrow(/conversation ID/);
        expect(daemon.sessions.agentTerminal(id)?.id).toBe(shell);
        expect(daemon.host.isAlive(shell)).toBe(true);
        await expect(daemon.sessions.stop(id)).rejects.toThrow(/Antigravity/);
        await expect(daemon.sessions.archive(id, 'archive')).rejects.toThrow(/Antigravity/);
        expect(existsSync(join(cwd, '.git'))).toBe(true);
        await restartDaemon();
        expect(daemon.sessions.list().find((session) => session.id === id)).toMatchObject({
          geminiUnconfirmed: true,
        });
        await setConfig({ agents: { ...fakeWithModel(), gemini: DEFAULT_AGENTS.gemini! } });
        const other = await daemon.sessions.create({ cwd: repo, agent: 'fake' });
        await launchArgs(other.id);
        daemon.store.updateSession(other.id, { needsReopen: true });
        expect((await daemon.sessions.restartStatus()).needsReopen.map((s) => s.id)).toEqual([
          other.id,
        ]);
        expect(await daemon.sessions.reopenAll()).toBe(1);
        expect(daemon.sessions.get(other.id).needsReopen).toBe(false);
        await expect(daemon.sessions.reopen(id)).rejects.toThrow(/conversation ID/);
        await expect(daemon.sessions.archive(id, 'archive')).rejects.toThrow(/Antigravity/);
        expect(existsSync(join(cwd, '.git'))).toBe(true);
      });

      it('reuses the local server and restores the saved conversation after a server restart', async () => {
        await useGemini();
        writeFileSync(
          join(home, 'status'),
          'Status: running\nMode: local\nVersion: 1.6.3\nAuth: ok\n',
        );
        const { id } = await daemon.sessions.create({ cwd: repo, model: 'gemini-pro' });
        expect(await launchArgs(id)).toEqual(['--server', '--model', 'gemini-pro']);
        expect(existsSync(join(home, 'starts'))).toBe(false);
        await client.request('gemini.status', {
          sessionId: id,
          launchId: daemon.sessions.agentTerminal(id)!.id,
          conversationId: 'original',
          agentState: 'idle',
          taskCount: 0,
          toolConfirmationPending: false,
          transcriptPath: null,
          searchPath: home + delimiter + process.env.PATH,
        });
        await daemon.sessions.stop(id);
        rmSync(join(home, 'status'));
        writeFileSync(join(home, 'race'), '');
        await daemon.sessions.reopen(id);
        expect(await launchArgs(id)).toEqual([
          '--server',
          '--conversation',
          'original',
          '--model',
          'gemini-pro',
        ]);
        expect(existsSync(join(home, 'starts'))).toBe(true);
        expect(existsSync(join(home, 'unexpected'))).toBe(false);
      });

      for (const name of ['csh', 'bsd-csh', 'tcsh']) {
        const shell = process.env.PATH?.split(delimiter)
          .map((dir) => join(dir, name))
          .find(existsSync);
        it.skipIf(process.platform === 'win32' || !shell)(
          `launches Gemini and reports a failed attachment with ! in the ${name} runtime path`,
          async () => {
            paths = { ...paths, runtimeDir: join(home, 'shell !runtime') };
            await useGemini(undefined, shell);
            writeFileSync(join(home, 'attach-fail'), '');
            const { id } = await daemon.sessions.create({ cwd: repo });
            const [agent] = daemon.sessions.terminals(id);
            await waitFor(() => daemon.host.buffer(agent!.id).includes('connection refused'));
            await waitFor(() => !!daemon.sessions.terminals(id)[0]?.geminiFailed);
            expect(daemon.host.isAlive(agent!.id)).toBe(true);
          },
        );
      }

      const zsh = process.env.PATH?.split(delimiter)
        .map((dir) => join(dir, 'zsh'))
        .find(existsSync);
      const bashCommands = [
        "env sh -c 'exec agy --server'",
        'outer() { { inner() { agy --server; }; }; inner; }; outer',
        'builtin command agy --server',
        '(builtin exec agy --server)',
        'launch() { agy --server; }; time -p launch',
        'agy() { codex; }; unset agy; agy --server',
        'launch() { agy --server; }; launch=1; unset launch; launch',
        'agy() { codex; }; builtin unset -f agy; agy --server',
        'agy() { codex; }; command unset -f agy; agy --server',
        'if false; then agy() { codex; }; fi; agy --server',
        'launch() { agy --server; }; false && launch() { codex; }; launch',
      ];
      const zshCommands =
        process.platform !== 'win32' && zsh
          ? ['noglob agy --server', 'nocorrect agy --server']
          : [];
      it.each([
        'agy --server',
        'agy  --server',
        'NO_COLOR=1 agy --server',
        'export NO_COLOR=1 && agy --server',
        'if true; then agy --server; fi',
        '{ agy --server; }',
        '(agy --server)',
        'env NO_COLOR=1 agy --server',
        ...(process.platform === 'win32' ? [] : ["env -S 'agy --server'"]),
        'command agy --server',
        'case local in local) agy --server ;; esac',
        'launch() { agy --server; }; launch',
        ...bashCommands,
        '"$HOME/agy" --server',
        '"$HOME/tools dir/agy.exe" --server',
        ...zshCommands,
      ])('never types an automatic message into %s during onboarding', async (command) => {
        const shell = bashCommands.includes(command)
          ? '/bin/bash'
          : zshCommands.includes(command)
            ? zsh
            : undefined;
        await useGemini(undefined, shell);
        if (command.includes('agy.exe')) {
          const bin = join(home, 'tools dir');
          mkdirSync(bin);
          writeProgram(bin, 'agy.exe', `exec ${fakeAgentCommand} "$@"`);
        }
        await setConfig({ agents: { gemini: { command, resume: null } } });
        const { id } = await daemon.sessions.create({ cwd: repo });
        await launchArgs(id);
        await daemon.sessions.refreshAgents();
        expect(daemon.sessions.agentRunning(id)).toBe(true);
        const sent = daemon.sessions.sendToAgent(id, 'message from a parent', {
          label: { from: 'session', purpose: 'a message between sessions' },
        });
        expect(sent).toBe(command === 'agy --server');
        const [agent] = daemon.sessions.terminals(id);
        expect(daemon.host.buffer(agent!.id)).not.toContain('message from a parent');
        expect(existsSync(join(home, 'starts'))).toBe(command === 'agy --server');
      });

      it.runIf(process.platform === 'linux').each(['exec ', ''])(
        'blocks automatic input when a script starts Antigravity indirectly with "%sagy"',
        async (prefix) => {
          await useGemini();
          writeProgram(home, 'agy', 'echo indirect-ready\nread -r line');
          writeProgram(home, 'start-custom', prefix + 'agy --server\nexit 0');
          await setConfig({ agents: { custom: { command: 'start-custom', resume: null } } });
          const { id } = await daemon.sessions.create({ cwd: repo, agent: 'custom' });
          const [agent] = daemon.sessions.terminals(id);
          await waitFor(() => daemon.host.buffer(agent!.id).includes('indirect-ready'));
          await daemon.sessions.refreshAgents();
          expect(daemon.sessions.agentRunning(id)).toBe(true);
          const write = vi.spyOn(daemon.host, 'write');
          const sent = await daemon.sessions.deliverToAgent(id, 'message from a parent', {
            label: { from: 'session', purpose: 'a message between sessions' },
          });
          expect(sent).toBe(false);
          expect(write).not.toHaveBeenCalled();
        },
      );

      const expectParentMessage = async (id: string) => {
        await launchArgs(id);
        await daemon.sessions.refreshAgents();
        const sent = await daemon.sessions.deliverToAgent(id, 'message from a parent', {
          label: { from: 'session', purpose: 'a message between sessions' },
        });
        expect(sent).toBe(true);
        const [agent] = daemon.sessions.terminals(id);
        await waitFor(() => daemon.host.buffer(agent!.id).includes('got: message from a parent'));
      };

      const fish = process.env.PATH?.split(delimiter)
        .map((dir) => join(dir, 'fish'))
        .find(existsSync);
      it.skipIf(process.platform === 'win32' || !fish)(
        'delivers messages to Codex after Fish checks whether agy is available',
        async () => {
          await useGemini(undefined, fish);
          writeProgram(home, 'codex', `exec ${fakeAgentCommand} "$@"`);
          daemon.host.on('data', (id, data) => {
            if (data.includes('\x1b[0c')) daemon.host.write(id, '\x1b[?1;2c');
          });
          const command = 'command -q agy; and codex';
          await setConfig({ agents: { codex: { command, resume: null } } });
          const { id } = await daemon.sessions.create({ cwd: repo, agent: 'codex' });
          await expectParentMessage(id);
        },
      );

      it.each([true, false])(
        'stops and archives a custom Gemini profile without a transcript after restart (legacy = %s)',
        async (legacy) => {
          await setConfig({
            agents: { gemini: { command: fakeAgentCommand, resume: null } },
            defaultAgent: 'gemini',
          });
          const { id } = await daemon.sessions.create({ cwd: repo });
          await launchArgs(id);
          await client.request(
            'hooks.event',
            hookEvent('SessionStart', { session_id: 'custom' }, { sessionEnv: id }),
          );
          expect(daemon.store.getSession(id)).toMatchObject({
            agentSessionId: 'custom',
            transcriptPath: null,
          });
          if (legacy) daemon.store.setValue('gemini-conversation:' + id, null);
          await daemon.sessions.stop(id);
          await setConfig({ agents: { gemini: DEFAULT_AGENTS.gemini! } });
          await restartDaemon();
          expect(await daemon.sessions.archiveEnded([id])).toBe(1);
        },
      );

      it('delivers messages to a custom Gemini profile running another program', async () => {
        await useGemini();
        await setConfig({ agents: { gemini: { command: fakeAgentCommand, resume: null } } });
        const { id } = await daemon.sessions.create({ cwd: repo });
        await expectParentMessage(id);
      });

      it.each([
        "sh -c 'exec codex' agy",
        'outer() { { inner() { codex; }; }; agy --server; }; codex',
        'CODEX_HOME=~/agy codex',
        '(builtin exec -a agy codex)',
        'command -v agy >/dev/null && codex',
        'agy server status >/dev/null || codex',
        'agy() { echo unavailable; }; codex',
        'launch() { agy --server; }; codex',
        'if false; then launch() { agy --server; }; fi; codex',
        'case local in local) echo ready ;; agy) echo unavailable ;; esac; codex',
      ])('delivers messages to Codex when %s mentions agy', async (command) => {
        writeProgram(home, 'agy', 'exit 1');
        writeProgram(home, 'codex', `exec ${fakeAgentCommand} "$@"`);
        await restartDaemon(undefined, {
          env: {
            ...daemonEnv(),
            SHELL: command.includes('builtin ') ? '/bin/bash' : '/bin/sh',
            PATH: home + delimiter + process.env.PATH,
          },
        });
        await setConfig({ agents: { codex: { command, resume: null } } });
        const { id } = await daemon.sessions.create({ cwd: repo, agent: 'codex' });
        await expectParentMessage(id);
      });

      const failServerStart = ({ holdStderr = false, exitCode = 1 } = {}) => {
        const windows = process.platform === 'win32';
        const launcher = join(home, windows ? 'agy.cmd' : 'agy');
        const original = readFileSync(launcher);
        writeFileSync(
          join(home, 'fail-start.cjs'),
          `
          const { spawn } = require('node:child_process');
          if (process.argv[3] === 'status') {
            console.log('Status: inactive');
          } else if (process.argv[3] === 'start') {
            if (${holdStderr}) {
              const release = "setTimeout(() => require('node:fs').writeFileSync('released', ''), 1500)";
              spawn(process.execPath, ['-e', release], {
                cwd: __dirname, detached: true, stdio: ['ignore', 'ignore', 'inherit']
              }).unref();
            }
            console.error('could not bind');
            process.exitCode = ${exitCode};
          } else process.exitCode = 2;
          `,
        );
        writeFileSync(
          launcher,
          windows
            ? `@"${process.execPath}" "%~dp0fail-start.cjs" %*\r\n`
            : '#!/bin/sh\nexec node "$HOME/fail-start.cjs" "$@"\n',
        );
        return () => writeFileSync(launcher, original);
      };

      it.each([0, 1])(
        'reports a failed start while a helper holds stderr open (exit %i)',
        async (exitCode) => {
          await useGemini();
          failServerStart({ holdStderr: true, exitCode });
          const start = daemon.sessions.create({ cwd: repo });
          await expect(start).rejects.toThrow('could not bind');
          await expect(start).rejects.toMatchObject({ code: 'gemini_server_failed' });
          const released = () => existsSync(join(home, 'released'));
          const hadToWait = released();
          await waitFor(released);
          expect(hadToWait).toBe(false);
        },
      );

      it('reports server failure before creating a worktree and permits retry', async () => {
        await useGemini();
        await setConfig({
          worktrees: {
            ...(await client.request('config.get', {})).worktrees,
            startSessionsInWorktree: true,
          },
        });
        const restore = failServerStart();
        const start = client.request('sessions.create', { cwd: repo });
        await expect(start).rejects.toThrow('could not bind');
        await expect(start).rejects.toMatchObject({ code: 'gemini_server_failed' });
        expect(daemon.sessions.list()).toHaveLength(0);
        expect(readdirSync(home).filter((name) => name.startsWith('repo-'))).toEqual([]);
        restore();
        const { id, cwd } = await daemon.sessions.create({ cwd: repo });
        expect(cwd).not.toBe(repo);
        expect(await launchArgs(id)).toEqual(['--server']);
      });

      it.each(['Mode: remote\nVersion: 1.6.3', 'Mode: local\nVersion: 0.1.0', ''])(
        'leaves an incompatible running server alone (%s)',
        async (mode) => {
          await useGemini();
          writeFileSync(join(home, 'status'), 'Status: running\n' + mode + '\nAuth: ok\n');
          await expect(daemon.sessions.create({ cwd: repo })).rejects.toMatchObject({
            code: 'gemini_server_failed',
          });
          expect(existsSync(join(home, 'starts'))).toBe(false);
          expect(existsSync(join(home, 'unexpected'))).toBe(false);
        },
      );

      it.each([
        ['gemini', 'agy  --server'],
        ['gemini', 'NO_COLOR=1 agy --server'],
        ['work', 'agy --server'],
        ['work', 'NO_COLOR=1 agy --server'],
      ])(
        'protects the Gemini worktree for profile %s running %s without a confirmed conversation',
        async (agent, command) => {
          await useGeminiWorktree();
          await setConfig({ agents: { [agent]: { command, resume: null } }, defaultAgent: agent });
          const { id, cwd } = await daemon.sessions.create({ cwd: repo, agent });
          expect(cwd).not.toBe(repo);
          await launchArgs(id);
          await expect(daemon.sessions.stop(id)).rejects.toThrow(/Antigravity/);
          await expect(daemon.sessions.archive(id, 'archive')).rejects.toThrow(/Antigravity/);
          expect(existsSync(join(cwd, '.git'))).toBe(true);
          await restartDaemon();
          await expect(daemon.sessions.archive(id, 'archive')).rejects.toThrow(/Antigravity/);
          expect(existsSync(join(cwd, '.git'))).toBe(true);
        },
      );

      it('archives a custom worktree when the profile only checks the agy server', async () => {
        await useGeminiWorktree();
        const command = 'agy server status >/dev/null; ' + fakeAgentCommand;
        await setConfig({ agents: { work: { command, resume: null } }, defaultAgent: 'work' });
        const { id, cwd } = await daemon.sessions.create({ cwd: repo });
        expect(cwd).not.toBe(repo);
        await launchArgs(id);
        await daemon.sessions.archive(id, 'archive');
        expect(existsSync(cwd)).toBe(false);
      });

      it('keeps the original shell available after a normal Gemini exit', async () => {
        await useGemini();
        const { id } = await daemon.sessions.create({ cwd: repo });
        expect(await launchArgs(id)).toEqual(['--server']);
        const [agent] = daemon.sessions.terminals(id);
        daemon.host.write(agent!.id, 'quit\r');
        await waitFor(() => !daemon.sessions.agentProcessRunning(id));
        daemon.host.write(agent!.id, "echo 'shell-'ready\r");
        await waitFor(() => daemon.host.buffer(agent!.id).includes('shell-ready'));
        expect(daemon.sessions.terminals(id)[0]?.geminiFailed).toBeFalsy();
      });

      const failedGeminiReconnect = async () => {
        await useGemini('gemini-pro');
        const { id } = await daemon.sessions.create({ cwd: repo, prompt: 'Check the import.' });
        await launchArgs(id);
        await reportIdle(id, 0, null);
        await daemon.sessions.stop(id);
        const fail = join(home, 'attach-fail');
        writeFileSync(fail, '');
        await daemon.sessions.reopen(id);
        const agent = daemon.sessions.agentTerminal(id)!;
        await waitFor(() => daemon.host.buffer(agent.id).includes('connection refused'));
        await waitFor(() => !!daemon.sessions.terminals(id)[0]?.geminiFailed);
        await waitFor(() => !daemon.sessions.agentProcessRunning(id));
        expect(daemon.host.isAlive(agent.id)).toBe(true);
        rmSync(fail);
        return { id, agent };
      };

      it('allows Retry with the saved Gemini ID without replaying the prompt', async () => {
        const { id } = await failedGeminiReconnect();
        await client.request('sessions.reopen', { sessionId: id });
        expect(await launchArgs(id)).toEqual([
          '--server',
          '--conversation',
          'original',
          '--model',
          'gemini-pro',
        ]);
        expect(daemon.sessions.terminals(id)[0]?.geminiFailed).toBeFalsy();
      });

      it('keeps a job started in the shell during the Retry server check', async () => {
        const { id, agent } = await failedGeminiReconnect();
        const hold = join(home, 'hold');
        writeFileSync(hold, '');
        const retry = daemon.sessions.reopen(id);
        try {
          await waitFor(() => existsSync(join(home, 'checking')));
          daemon.host.write(agent.id, fakeAgentCommand + '\r');
          await launchArgs(id);
        } finally {
          rmSync(hold);
        }
        const busy = {
          code: 'invalid',
          message: 'Finish the running command before retrying Gemini.',
        };
        await expect(retry).rejects.toMatchObject(busy);
        await expect(daemon.sessions.reopen(id)).rejects.toMatchObject(busy);
        expect(daemon.host.isAlive(agent.id)).toBe(true);
        expect(daemon.sessions.agentProcessRunning(id)).toBe(true);
      });

      it('refuses to attach when the server rejects the client', async () => {
        await useGemini();
        writeFileSync(
          join(home, 'status'),
          'Status: running\nMode: local\nVersion: 1.6.3\nAuth: failed\n',
        );
        await expect(daemon.sessions.create({ cwd: repo })).rejects.toMatchObject({
          code: 'gemini_server_failed',
        });
        expect(existsSync(join(home, 'starts'))).toBe(false);
      });

      it('refuses an untrusted review before starting a server', async () => {
        await useGemini();
        await expect(
          daemon.sessions.create({ cwd: repo }, 'owner', { untrustedCode: true }),
        ).rejects.toMatchObject({ code: 'invalid' });
        expect(existsSync(join(home, 'starts'))).toBe(false);
      });

      it('leaves legacy trust files and custom Gemini commands alone', async () => {
        const file = join(home, 'trustedFolders.json');
        const original = JSON.stringify({ [repo]: 'TRUST_FOLDER' });
        writeFileSync(file, original);
        vi.stubEnv('GEMINI_CLI_TRUSTED_FOLDERS_PATH', file);
        try {
          await useGemini();
          await setConfig({
            agents: { gemini: { command: fakeAgentCommand, resume: null } },
            worktrees: {
              ...(await client.request('config.get', {})).worktrees,
              startSessionsInWorktree: true,
            },
          });
          const session = await daemon.sessions.create({ cwd: repo });
          expect(session.cwd).not.toBe(repo);
          expect(await agentArgs(session.id)).toContain('args: []');
          expect(readFileSync(file, 'utf8')).toBe(original);
          expect(existsSync(join(home, 'starts'))).toBe(false);
        } finally {
          vi.unstubAllEnvs();
        }
      });
    });

    it('keeps one scrollback flag from the Codex model on start and resume', async () => {
      const command = `${fakeCodex(home)} ${fakeAgent}`;
      await setConfig({
        agents: {
          codex: {
            command,
            resume: `${command} resume {id}`,
            model: '--no-alt-screen --model {model}',
          },
        },
      });
      const session = await client.request('sessions.create', {
        cwd: repo,
        agent: 'codex',
        model: 'test',
      });
      expect(await agentArgs(session.id)).toContain(
        'args: ["--no-alt-screen","--model","test","--no-daemon"]',
      );
      await client.request('sessions.stop', { sessionId: session.id });
      daemon.store.updateSession(session.id, { agentSessionId: 'native' });
      await client.request('sessions.reopen', { sessionId: session.id });
      expect(oneLine(await agentArgs(session.id))).toContain(
        'args: ["resume","native","--no-alt-screen","--model","test","--no-daemon"]',
      );
    });

    it('keeps one scrollback flag from the Codex prompt before the quoted separator', async () => {
      const command = `${fakeCodex(home)} ${fakeAgent}`;
      await setConfig({
        agents: { codex: { command, resume: null, prompt: '--no-alt-screen "--" {prompt}' } },
      });
      const session = await client.request('sessions.create', {
        cwd: repo,
        agent: 'codex',
        prompt: 'Hello there.',
      });
      const output = oneLine(await agentArgs(session.id));
      expect(output).toContain('args: ["--no-alt-screen","--no-daemon","--","');
      expect(output).toContain('Hello there."]');
    });

    it.each(['sonnet', undefined])(
      'keeps the original choice %s on reopen after the default changes',
      async (defaultModel) => {
        const { fake } = fakeWithModel(`${fakeAgentCommand} --resume {id}`);
        await setConfig({ agents: { fake: { ...fake, defaultModel } } });
        const session = await client.request('sessions.create', { cwd: repo });
        expect(session.model).toBe(defaultModel ?? null);
        const args = defaultModel ? ['--model', defaultModel] : [];
        expect(await agentArgs(session.id)).toContain(`args: ${JSON.stringify(args)}`);
        await client.request('sessions.stop', { sessionId: session.id });
        daemon.store.updateSession(session.id, { agentSessionId: 'abc' });
        await setConfig({ agents: { fake: { ...fake, defaultModel: 'opus' } } });
        await client.request('sessions.reopen', { sessionId: session.id });
        expect(await agentArgs(session.id)).toContain(
          `args: ${JSON.stringify(['--resume', 'abc', ...args])}`,
        );
      },
    );

    it('starts the child of spawn_session with the model that the parent chose', async () => {
      await setConfig({ agents: { fake: { ...fakeWithModel().fake, defaultModel: 'opus' } } });
      const parent = await client.request('sessions.create', { cwd: repo });
      expect(parent.model).toBe('opus');
      const { text } = await client.request('mcp.call', {
        caller: { sessionEnv: parent.id, parentPid: 0 },
        tool: 'spawn_session',
        args: { cwd: repo, prompt: 'Build the page.', model: 'sonnet' },
      });
      const child = daemon.store.childrenOf(parent.id)[0]!;
      expect(child.model).toBe('sonnet');
      expect(text).toContain('sonnet');
      expect(await agentArgs(child.id)).toContain(
        `args: ${JSON.stringify(['--model', 'sonnet', 'Build the page.'])}`,
      );
    });

    it('starts the child with the default of its agent when the parent chose no model', async () => {
      await setConfig({ agents: fakeWithModel() });
      const parent = await client.request('sessions.create', { cwd: repo });
      await client.request('mcp.call', {
        caller: { sessionEnv: parent.id, parentPid: 0 },
        tool: 'spawn_session',
        args: { cwd: repo, prompt: 'Build the page.' },
      });
      const child = daemon.store.childrenOf(parent.id)[0]!;
      expect(child.model).toBeNull();
      expect(await agentArgs(child.id)).toContain(`args: ${JSON.stringify(['Build the page.'])}`);
    });

    describe('the agent of a session that another agent starts', () => {
      const agents = () => ({
        ...fakeWithModel(),
        other: { ...fakeWithModel().fake, defaultModel: 'sonnet' },
        third: fakeWithModel().fake,
      });
      const spawn = (caller: string, args: object, tool = 'spawn_session') =>
        client.request('mcp.call', {
          caller: { sessionEnv: caller, parentPid: 0 },
          tool,
          args: { cwd: repo, prompt: 'Build the page.', ...args },
        });
      const started = (text: string) =>
        daemon.store.getSession(/Started session (\S+) /.exec(text)![1]!)!;

      it('is the agent of the caller, not the default agent', async () => {
        await setConfig({ agents: agents() });
        const parent = await client.request('sessions.create', { cwd: repo, agent: 'other' });
        const { text } = await spawn(parent.id, {});
        expect(started(text)).toMatchObject({ agent: 'other', model: 'sonnet' });
        expect(text).toContain('with other');
      });

      it.each(['parent', 'root'])(
        'is the agent of the caller for a %s sibling',
        async (placement) => {
          await setConfig({ agents: agents() });
          const parent = await client.request('sessions.create', { cwd: repo });
          const caller = await client.request('sessions.create', {
            cwd: repo,
            agent: 'other',
            parentId: parent.id,
          });
          const { text } = await spawn(caller.id, { placement }, 'spawn_sibling_session');
          expect(started(text).agent).toBe('other');
        },
      );

      it('is the agent that the caller names', async () => {
        await setConfig({ agents: agents() });
        const parent = await client.request('sessions.create', { cwd: repo, agent: 'other' });
        const { text } = await spawn(parent.id, { agent: 'third' });
        expect(started(text)).toMatchObject({ agent: 'third', model: null });
      });

      it('is the default agent when the configuration no longer has that of the caller', async () => {
        await setConfig({ agents: agents() });
        const parent = await client.request('sessions.create', { cwd: repo, agent: 'other' });
        await setConfig({ agents: fakeWithModel() });
        const { text } = await spawn(parent.id, {});
        expect(started(text).agent).toBe('fake');
      });

      it('names the configured agents when the caller asks for an unknown one', async () => {
        await setConfig({ agents: agents() });
        const parent = await client.request('sessions.create', { cwd: repo });
        await expect(spawn(parent.id, { agent: 'missing' })).rejects.toThrow(
          /missing.*fake, other, third/,
        );
        expect(daemon.store.childrenOf(parent.id)).toEqual([]);
      });
    });

    it('passes the model as one argument that the shell never reads', async () => {
      await setConfig({ agents: fakeWithModel() });
      const marker = join(home, 'marker');
      const model = `x; touch ${marker} $HOME'"`;
      const session = await client.request('sessions.create', { cwd: repo, model });
      expect(await agentArgs(session.id)).toContain(`args: ${JSON.stringify(['--model', model])}`);
      expect(existsSync(marker)).toBe(false);
    });

    it('keeps the model when the session reopens', async () => {
      await setConfig({ agents: fakeWithModel(`${fakeAgentCommand} --resume {id}`) });
      const session = await client.request('sessions.create', { cwd: repo, model: 'opus' });
      await client.request('sessions.stop', { sessionId: session.id });
      daemon.store.updateSession(session.id, { agentSessionId: 'abc' });
      await client.request('sessions.reopen', { sessionId: session.id });
      expect(await agentArgs(session.id)).toContain(
        `args: ${JSON.stringify(['--resume', 'abc', '--model', 'opus'])}`,
      );
    });

    it('refuses to reopen a session whose model the agent can no longer take', async () => {
      await setConfig({ agents: fakeWithModel(`${fakeAgentCommand} --resume {id}`) });
      const session = await client.request('sessions.create', { cwd: repo, model: 'opus' });
      await client.request('sessions.stop', { sessionId: session.id });
      await setConfig({
        agents: { fake: { command: fakeAgentCommand, resume: null } },
      });
      const before = await client.request('terminals.list', { sessionId: session.id });
      await expect(
        client.request('sessions.reopen', { sessionId: session.id }),
      ).rejects.toMatchObject({ code: 'invalid', message: expect.stringContaining('opus') });
      expect(await client.request('terminals.list', { sessionId: session.id })).toEqual(before);
    });

    it('refuses a model for an agent whose configuration takes none', async () => {
      await expect(
        client.request('sessions.create', { cwd: repo, model: 'sonnet' }),
      ).rejects.toMatchObject({ code: 'invalid', message: expect.stringContaining('"model"') });
      expect(await client.request('sessions.list', {})).toEqual([]);
    });

    it('refuses a model that the agent could read as an option', async () => {
      await setConfig({ agents: fakeWithModel() });
      for (const model of ['--settings=x', '  ', 'a\nb'])
        await expect(client.request('sessions.create', { cwd: repo, model })).rejects.toMatchObject(
          { code: 'invalid' },
        );
      expect(await client.request('sessions.list', {})).toEqual([]);
    });
  });

  it('leaves no comment thread when the comment cannot reach the agent', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    await client.request('sessions.stop', { sessionId: session.id });
    await expect(
      client.request('threads.create', {
        sessionId: session.id,
        root: repo,
        path: 'restore.go',
        fromLine: 3,
        toLine: 4,
        body: 'Return the error here.',
      }),
    ).rejects.toMatchObject({ code: 'invalid' });
    expect(daemon.store.threadsOf(session.id)).toEqual([]);
  });

  it('ends the session when its agent terminal exits', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    const shell = await daemon.sessions.openShell(session.id);
    await waitFor(() => daemon.host.buffer(terminal!.id).includes('fake agent ready'));
    await client.request('terminals.write', { terminalId: terminal!.id, data: 'quit\r' });
    await client.request('terminals.write', { terminalId: terminal!.id, data: 'exit\r' });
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

  it('answers a permission prompt only while it is on the screen', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    const show = async (line: string) => {
      await client.request('terminals.write', { terminalId: terminal!.id, data: `${line}\r` });
      await waitFor(() => daemon.host.buffer(terminal!.id).includes(`got: ${line}`));
    };
    const answer = () => client.request('sessions.answer', { sessionId: session.id, allow: true });
    await waitFor(() => daemon.host.buffer(terminal!.id).includes('fake agent ready'));

    const waitOnPermission = () =>
      daemon.store.updateSession(session.id, {
        state: 'needs_you',
        attention: 'Wants to run ls',
        attentionKind: 'permission',
      });
    waitOnPermission();
    await show('Do you want to make this edit?');
    expect(await answer()).toBe(false);

    await show('1. Yes');
    daemon.store.updateSession(session.id, { state: 'working', attention: null });
    expect(await answer()).toBe(false);
    // A GitHub event wants a look, not an answer.
    daemon.store.updateSession(session.id, {
      state: 'needs_you',
      attention: 'Changes requested',
      attentionKind: 'review',
    });
    expect(await answer()).toBe(false);
    waitOnPermission();
    expect(await answer()).toBe(true);
    expect(daemon.sessions.get(session.id)).toMatchObject({
      state: 'working',
      attention: null,
      attentionKind: null,
    });
    expect(await answer()).toBe(false);

    waitOnPermission();
    expect(await client.request('sessions.answer', { sessionId: session.id, allow: false })).toBe(
      true,
    );
    expect(daemon.sessions.get(session.id)).toMatchObject({ state: 'idle', attention: null });
  });

  it('types the answer option that the owner picked into the agent, once', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    await waitFor(() => daemon.host.buffer(terminal!.id).includes('fake agent ready'));
    const choose = (option: number) =>
      client.request('sessions.choose', { sessionId: session.id, option });
    const ask = (attentionKind: 'question' | 'review') =>
      daemon.store.updateSession(session.id, {
        state: 'needs_you',
        attention: 'Merge it?',
        attentionKind,
        attentionOptions: ['Approve', 'Deny'],
      });

    // A GitHub event wants a look, not an answer.
    ask('review');
    expect(await choose(0)).toBe(false);
    ask('question');
    expect(await choose(2)).toBe(false);
    expect(await choose(-1)).toBe(false);
    expect(await choose(1)).toBe(true);
    await waitFor(() => daemon.host.buffer(terminal!.id).includes('got: Deny'));
    expect(daemon.sessions.get(session.id)).toMatchObject({
      state: 'working',
      attention: null,
      attentionOptions: null,
    });
    expect(await choose(0)).toBe(false);

    // A question without options takes no button answer.
    daemon.store.updateSession(session.id, {
      state: 'needs_you',
      attention: 'What next?',
      attentionKind: 'question',
    });
    expect(await choose(0)).toBe(false);
  });

  it('types a saved prompt into the agent, and presses Enter only when asked to', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    await waitFor(() => daemon.host.buffer(terminal!.id).includes('fake agent ready'));
    const send = (text: string, submit: boolean) =>
      client.request('sessions.sendPrompt', { sessionId: session.id, text, submit });

    daemon.store.updateSession(session.id, {
      state: 'needs_you',
      attention: 'What next?',
      attentionKind: 'question',
    });
    expect(await send('draft order', false)).toBe(true);
    await waitFor(() => daemon.host.buffer(terminal!.id).includes('draft order'));
    await new Promise((resolve) => setTimeout(resolve, 3 * SUBMIT_DELAY_MS));
    expect(daemon.host.buffer(terminal!.id)).not.toContain('got: draft order');
    expect(daemon.sessions.get(session.id)).toMatchObject({ state: 'needs_you' });

    // The Enter submits what the input holds: the draft and the prompt.
    expect(await send(' and ship it', true)).toBe(true);
    await waitFor(() => daemon.host.buffer(terminal!.id).includes('got: draft order and ship it'));
    expect(daemon.sessions.get(session.id)).toMatchObject({ state: 'working', attention: null });

    await daemon.sessions.stop(session.id);
    expect(await send('run the review loop', true)).toBe(false);
  });

  it('waits for a draft started during the foreground job check before typing a message', async () => {
    const { session, terminal } = await startSession();
    await daemon.sessions.refreshAgents();
    const sent = daemon.sessions.deliverToAgent(session.id, 'queued comment', {
      label: { from: 'sessionhub', purpose: 'test' },
    });
    daemon.sessions.ownerTypes(terminal.id, 'draft');
    await waitFor(() =>
      daemon.store.activityOf([session.id]).some((entry) => entry.text.includes('draft: test')),
    );
    expect(daemon.host.buffer(terminal.id)).not.toContain('queued comment');
    daemon.sessions.ownerTypes(terminal.id, '\r');
    expect(await sent).toBe(true);
    await waitFor(() => daemon.host.buffer(terminal.id).includes('got: queued comment'));
  });

  it('answers a saved prompt only after the message queued before it and the prompt are typed', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    await waitFor(() => daemon.host.buffer(terminal!.id).includes('fake agent ready'));

    const writes: string[] = [];
    const write = daemon.host.write.bind(daemon.host);
    vi.spyOn(daemon.host, 'write').mockImplementation((id, data) => {
      writes.push(data);
      write(id, data);
    });
    // sendToAgent reads the agent state that refreshAgents keeps, as its callers do.
    await daemon.sessions.refreshAgents();
    expect(
      daemon.sessions.sendToAgent(session.id, 'queued comment', {
        label: { from: 'sessionhub', purpose: 'test' },
      }),
    ).toBe(true);
    expect(
      await client.request('sessions.sendPrompt', {
        sessionId: session.id,
        text: 'draft order',
        submit: false,
      }),
    ).toBe(true);
    expect(writes).toEqual(['queued comment', '\r', 'draft order']);
    vi.restoreAllMocks();
  });

  it('keeps a question that comes while a submitted saved prompt is still typing', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    await waitFor(() => daemon.host.buffer(terminal!.id).includes('fake agent ready'));

    const sent = daemon.sessions.sendPrompt(session.id, 'ship it', true);
    await waitFor(() => daemon.host.buffer(terminal!.id).includes('ship it'));
    daemon.store.updateSession(session.id, {
      state: 'needs_you',
      attention: 'Which branch?',
      attentionKind: 'question',
    });
    expect(await sent).toBe(true);
    expect(daemon.sessions.get(session.id)).toMatchObject({ state: 'needs_you' });
  });

  it('answers a permission prompt whose choices stand inside a box', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    await waitFor(() => daemon.host.buffer(terminal!.id).includes('fake agent ready'));
    for (const line of ['│ Do you want to proceed? │', '│ ❯ 1. Yes │']) {
      await client.request('terminals.write', { terminalId: terminal!.id, data: `${line}\r` });
      await waitFor(() => daemon.host.buffer(terminal!.id).includes(`got: ${line}`));
    }
    daemon.store.updateSession(session.id, {
      state: 'needs_you',
      attention: 'Wants to run ls',
      attentionKind: 'permission',
    });
    expect(await client.request('sessions.answer', { sessionId: session.id, allow: true })).toBe(
      true,
    );
  });

  describe('recovering an interrupted turn', () => {
    it('clears a draft when the terminal passes Ctrl+U through to the fake agent', () => {
      const output = execFileSync(process.execPath, [fakeAgent, '--edit-input'], {
        input: 'my draft\x15marker\rquit\r',
        encoding: 'utf8',
      });
      expect(output).toContain('got: marker');
      expect(output).not.toContain('my draft');
    });

    const recover = async (
      state: 'idle' | 'working' | 'waiting' | 'needs_you',
      agent: 'claude' | 'codex' | null = 'claude',
      spooled: (string | { event: string; toolId?: string; toolName?: string; at?: number })[] = [],
      payload = {},
      live: {
        event: string;
        at: number;
        toolId?: string;
        toolName?: string;
        notice?: string;
      }[] = [],
      beforeRestart?: (sessionId: string, terminalId: string) => Promise<void>,
    ) => {
      const command = agent === 'codex' ? `${fakeCodex(home)} ${fakeAgent}` : fakeAgentCommand;
      if (agent)
        await setConfig({
          remindToReport: !live.some(({ event }) => event === 'Stop'),
          agents: {
            fake: { command, resume: `${command} --resume {id} --edit-input` },
          },
        });
      const { session, terminal: original } = await startSession();
      daemon.store.updateSession(session.id, { state, agentSessionId: 'original' });
      for (const { event, at, toolId, toolName, notice } of live) {
        const answer = await client.request(
          'hooks.event',
          hookEvent(
            event,
            {
              session_id: 'original',
              tool_use_id: toolId,
              tool_name: toolName,
              notification_type: notice,
            },
            { sessionEnv: session.id, at },
          ),
        );
        if (event === 'Stop') expect(answer).toBeNull();
      }
      await beforeRestart?.(session.id, original.id);
      await restartDaemon(
        () => {
          if (!spooled.length) return;
          const events = spooled.map((entry) => {
            const { event, toolId, toolName, at } =
              typeof entry === 'string' ? { event: entry } : entry;
            return JSON.stringify(
              hookEvent(
                event,
                { session_id: 'original', tool_use_id: toolId, tool_name: toolName, ...payload },
                { sessionEnv: session.id, agent: agent ?? 'claude', at: at ?? Date.now() },
              ),
            );
          });
          writeFileSync(paths.spool, events.join('\n') + '\n');
        },
        { spoolDrainMs: 100 },
      );
      await waitFor(() => daemon.sessions.agentRunning(session.id));
      const terminal = daemon.sessions.agentTerminal(session.id)!;
      const output = () => daemon.host.buffer(terminal.id);
      await waitFor(() => output().includes('fake agent ready'));
      const hook = (event: string, id: string | undefined, payload = {}) =>
        client.request(
          'hooks.event',
          hookEvent(
            event,
            { session_id: id, ...payload },
            { sessionEnv: session.id, agent: agent ?? 'claude' },
          ),
        );
      const messages = async () => {
        await daemon.sessions.refreshAgents();
        await daemon.sessions.deliverToAgent(session.id, 'marker', {
          label: { from: 'sessionhub', purpose: 'test' },
        });
        await waitFor(() => output().includes('got: marker'));
        return output().match(/got: \[sessionhub restart\]/g) ?? [];
      };
      const write = (data: string) =>
        client.request('terminals.write', { terminalId: terminal.id, data });
      return { hook, messages, write, output, session };
    };

    it.each(['claude', 'codex'] as const)(
      'sends one continuation after the original %s conversation starts',
      async (agent) => {
        const { hook, messages } = await recover('working', agent);
        await hook('SessionStart', 'original');
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(1);
      },
    );

    it.each(['idle', 'waiting', 'needs_you'] as const)(
      'leaves a %s session alone',
      async (state) => {
        const { hook, messages } = await recover(state);
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(0);
      },
    );

    it.each(['different', undefined])('skips an unconfirmed conversation (%s)', async (id) => {
      const { hook, messages } = await recover('working');
      await hook('SessionStart', id);
      expect(await messages()).toHaveLength(0);
    });

    it.each([
      ['claude', true],
      ['claude', false],
      ['codex', true],
      ['codex', false],
    ] as const)(
      'checks a saved partial %s check-in against the current shell (current: %s)',
      async (agent, current) => {
        const { session } = await recover('idle', agent);
        const pid = current ? agentChain(session.id).ancestors[1]! : process.pid;
        const event = hookEvent(
          'SessionStart',
          { session_id: 'original', source: 'resume' },
          {
            agent,
            sessionEnv: session.id,
            ancestors: [pid],
            ancestorNames: [''],
          },
        );
        writeFileSync(paths.spool, JSON.stringify(event) + '\n');
        await waitFor(() => !existsSync(paths.spool) && !existsSync(paths.spool + '.reading'));
        const resumed = daemon.sessions.get(session.id);
        expect(resumed.hooksSeen).toBe(current);
        expect(ciDelivery(resumed, 'idle')).toBe(current ? 'send' : 'keep');
      },
    );

    it('keeps the Claude identity when a resumed conversation changes ID with partial ancestry', async () => {
      const { session } = await recover('idle');
      const chain = agentChain(session.id);
      const start = (id: string, source: string, ancestry: typeof chain) =>
        client.request(
          'hooks.event',
          hookEvent(
            'SessionStart',
            { session_id: id, source },
            { sessionEnv: session.id, ...ancestry },
          ),
        );
      await start('resumed', 'resume', {
        ancestors: chain.ancestors.slice(0, 2),
        ancestorNames: ['sh', ''],
      });
      expect(daemon.sessions.get(session.id)).toMatchObject({
        agentSessionId: 'resumed',
        hooksSeen: true,
      });
      await start('nested', 'clear', {
        ancestors: [901, 902, ...chain.ancestors],
        ancestorNames: ['sh', 'claude', ...chain.ancestorNames],
      });
      expect(daemon.sessions.get(session.id).agentSessionId).toBe('resumed');
      await start('cleared', 'clear', chain);
      expect(daemon.sessions.get(session.id).agentSessionId).toBe('cleared');
    });

    it('skips a fresh launch without a resume command', async () => {
      const { hook, messages } = await recover('working', null);
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(0);
    });

    it('cancels a queued continuation when the owner submits a draft', async () => {
      const { hook, messages, write, output } = await recover('working');
      await write('my draft');
      await hook('SessionStart', 'original');
      await write('\r');
      await waitFor(() => output().includes('got: my draft'));
      await hook('UserPromptSubmit', 'original');
      await hook('Stop', 'original');
      expect(await messages()).toHaveLength(0);
    });

    it('keeps the message through an idle notice until the owner clears a draft', async () => {
      const { hook, write, output } = await recover('working');
      await write('my draft');
      await hook('SessionStart', 'original');
      await hook('Notification', 'original', { notification_type: 'idle_prompt' });
      await write('\x15');
      await waitFor(() => oneLine(output()).includes('got: [sessionhub restart]'));
    });

    it('keeps the message when the owner presses Enter on an empty line', async () => {
      const { hook, messages, write } = await recover('working');
      await write('\r');
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(1);
    });

    it('withdraws the typed message if a new turn starts before Enter', async () => {
      const { hook, messages, session } = await recover('working');
      const write = daemon.host.write.bind(daemon.host);
      const spy = vi.spyOn(daemon.host, 'write').mockImplementation((id, data) => {
        write(id, data);
        if (data.startsWith('[sessionhub restart]'))
          daemon.store.updateSession(session.id, { state: 'working' });
      });
      try {
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(0);
        expect(spy).toHaveBeenCalledWith(expect.any(String), '\x15');
      } finally {
        spy.mockRestore();
      }
    });

    it('cancels the message when another turn runs first', async () => {
      const { hook, messages } = await recover('working');
      await hook('UserPromptSubmit', 'original');
      await hook('Stop', 'original');
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(0);
    });

    it('keeps the message through an authentication notice before startup', async () => {
      const { hook, messages } = await recover('working');
      await hook('Notification', 'original', { notification_type: 'auth_success' });
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(1);
    });

    it.each([true, false])(
      'checks a spooled start against the resumed terminal (current: %s)',
      async (current) => {
        const { session, messages } = await recover('working');
        const chain = current ? agentChain(session.id) : { ancestors: [12345678] };
        const event = hookEvent(
          'SessionStart',
          { session_id: 'original' },
          { sessionEnv: session.id, ...chain },
        );
        writeFileSync(paths.spool, JSON.stringify(event) + '\n');
        await waitFor(() => !existsSync(paths.spool));
        expect(await messages()).toHaveLength(current ? 1 : 0);
      },
    );

    it('rejects a foreign spooled start before it changes the resumed conversation', async () => {
      const { session, messages } = await recover('working');
      const env = { sessionEnv: session.id };
      const other = hookEvent(
        'SessionStart',
        { session_id: 'other' },
        {
          ...env,
          ancestors: [900, 12345678, 12345679],
          ancestorNames: ['sh', 'claude', 'bash'],
        },
      );
      writeFileSync(paths.spool, JSON.stringify(other) + '\n');
      await waitFor(() => !existsSync(paths.spool));
      expect(daemon.sessions.get(session.id).agentSessionId).toBe('original');
      const chain = agentChain(session.id);
      await client.request(
        'hooks.event',
        hookEvent('SessionStart', { session_id: 'original' }, { ...env, ...chain }),
      );
      expect(await messages()).toHaveLength(1);
    });

    it('ignores a spooled interrupt older than the live start', async () => {
      const { hook, write, session, output } = await recover('working');
      await write('my draft');
      const at = Date.now();
      await waitFor(() => Date.now() > at);
      await hook('SessionStart', 'original');
      const event = hookEvent(
        'Interrupt',
        { session_id: 'original' },
        { sessionEnv: session.id, at },
      );
      writeFileSync(paths.spool, JSON.stringify(event) + '\n');
      await waitFor(() => !existsSync(paths.spool));
      await write('\x15');
      await waitFor(() => oneLine(output()).includes('got: [sessionhub restart]'));
    });

    it.each([
      ['a turn', ['UserPromptSubmit', 'Stop']],
      ['an interrupt', ['Interrupt']],
    ] as const)(
      'cancels the message when the daemon replays %s behind a draft',
      async (_, names) => {
        const { hook, messages, write, session } = await recover('working');
        await write('my draft');
        await hook('SessionStart', 'original');
        const events = names.map((event) =>
          JSON.stringify(hookEvent(event, { session_id: 'original' }, { sessionEnv: session.id })),
        );
        writeFileSync(paths.spool, events.join('\n') + '\n');
        await waitFor(() => !existsSync(paths.spool));
        await write('\x15');
        expect(await messages()).toHaveLength(0);
      },
    );

    it.each(['Stop', 'Interrupt', 'PermissionRequest'])(
      'skips a continuation when startup replays %s',
      async (event) => {
        const { hook, messages } = await recover('working', 'claude', [event]);
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(0);
      },
    );

    it('continues a later turn when startup replays its prompt after a stop', async () => {
      const { hook, messages } = await recover('working', 'claude', ['Stop', 'UserPromptSubmit']);
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(1);
    });

    it.each([
      ['claude', 'Notification', { notification_type: 'permission_prompt' }],
      ['claude', 'PreToolUse', { tool_name: 'AskUserQuestion' }],
      ['codex', 'PreToolUse', { tool_name: 'request_user_input' }],
    ] as const)(
      'leaves a pending %s decision alone on startup (%s)',
      async (agent, event, payload) => {
        const { hook, messages } = await recover('working', agent, [event], payload);
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(0);
      },
    );

    it.each(['\x1b[A', '\x1b[A\x15'])(
      'protects a recalled prompt after %j until submission',
      async (keys) => {
        const { hook, messages, write, session, output } = await recover('working');
        await write(keys);
        await hook('SessionStart', 'original');
        await waitFor(
          () =>
            output().includes('[sessionhub restart]') ||
            daemon.store
              .activityOf([session.id])
              .some((entry) => entry.text.includes('draft: resume interrupted work')),
        );
        expect(output()).not.toContain('[sessionhub restart]');
        await write('\r');
        expect(await messages()).toHaveLength(0);
      },
    );

    it('keeps the message after Left Arrow and Enter on an empty line', async () => {
      const { hook, messages, write } = await recover('working');
      await write('\x1b[D\r');
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(1);
    });

    it.each([false, true])(
      'refreshes a stale foreground group before accepting a Claude start (spooled: %s)',
      async (spooled) => {
        const { hook, messages, session } = await recover('working');
        const chain = agentChain(session.id);
        const job = vi.spyOn(daemon.host, 'runsJob').mockReturnValue(false);
        const refresh = vi.spyOn(daemon.host, 'refreshForeground').mockImplementation(async () => {
          job.mockReturnValue(true);
        });
        try {
          if (spooled) {
            const event = hookEvent(
              'SessionStart',
              { session_id: 'original' },
              { sessionEnv: session.id, ...chain },
            );
            writeFileSync(paths.spool, JSON.stringify(event) + '\n');
            await waitFor(() => !existsSync(paths.spool));
          } else await hook('SessionStart', 'original');
          expect(daemon.sessions.get(session.id).state).toBe('idle');
          expect(await messages()).toHaveLength(1);
        } finally {
          refresh.mockRestore();
          job.mockRestore();
        }
      },
    );

    it('recovers a saved idle session when startup replays a new prompt', async () => {
      const { hook, messages } = await recover('idle', 'claude', ['UserPromptSubmit']);
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(1);
    });

    it.each([
      ['requested', 1],
      ['unrelated', 0],
    ] as const)(
      'reconciles a replayed permission with the %s tool result',
      async (toolId, count) => {
        const { hook, messages } = await recover('working', 'claude', [
          { event: 'PermissionRequest', toolId: 'requested' },
          { event: 'PostToolUse', toolId },
        ]);
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it.each([
      [['second'], 0],
      [['second', 'first'], 1],
    ] as const)(
      'waits for all replayed permissions when results arrive for %j',
      async (ids, count) => {
        const { hook, messages } = await recover('working', 'claude', [
          { event: 'PermissionRequest', toolId: 'first' },
          { event: 'PermissionRequest', toolId: 'second' },
          ...ids.map((toolId) => ({ event: 'PostToolUse' as const, toolId })),
        ]);
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it.each([
      [['second'], 0],
      [['first'], 0],
      [['second', 'first'], 1],
    ] as const)(
      'waits for all live permissions when startup replays results for %j',
      async (ids, count) => {
        const at = Date.now() - 1000;
        const { hook, messages } = await recover(
          'working',
          'claude',
          ids.map((toolId) => ({ event: 'PostToolUse', toolId })),
          {},
          [
            { event: 'PermissionRequest', at, toolId: 'first' },
            { event: 'PermissionRequest', at: at + 1, toolId: 'second' },
          ],
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it.each([
      [1, 'first', 1],
      [-1, 'first', 0],
      [1, 'unrelated', 0],
    ] as const)(
      'checks a delayed result at offset %i for %s against its own request',
      async (offset, toolId, count) => {
        const at = Date.now() - 1000;
        const { hook, messages } = await recover(
          'working',
          'claude',
          [
            { event: 'PostToolUse', at: at + offset, toolId },
            { event: 'PostToolUse', at: at + 3, toolId: 'second' },
          ],
          {},
          [
            { event: 'PermissionRequest', at, toolId: 'first' },
            { event: 'PermissionRequest', at: at + 2, toolId: 'second' },
          ],
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it('resumes when a delayed result finishes the last saved request', async () => {
      const at = Date.now() - 1000;
      const { hook, messages } = await recover(
        'working',
        'claude',
        [{ event: 'PostToolUse', at: at + 1, toolId: 'first' }],
        {},
        [
          { event: 'PermissionRequest', at, toolId: 'first' },
          { event: 'PermissionRequest', at: at + 2, toolId: 'second' },
          { event: 'PostToolUse', at: at + 3, toolId: 'second' },
        ],
      );
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(1);
    });

    it.each([false, true])(
      'waits for permission after a live question is answered (approval replayed: %s)',
      async (approved) => {
        const at = Date.now() - 1000;
        const question = { toolId: 'q', toolName: 'AskUserQuestion' };
        const { hook, messages } = await recover(
          'working',
          'claude',
          approved ? [{ event: 'PostToolUse', toolId: 'p' }] : [],
          {},
          [
            { event: 'PermissionRequest', at, toolId: 'p' },
            { event: 'PreToolUse', at: at + 1, ...question },
            { event: 'PostToolUse', at: at + 2, ...question },
          ],
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(approved ? 1 : 0);
      },
    );

    it.each([
      ['Bash', 'Bash', 1],
      [undefined, undefined, 1],
      ['Bash', 'Write', 0],
    ] as const)(
      'matches a saved anonymous %s permission with a replayed %s result',
      async (request, result, count) => {
        const { hook, messages } = await recover(
          'working',
          'claude',
          ['PostToolUse'],
          { tool_name: result },
          [{ event: 'PermissionRequest', at: Date.now() - 1000, toolName: request }],
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it('does not resume when an anonymous result could match two permissions', async () => {
      const at = Date.now() - 1000;
      const { hook, messages } = await recover(
        'working',
        'claude',
        ['PostToolUse'],
        { tool_name: 'Bash' },
        [
          { event: 'PermissionRequest', at, toolName: 'Bash' },
          { event: 'PermissionRequest', at: at + 1, toolName: 'Bash' },
        ],
      );
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(0);
    });

    it.each([
      ['Stop', 200, 0],
      ['Interrupt', 200, 0],
      ['Stop', 50, 1],
    ] as const)(
      'orders a spooled %s at %i against the prompt despite a later tool result',
      async (event, at, count) => {
        const { hook, messages } = await recover('idle', 'claude', [{ event, at }], {}, [
          { event: 'UserPromptSubmit', at: 100 },
          { event: 'PostToolUse', at: 300, toolId: 'background' },
        ]);
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it('remembers an anonymous approval when an unnamed tool start resumes work', async () => {
      const request = { event: 'PermissionRequest', at: 100, toolName: 'Bash' };
      const { hook, messages } = await recover('working', 'claude', [request], {}, [
        request,
        { event: 'PreToolUse', at: 200 },
        { event: 'PostToolUse', at: 300, toolName: 'Bash' },
      ]);
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(1);
    });

    it('recognizes a completed permission across intervening turns and clock rollback', async () => {
      const request = { event: 'PermissionRequest', at: 400, toolId: 'original' };
      const { hook, messages } = await recover('working', 'claude', [request], {}, [
        request,
        { event: 'PostToolUse', at: 500, toolId: 'original' },
        { event: 'UserPromptSubmit', at: 600 },
        { event: 'UserPromptSubmit', at: 100 },
      ]);
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(1);
    });

    it.each([
      ['Interrupt', true],
      ['Interrupt', false],
      ['Stop', true],
      ['Stop', false],
    ] as const)(
      'keeps a turn closed after a late permission finishes following %s (live: %s)',
      async (event, live) => {
        const ending = { event, at: 200 };
        const { hook, messages } = await recover(
          'working',
          'claude',
          [...(live ? [] : [ending]), { event: 'PostToolUse', at: 400, toolId: 'background' }],
          {},
          [
            { event: 'UserPromptSubmit', at: 100 },
            ...(live ? [ending] : []),
            { event: 'PermissionRequest', at: 300, toolId: 'background' },
          ],
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(0);
      },
    );

    it.each(['Stop', 'Interrupt'])(
      'allows a new prompt between a replayed %s and a pending permission',
      async (event) => {
        const { hook, messages } = await recover(
          'working',
          'claude',
          [
            { event, at: 200 },
            { event: 'UserPromptSubmit', at: 250 },
            { event: 'PostToolUse', at: 400, toolId: 'foreground' },
          ],
          {},
          [
            { event: 'UserPromptSubmit', at: 100 },
            { event: 'PermissionRequest', at: 300, toolId: 'foreground' },
          ],
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(1);
      },
    );

    it.each(['Stop', 'Interrupt'])(
      'honors a spooled %s before a resolved permission notice',
      async (event) => {
        const { hook, messages } = await recover('working', 'claude', [{ event, at: 200 }], {}, [
          { event: 'UserPromptSubmit', at: 100 },
          { event: 'Notification', notice: 'permission_prompt', at: 300, toolId: 'late' },
          { event: 'PostToolUse', at: 400, toolId: 'late' },
        ]);
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(0);
      },
    );

    it.each(['Stop', 'Interrupt'])('checks a replayed tool start after %s', async (event) => {
      const { hook, messages } = await recover(
        'working',
        'claude',
        [
          { event: 'PreToolUse', at: 200, toolId: 'new' },
          { event: 'PermissionRequest', at: 300, toolId: 'new' },
          { event: 'PostToolUse', at: 400, toolId: 'new' },
        ],
        {},
        [{ event, at: 100 }],
      );
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(event === 'Stop' ? 1 : 0);
    });

    it('replays a tool start before its saved permission after Stop', async () => {
      const { hook, messages } = await recover(
        'working',
        'claude',
        [
          { event: 'PreToolUse', at: 200, toolId: 'new' },
          { event: 'PostToolUse', at: 400, toolId: 'new' },
        ],
        {},
        [
          { event: 'Stop', at: 100 },
          { event: 'PermissionRequest', at: 300, toolId: 'new' },
        ],
      );
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(1);
    });

    it('resumes after a blocked Stop and an answered question', async () => {
      const { hook, messages } = await recover(
        'working',
        'claude',
        [],
        {},
        [],
        async (sessionEnv) => {
          const send = (event: string, at: number, payload = {}) =>
            client.request(
              'hooks.event',
              hookEvent(event, { session_id: 'original', ...payload }, { sessionEnv, at }),
            );
          await send('UserPromptSubmit', 100, { prompt: 'Fix it' });
          const stop = await send('Stop', 200);
          expect(JSON.parse(stop!.stdout).decision).toBe('block');
          const question = { tool_name: 'AskUserQuestion', tool_use_id: 'q' };
          await send('PreToolUse', 300, question);
          await send('PostToolUse', 400, question);
          expect(daemon.store.getSession(sessionEnv)?.state).toBe('working');
        },
      );
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(1);
    });

    it('resumes a tool that started live after Stop and finished during replay', async () => {
      const { hook, messages } = await recover(
        'working',
        'claude',
        [{ event: 'PostToolUse', at: 400, toolId: 'new' }],
        {},
        [
          { event: 'Stop', at: 100 },
          { event: 'PreToolUse', at: 200, toolId: 'new' },
          { event: 'PermissionRequest', at: 300, toolId: 'new' },
        ],
      );
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(1);
    });

    it('does not resume an owner-interrupted turn after a late tool starts', async () => {
      const { hook, messages } = await recover('working', 'claude', [], {}, [
        { event: 'UserPromptSubmit', at: 100 },
        { event: 'Interrupt', at: 200 },
        { event: 'PreToolUse', at: 300, toolId: 'late' },
      ]);
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(0);
    });

    it.each(['Stop', 'Interrupt'])(
      'keeps a live %s closed after a background result and restart',
      async (event) => {
        const { hook, messages } = await recover('working', 'claude', [], {}, [
          { event: 'UserPromptSubmit', at: 100 },
          { event, at: 200 },
          { event: 'PostToolUse', at: 300, toolId: 'background' },
        ]);
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(0);
      },
    );

    it.each([
      [500, 1],
      [550, 0],
    ] as const)(
      'checks a Stop at %i from an earlier turn after clock rollback',
      async (at, count) => {
        const { hook, messages } = await recover('idle', 'claude', [{ event: 'Stop', at }], {}, [
          { event: 'Stop', at: 500 },
          { event: 'UserPromptSubmit', at: 600 },
          { event: 'Stop', at: 700 },
          { event: 'UserPromptSubmit', at: 100 },
        ]);
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it.each([
      ['Stop', 500, false, 1],
      ['Stop', 500, true, 1],
      ['Stop', 450, true, 0],
      ['PermissionRequest', 300, false, 1],
      ['PermissionRequest', 300, true, 1],
      ['PermissionRequest', 250, true, 0],
    ] as const)(
      'checks a replayed %s at %i after a Stop, background result and clock rollback (caught up: %s)',
      async (event, at, caughtUp, count) => {
        const { hook, messages } = await recover(
          'working',
          'claude',
          [{ event, at, toolId: event === 'PermissionRequest' ? 'edit' : undefined }],
          {},
          [
            { event: 'PermissionRequest', at: 300, toolId: 'edit' },
            { event: 'PostToolUse', at: 400, toolId: 'edit' },
            { event: 'Stop', at: 500 },
            { event: 'PostToolUse', at: 600, toolId: 'background' },
            { event: 'UserPromptSubmit', at: 100 },
            ...(caughtUp ? [{ event: 'PostToolUse', at: 700, toolId: 'new' }] : []),
          ],
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it.each([
      ['edit', 400, 1],
      [undefined, 400, 1],
      ['edit', 200, 0],
      [undefined, 200, 0],
    ] as const)(
      'checks permission %s at %i against completed requests after clock rollback',
      async (toolId, at, count) => {
        const request = { event: 'PermissionRequest', at: 400, toolId, toolName: 'Edit' };
        const result = { event: 'PostToolUse', at: 500, toolId, toolName: 'Edit' };
        const { hook, messages } = await recover(
          'working',
          'claude',
          [{ ...request, at }, result],
          {},
          [
            request,
            result,
            ...(toolId ? [{ event: 'PostToolUse', at: 600, toolId: 'background' }] : []),
            { event: 'UserPromptSubmit', at: 100 },
          ],
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it.each([
      [50, 1],
      [200, 0],
      [500, 1],
    ] as const)('orders a spooled Stop at %i after a live clock rollback', async (at, count) => {
      const { hook, messages } = await recover('idle', 'claude', [{ event: 'Stop', at }], {}, [
        { event: 'Stop', at: 500 },
        { event: 'UserPromptSubmit', at: 100 },
      ]);
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(count);
    });

    it.each([
      [['first'], 600, 0],
      [['second'], 200, 0],
      [['first', 'second'], 200, 1],
    ] as const)(
      'restores approvals across a clock rollback when results arrive for %j at %i',
      async (ids, at, count) => {
        const { hook, messages } = await recover(
          'working',
          'claude',
          ids.map((toolId, index) => ({ event: 'PostToolUse', at: at + index, toolId })),
          {},
          [
            { event: 'PermissionRequest', at: 500, toolId: 'first' },
            { event: 'PermissionRequest', at: 100, toolId: 'second' },
          ],
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it.each([
      [150, 0],
      [300, 1],
    ] as const)(
      'orders a delayed prompt at %i against a spooled Stop before later tool activity',
      async (at, count) => {
        const { hook, messages } = await recover(
          'working',
          'claude',
          [
            { event: 'Stop', at: 200 },
            { event: 'UserPromptSubmit', at },
          ],
          {},
          [
            { event: 'UserPromptSubmit', at: 100 },
            { event: 'PostToolUse', at: 400, toolId: 'background' },
          ],
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it.each([false, true])(
      'preserves a newer approval when replaying a delayed prompt (resolved: %s)',
      async (resolved) => {
        const request = { event: 'PermissionRequest', at: 300, toolId: 'Edit' };
        const { hook, messages } = await recover(
          'working',
          'claude',
          [{ event: 'UserPromptSubmit', at: 200 }, request],
          {},
          [
            { event: 'UserPromptSubmit', at: 100 },
            request,
            ...(resolved ? [{ event: 'PostToolUse', at: 400, toolId: 'Edit' }] : []),
          ],
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(resolved ? 1 : 0);
      },
    );

    it('honors an unseen Stop before a live authentication notice', async () => {
      const at = Date.now() - 1000;
      const { hook, messages } = await recover(
        'idle',
        'claude',
        [{ event: 'Stop', at: at + 1 }],
        {},
        [
          { event: 'UserPromptSubmit', at },
          { event: 'Notification', at: at + 2, notice: 'auth_success' },
        ],
      );
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(0);
    });

    it.each([
      [-1, 1],
      [1, 0],
    ] as const)(
      'orders a saved stop at offset %i against the persisted prompt',
      async (offset, count) => {
        const at = Date.now() - 1000;
        const { hook, messages } = await recover(
          'idle',
          'claude',
          [{ event: 'Stop', at: at + offset }],
          {},
          [{ event: 'UserPromptSubmit', at }],
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it('keeps a saved permission pending when replay duplicates the prompt', async () => {
      const at = Date.now() - 1000;
      const prompt = { event: 'UserPromptSubmit', at };
      const { hook, messages } = await recover('idle', 'claude', [prompt], {}, [
        prompt,
        { event: 'PermissionRequest', at, toolId: 'pending' },
      ]);
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(0);
    });

    it('matches a replayed result even when the saved request is a duplicate', async () => {
      const at = Date.now() - 1000;
      const request = { event: 'PermissionRequest', at, toolId: 'done' };
      const { hook, messages } = await recover(
        'working',
        'claude',
        [request, { event: 'PostToolUse', at: at + 1, toolId: 'done' }],
        {},
        [request],
      );
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(1);
    });

    it.each([
      ['PermissionRequest', 'Bash'],
      ['PreToolUse', 'AskUserQuestion'],
    ])('keeps an unseen %s pending after unrelated live activity', async (event, tool_name) => {
      const { hook, messages } = await recover(
        'working',
        'claude',
        [{ event, at: 200, toolId: 'second' }],
        { tool_name },
        [
          { event: 'PermissionRequest', at: 100, toolId: 'first' },
          { event: 'PostToolUse', at: 300, toolId: 'first' },
        ],
      );
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(0);
    });

    it.each([
      ['Read', 0],
      ['Edit', 1],
    ] as const)(
      'tracks a standalone permission notice for Edit when replay finishes %s',
      async (toolId, count) => {
        const { hook, messages } = await recover(
          'working',
          'claude',
          [
            ...(toolId === 'Read' ? [{ event: 'PermissionRequest', at: 100, toolId }] : []),
            { event: 'Notification', at: 200, toolId: 'Edit' },
            { event: 'PostToolUse', at: 300, toolId },
          ],
          { notification_type: 'permission_prompt' },
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it.each([
      [200, undefined, 0],
      [200, 'other', 0],
      [200, 'finished', 1],
      [50, undefined, 1],
    ] as const)(
      'checks a delayed permission notice at %i for %s against the turn and result',
      async (at, toolId, count) => {
        const { hook, messages } = await recover(
          'working',
          'claude',
          [{ event: 'Notification', at, toolId }],
          { notification_type: 'permission_prompt' },
          [
            { event: 'UserPromptSubmit', at: 100 },
            { event: 'PostToolUse', at: 300, toolId: 'finished' },
          ],
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it.each([
      { event: 'PreToolUse', toolName: 'Read', count: 0 },
      { event: 'PreToolUse', toolName: 'Bash', toolId: 'other', count: 0 },
      { event: 'PostToolUse', toolName: 'Read', toolId: 'other', count: 0 },
      { event: 'PostToolUse', toolName: 'Bash', toolId: 'other', count: 0 },
      { event: 'PostToolUse', toolName: 'Bash', count: 1 },
    ])(
      'sends $count continuations for a single anonymous Bash approval after $event $toolName $toolId',
      async ({ count, ...activity }) => {
        const { hook, messages } = await recover('working', 'claude', [], {}, [
          { event: 'PermissionRequest', at: 100, toolName: 'Bash' },
          { ...activity, at: 200 },
        ]);
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it.each(['PreToolUse', 'PostToolUse'])(
      'keeps ambiguous approvals pending after unrelated %s',
      async (event) => {
        const { hook, messages } = await recover('working', 'claude', [], {}, [
          { event: 'PermissionRequest', at: 100, toolName: 'Bash' },
          { event: 'PermissionRequest', at: 200, toolName: 'Bash' },
          { event, at: 300, toolId: 'unrelated' },
        ]);
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(0);
      },
    );

    it.each([
      ['Bash', 200, 0],
      ['Read', 300, 1],
    ] as const)(
      'checks a replayed anonymous %s at %i against a saved Read request',
      async (toolName, at, count) => {
        const { hook, messages } = await recover(
          'working',
          'claude',
          [
            { event: 'PermissionRequest', at, toolName },
            { event: 'PostToolUse', at: 400, toolName: 'Read' },
          ],
          {},
          [{ event: 'PermissionRequest', at: 300, toolName: 'Read' }],
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    const showPermission = async (terminalId: string) => {
      await client.request('terminals.write', {
        terminalId,
        data: 'Do you want to make this edit?\r1. Yes\r',
      });
      await waitFor(() => daemon.host.buffer(terminalId).includes('got: 1. Yes'));
    };

    it.each([true, false])(
      'keeps a pending question visible after answering Edit (allow: %s)',
      async (allow) => {
        const { hook, messages } = await recover(
          'working',
          'claude',
          [],
          {},
          [
            { event: 'PreToolUse', at: 100, toolName: 'AskUserQuestion', toolId: 'q' },
            { event: 'PermissionRequest', at: 200, toolName: 'Edit', toolId: 'edit' },
          ],
          async (sessionId, terminalId) => {
            await showPermission(terminalId);
            expect(await client.request('sessions.answer', { sessionId, allow })).toBe(true);
            expect(daemon.sessions.get(sessionId)).toMatchObject({
              state: 'needs_you',
              attention: 'Asks: a question',
            });
            expect(await client.request('sessions.answer', { sessionId, allow })).toBe(false);
          },
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(0);
      },
    );

    it.each(['Stop', 'Interrupt'])(
      'keeps a turn closed after desktop Allow following %s',
      async (event) => {
        const { hook, messages } = await recover(
          'working',
          'claude',
          [],
          {},
          [
            { event: 'UserPromptSubmit', at: 100 },
            { event, at: 200 },
            { event: 'PermissionRequest', at: 300, toolId: 'late' },
          ],
          async (sessionId, terminalId) => {
            await showPermission(terminalId);
            expect(await client.request('sessions.answer', { sessionId, allow: true })).toBe(true);
          },
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(0);
      },
    );

    it.each([
      ['Edit', 150, 1],
      ['Edit', 250, 0],
      ['other', 150, 0],
    ] as const)(
      'orders a permission notice for %s at %i against desktop Deny',
      async (toolId, at, count) => {
        const { hook, messages } = await recover(
          'working',
          'claude',
          [{ event: 'Notification', at, toolId }],
          { notification_type: 'permission_prompt' },
          [
            { event: 'PermissionRequest', at: 80, toolId: 'Read', toolName: 'Read' },
            { event: 'PermissionRequest', at: 100, toolId: 'Edit', toolName: 'Edit' },
          ],
          async (sessionId, terminalId) => {
            await showPermission(terminalId);
            const clock = vi.spyOn(Date, 'now').mockReturnValue(200);
            try {
              expect(await client.request('sessions.answer', { sessionId, allow: false })).toBe(
                true,
              );
            } finally {
              clock.mockRestore();
            }
            await client.request(
              'hooks.event',
              hookEvent(
                'PostToolUse',
                { session_id: 'original', tool_use_id: 'Read' },
                { sessionEnv: sessionId, at: 300 },
              ),
            );
          },
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it.each([
      [100, 1],
      [150, 0],
    ] as const)(
      'checks a replayed anonymous request at %i after desktop Allow and tool completion',
      async (at, count) => {
        const request = { event: 'PermissionRequest', at: 100, toolName: 'Edit' };
        const { hook, messages } = await recover(
          'working',
          'claude',
          [{ ...request, at }],
          {},
          [request],
          async (sessionId, terminalId) => {
            await showPermission(terminalId);
            expect(await client.request('sessions.answer', { sessionId, allow: true })).toBe(true);
            await client.request(
              'hooks.event',
              hookEvent(
                'PostToolUse',
                { session_id: 'original', tool_name: 'Edit' },
                { sessionEnv: sessionId, at: 200 },
              ),
            );
          },
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it.each([
      [undefined, 'idle'],
      ['Edit', 'idle'],
      ['other', 'needs_you'],
    ] as const)(
      'matches a permission notice for %s to the denied request before restart',
      async (toolId, state) => {
        const denied = { event: 'PermissionRequest', at: 100, toolId: 'Edit', toolName: 'Edit' };
        const { hook, messages } = await recover(
          'working',
          'claude',
          [denied],
          {},
          [
            denied,
            ...(toolId === 'other'
              ? [{ event: 'Notification', at: 150, notice: 'permission_prompt', toolId: 'Edit' }]
              : []),
            { event: 'Notification', at: 200, notice: 'permission_prompt', toolId },
          ],
          async (sessionId, terminalId) => {
            expect(daemon.sessions.get(sessionId).attention).toBe('Asks for permission');
            await showPermission(terminalId);
            expect(await client.request('sessions.answer', { sessionId, allow: false })).toBe(true);
            expect(daemon.sessions.get(sessionId).state).toBe(state);
            await client.request(
              'hooks.event',
              hookEvent(
                'PostToolUse',
                { session_id: 'original', tool_use_id: 'background' },
                { sessionEnv: sessionId, at: 300 },
              ),
            );
          },
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(state === 'idle' ? 1 : 0);
      },
    );

    it.each([false, true])(
      'keeps a denied request closed when restart replays it and the other result (notice: %s)',
      async (notice) => {
        const denied = { event: 'PermissionRequest', at: 200, toolId: 'Edit', toolName: 'Edit' };
        const read = {
          event: 'PermissionRequest',
          at: notice ? 220 : 100,
          toolId: 'Read',
          toolName: 'Read',
        };
        const { hook, messages } = await recover(
          'working',
          'claude',
          [denied, { event: 'PostToolUse', at: 300, toolId: 'Read' }],
          {},
          notice
            ? [
                denied,
                read,
                { event: 'Notification', at: 250, notice: 'permission_prompt', toolId: 'Edit' },
              ]
            : [read, denied],
          async (sessionId, terminalId) => {
            await showPermission(terminalId);
            expect(await client.request('sessions.answer', { sessionId, allow: false })).toBe(true);
          },
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(1);
      },
    );

    it.each([
      [true, true, 'Edit'],
      [false, true, 'Edit'],
      [false, true, 'Read'],
      [false, false, 'Read'],
    ] as const)(
      'keeps the other approval pending after a desktop answer (anonymous: %s, allow: %s, first result: %s)',
      async (anonymous, allow, firstResult) => {
        const { session, terminal } = await startSession();
        const send = (event: string, tool_use_id: string) =>
          client.request(
            'hooks.event',
            hookEvent(
              event,
              {
                session_id: 'original',
                tool_use_id: anonymous ? undefined : tool_use_id,
                tool_name: tool_use_id,
              },
              { sessionEnv: session.id },
            ),
          );
        await showPermission(terminal.id);
        await send('PermissionRequest', 'Read');
        await send('PermissionRequest', 'Edit');
        const answer = () => client.request('sessions.answer', { sessionId: session.id, allow });
        expect(await answer()).toBe(true);
        expect(await answer()).toBe(false);
        expect(daemon.sessions.get(session.id).state).toBe('needs_you');
        await send('PostToolUse', firstResult);
        if (firstResult === 'Read') {
          expect(await answer()).toBe(false);
          expect(daemon.sessions.get(session.id).state).toBe('working');
          return;
        }
        if (anonymous) {
          expect(daemon.sessions.get(session.id).state).toBe('needs_you');
          await send('UserPromptSubmit', 'next');
          expect(daemon.sessions.get(session.id).state).toBe('working');
          return;
        }
        expect(await answer()).toBe(false);
        expect(daemon.sessions.get(session.id)).toMatchObject({
          state: 'needs_you',
          attention: 'Wants to run Read',
        });
        await send('PermissionRequest', 'Read');
        expect(await answer()).toBe(true);
        await send('PostToolUse', 'Read');
        expect(daemon.sessions.get(session.id).state).toBe('working');
      },
    );

    it('ignores a delayed approval from before the current turn', async () => {
      const { hook, messages } = await recover(
        'working',
        'claude',
        [{ event: 'PermissionRequest', at: 100, toolId: 'old' }],
        {},
        [
          { event: 'UserPromptSubmit', at: 150 },
          { event: 'PostToolUse', at: 200, toolId: 'new' },
        ],
      );
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(1);
    });

    it.each([
      ['PermissionRequest', 'Bash', undefined, 100, 1],
      ['PermissionRequest', 'Bash', undefined, 150, 0],
      ['PreToolUse', 'AskUserQuestion', 'question', 100, 1],
      ['PreToolUse', 'AskUserQuestion', undefined, 100, 1],
      ['PreToolUse', 'AskUserQuestion', undefined, 150, 0],
    ] as const)(
      'checks %s for %s (%s) at %i against the request an ID-less result completed',
      async (event, toolName, toolId, at, count) => {
        const { hook, messages } = await recover(
          'working',
          'claude',
          [{ event, at, toolId }],
          { tool_name: toolName },
          [
            { event, at: 100, toolId, toolName },
            { event: 'PostToolUse', at: 200, toolName },
          ],
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it('ignores a replayed request older than the saved tool result', async () => {
      const at = Date.now() - 1000;
      const request = { event: 'PermissionRequest', at, toolId: 'done' };
      const { hook, messages } = await recover('working', 'claude', [request], {}, [
        request,
        { event: 'PostToolUse', at: at + 1, toolId: 'done' },
      ]);
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(1);
    });

    it.each([
      ['claude', 'AskUserQuestion', 'question', 'question', 1],
      ['codex', 'request_user_input', undefined, undefined, 1],
      ['claude', 'AskUserQuestion', 'question', 'other', 0],
    ] as const)(
      'matches %s %s request %s against result %s',
      async (agent, tool_name, question, result, count) => {
        const { hook, messages } = await recover(
          'working',
          agent,
          [
            { event: 'PreToolUse', toolId: question },
            { event: 'PostToolUse', toolId: result },
          ],
          { tool_name },
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );
  });

  it('resumes a live session on its own after a restart, and does not end it', async () => {
    const { session } = await startSession();
    await restartDaemon();
    await waitFor(() => !daemon.sessions.get(session.id).needsReopen);
    const terminals = await client.request('terminals.list', { sessionId: session.id });
    const agent = terminals.find((terminal) => terminal.kind === 'agent')!;
    expect(agent.alive).toBe(true);
    await waitFor(() => daemon.host.buffer(agent.id).includes('fake agent ready'));
    expect(daemon.sessions.get(session.id).state).not.toBe('ended');
    const activity = daemon.store.activityOf([session.id]).map((entry) => entry.text);
    expect(activity).toContain('Reopened');
    expect(activity).not.toContain('Ended');
  });

  it.each(['idle', 'starting', 'working'] as const)(
    'keeps a completed %s session in Done without relaunching it after a restart',
    async (state) => {
      const { session } = await startSession();
      const done = {
        delivered: [],
        leftOut: [],
        summary: 'Finished.',
        at: Date.now(),
        clearedAt: null,
      };
      daemon.store.updateSession(session.id, { state, done, agentSessionId: 'original' });
      await restartDaemon();
      expect(daemon.sessions.get(session.id)).toMatchObject({
        state: 'ended',
        needsReopen: false,
        done,
      });
      expect(daemon.sessions.agentRunning(session.id)).toBe(false);
      await client.request('sessions.reopen', { sessionId: session.id });
      await waitFor(() => daemon.sessions.agentRunning(session.id));
    },
  );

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

  it.each(['idle', 'waiting', 'needs_you'] as const)(
    'keeps a resumed %s session out of Starting before its first hook',
    async (state) => {
      await setConfig({
        agents: {
          fake: { command: fakeAgentCommand, resume: `${fakeAgentCommand} --resume {id}` },
        },
      });
      const { session } = await startSession();
      const wait =
        state === 'waiting'
          ? { attention: 'CI on #5', waitingSince: Date.now() }
          : state === 'needs_you'
            ? { attention: 'CI overdue', attentionKind: 'overdue' as const, waitingSince: null }
            : {};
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

  it('keeps an overdue alert when a wait expires during reopen', async () => {
    daemon.store.insertSession(
      sessionRecord({
        id: 'expired',
        agent: 'fake',
        cwd: repo,
        state: 'waiting',
        attention: 'CI on #5',
        waitingSince: 1,
        needsReopen: true,
      }),
    );
    vi.spyOn(daemon.sessions, 'refreshAgents').mockImplementationOnce(async () => {
      daemon.sessions.expireWaits(Date.now());
    });
    await daemon.sessions.resumeAfterStart();
    expect(daemon.sessions.get('expired')).toMatchObject({
      state: 'needs_you',
      attentionKind: 'overdue',
      waitingSince: null,
      needsReopen: false,
    });
  });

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

  it('refuses a second start and leaves the sessions of the running daemon alone', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const second = new Daemon({ paths, env: daemonEnv(), pollHosts: false });
    await expect(second.start()).rejects.toThrow(/another daemon/);
    await second.stop();
    expect(daemon.sessions.get(session.id)).toMatchObject({ needsReopen: false });
    expect(await client.request('hello', { client: 'test' })).toMatchObject({ pid: process.pid });
  });

  it('reads every good spooled event at start, past an event it cannot handle', async () => {
    await restartDaemon(() => {
      const event = (agent: string, at: number, sessionId: string) =>
        JSON.stringify({
          agent,
          event: 'SessionStart',
          payload: { session_id: sessionId, cwd: repo },
          sessionEnv: null,
          configDir: null,
          ancestors: [],
          at,
        });
      writeFileSync(
        paths.spool,
        [event('unsupported', 1, 'x'), '7', '{"cut short', event('claude', 2, 'abc')].join('\n') +
          '\n',
      );
    });
    expect(await client.request('sessions.list', {})).toMatchObject([
      { outside: true, agentSessionId: 'abc' },
    ]);
    expect(existsSync(paths.spool)).toBe(false);
  });

  it('types no comment into the shell that stays after the agent exits', async () => {
    const { session, terminal } = await startSession();
    await client.request('terminals.write', { terminalId: terminal.id, data: 'quit\r' });
    await waitFor(() => !daemon.sessions.agentRunning(session.id));
    const marker = join(home, 'marker');
    await expect(
      client.request('threads.create', {
        sessionId: session.id,
        root: repo,
        path: 'restore.go',
        fromLine: 3,
        toLine: 4,
        body: `touch ${marker}`,
      }),
    ).rejects.toMatchObject({ code: 'invalid' });
    expect(daemon.host.isAlive(terminal.id)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(existsSync(marker)).toBe(false);
  });

  it('types no queued saved prompt into the shell when the agent exits before its turn', async () => {
    const { session, terminal } = await startSession();
    const marker = join(home, 'prompt-marker');
    await daemon.sessions.refreshAgents();
    expect(
      daemon.sessions.sendToAgent(session.id, 'quit', {
        label: { from: 'sessionhub', purpose: 'test' },
      }),
    ).toBe(true);
    expect(await daemon.sessions.sendPrompt(session.id, `touch ${marker}`, true)).toBe(false);
    expect(daemon.host.isAlive(terminal.id)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(existsSync(marker)).toBe(false);
  });

  it('reports a queued saved prompt as not sent when a reopen replaces the agent terminal', async () => {
    const { session, terminal } = await startSession();
    const refresh = daemon.sessions.refreshAgents.bind(daemon.sessions);
    await refresh();
    expect(
      daemon.sessions.sendToAgent(session.id, 'first', {
        label: { from: 'sessionhub', purpose: 'test' },
      }),
    ).toBe(true);
    const sent = daemon.sessions.sendPrompt(session.id, 'second', false);
    // The check before the Enter of the first message finds a new terminal in its place.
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
    expect(daemon.host.isAlive(terminal.id)).toBe(false);
    vi.restoreAllMocks();
  });

  it('counts an agent that a wrapper script starts as running, and the bare shell not', async () => {
    const wrapper = join(home, 'agent-wrapper.sh');
    // No exec: the script stays in the foreground, and the agent runs below it.
    writeFileSync(wrapper, `export WIDGETS=1\n${fakeAgentCommand} "$@"\n`);
    await setConfig({ agents: { fake: { command: `/bin/sh ${slashed(wrapper)}`, resume: null } } });
    const { session, terminal } = await startSession();
    expect(daemon.sessions.agentRunning(session.id)).toBe(true);
    await client.request('terminals.write', { terminalId: terminal.id, data: 'quit\r' });
    await waitFor(() => !daemon.sessions.agentRunning(session.id));
  });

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
      const restarting = restartDaemon();
      setTimeout(release.resolve, 100);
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
      const created = sessionWorktree('slow0h0h');
      const parent = await client.request('sessions.create', { cwd: created.path });
      const child = await daemon.sessions.create({ cwd: '.', prompt: 'A', parentId: parent.id });
      daemon.store.updateSession(parent.id, { createdWorktree: created });
      const childTerminals = new Set(daemon.sessions.terminals(child.id).map(({ id }) => id));
      const waitForExit = daemon.host.waitForExit.bind(daemon.host);
      let folderWhenChildStopped: boolean | null = null;
      vi.spyOn(daemon.host, 'waitForExit').mockImplementation(async (id, timeoutMs) => {
        await waitForExit(id, timeoutMs);
        if (!childTerminals.has(id)) return;
        await new Promise((resolve) => setTimeout(resolve, 300));
        folderWhenChildStopped = existsSync(created.path);
      });
      await client.request('sessions.archive', {
        sessionId: parent.id,
        running: 'archive',
      });
      expect(folderWhenChildStopped).toBe(true);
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

    it('starts a new session in the worktree only after its cleanup ended', async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let asked = false;
      await restartDaemon(() => {}, {
        processFolders: async () => {
          asked = true;
          await gate;
          return [];
        },
      });
      const created = sessionWorktree('late0j0j');
      const session = await client.request('sessions.create', { cwd: created.path });
      daemon.store.updateSession(session.id, { createdWorktree: created });
      const archived = daemon.sessions.archive(session.id, 'archive');
      await waitFor(() => asked);
      let settled = false;
      const late = daemon.sessions.create({ cwd: created.path });
      void late.then(
        () => (settled = true),
        () => (settled = true),
      );
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(settled).toBe(false);
      release();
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
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let asked = false;
      await restartDaemon(() => {}, {
        processFolders: async () => {
          asked = true;
          await gate;
          return [];
        },
      });
      const created = sessionWorktree('shell0l0');
      const session = await client.request('sessions.create', { cwd: created.path });
      daemon.store.updateSession(session.id, { createdWorktree: created });
      const archived = daemon.sessions.archive(session.id, 'archive');
      await waitFor(() => asked);
      await expect(daemon.sessions.openShell(session.id)).rejects.toThrow(
        'the session is archived',
      );
      release();
      await archived;
      await expect(
        client.request('terminals.openShell', { sessionId: session.id }),
      ).rejects.toMatchObject({ code: 'invalid' });
    });

    it('opens a shell in a worktree under cleanup only after the cleanup ended', async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let asked = false;
      await restartDaemon(() => {}, {
        processFolders: async () => {
          asked = true;
          await gate;
          return [];
        },
      });
      const created = sessionWorktree('shell0m0');
      const archivedSession = await client.request('sessions.create', { cwd: created.path });
      const other = await client.request('sessions.create', { cwd: created.path });
      daemon.store.updateSession(archivedSession.id, { createdWorktree: created });
      const archived = daemon.sessions.archive(archivedSession.id, 'archive');
      await waitFor(() => asked);
      let settled = false;
      const shell = daemon.sessions.openShell(other.id);
      void shell.then(
        () => (settled = true),
        () => (settled = true),
      );
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(settled).toBe(false);
      release();
      await archived;
      expect(existsSync(created.path)).toBe(true);
      expect(await shell).toMatchObject({ kind: 'shell', cwd: created.path, alive: true });
    });

    /** Restarts the daemon with a cleanup that waits for `release` before it reads processes. */
    const holdCleanup = async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let asked = false;
      await restartDaemon(() => {}, {
        processFolders: async () => {
          asked = true;
          await gate;
          return [];
        },
      });
      return { release, started: () => waitFor(() => asked) };
    };

    it('refuses an external terminal for an archived session, also while its cleanup runs', async () => {
      const cleanup = await holdCleanup();
      await setConfig({ externalTerminal: `sh -c "touch '{dir}/opened'"` });
      const created = sessionWorktree('extern0o');
      const session = await client.request('sessions.create', { cwd: created.path });
      daemon.store.updateSession(session.id, { createdWorktree: created });
      writeFileSync(join(created.path, 'draft.txt'), 'draft\n');
      const archived = daemon.sessions.archive(session.id, 'archive');
      await cleanup.started();
      await expect(daemon.sessions.openExternal(session.id)).rejects.toThrow(
        'the session is archived',
      );
      cleanup.release();
      await archived;
      await expect(
        client.request('terminals.openExternal', { sessionId: session.id }),
      ).rejects.toMatchObject({ code: 'invalid' });
      await new Promise((resolve) => setTimeout(resolve, 200));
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
      await cleanup.started();
      let settled = false;
      const opened = daemon.sessions.openExternal(other.id);
      void opened.then(
        () => (settled = true),
        () => (settled = true),
      );
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(settled).toBe(false);
      cleanup.release();
      await archived;
      await opened;
      await waitFor(() => existsSync(join(created.path, 'opened')));
    });

    it('refuses the editor for an archived session, also while its cleanup runs', async () => {
      const cleanup = await holdCleanup();
      await setConfig({ editor: `sh -c "touch '{dir}/edited'"` });
      const created = sessionWorktree('editor0q');
      const session = await client.request('sessions.create', { cwd: created.path });
      daemon.store.updateSession(session.id, { createdWorktree: created });
      writeFileSync(join(created.path, 'draft.txt'), 'draft\n');
      const archived = daemon.sessions.archive(session.id, 'archive');
      await cleanup.started();
      await expect(daemon.sessions.openInEditor(session.id)).rejects.toThrow(
        'the session is archived',
      );
      cleanup.release();
      await archived;
      await expect(
        client.request('sessions.openInEditor', { sessionId: session.id }),
      ).rejects.toMatchObject({ code: 'invalid' });
      await new Promise((resolve) => setTimeout(resolve, 200));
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
      await cleanup.started();
      let settled = false;
      const opened = daemon.sessions.openInEditor(other.id);
      void opened.then(
        () => (settled = true),
        () => (settled = true),
      );
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(settled).toBe(false);
      cleanup.release();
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
      await cleanup.started();
      let settled = false;
      const reopened = daemon.sessions.reopen(other.id);
      void reopened.then(
        () => (settled = true),
        () => (settled = true),
      );
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(settled).toBe(false);
      cleanup.release();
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
      await cleanup.started();
      return { created, other, archived, release: cleanup.release };
    };

    /** Whether `promise` settles within 200 ms. */
    const settlesSoon = async (promise: Promise<unknown>) => {
      let settled = false;
      void promise.then(
        () => (settled = true),
        () => (settled = true),
      );
      await new Promise((resolve) => setTimeout(resolve, 200));
      return settled;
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
        const create = sessionWorktrees.createSessionWorktree;
        const spy = vi
          .spyOn(sessionWorktrees, 'createSessionWorktree')
          .mockImplementationOnce((options) =>
            create({
              ...options,
              reservePath(destination) {
                const reservation = options.reservePath!(destination);
                ready.release();
                return reservation;
              },
            }),
          );
        const start = Promise.allSettled([
          daemon.sessions.create({ cwd: repo }, 'agent', { siblingOf: other.id }),
        ]);
        try {
          await Promise.race([ready.held, start]);
          expect(await settlesSoon(start)).toBe(false);
          expect(existsSync(path)).toBe(false);
        } finally {
          spy.mockRestore();
          release();
        }
        await archived;
        if (kept)
          expect(await start).toMatchObject([{ status: 'fulfilled', value: { cwd: path } }]);
        else {
          expect(await start).toMatchObject([
            { status: 'rejected', reason: { code: 'worktree_failed' } },
          ]);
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
        await ready.held;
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
      const start = daemon.sessions.create(
        { cwd: created.path, warnIfWorktreeInUse: true },
        'agent',
        { siblingOf: caller.id },
      );
      const archived = daemon.sessions.archive(owner.id, 'archive');
      try {
        await cleanup.started();
        expect(await settlesSoon(start)).toBe(false);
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
      const { created, other, archived, release } = await heldArchive('declare0', false);
      const declared = client.request('mcp.call', {
        caller: { sessionEnv: other.id, parentPid: 0 },
        tool: 'declare_workspace',
        args: { path: created.path },
      });
      expect(await settlesSoon(declared)).toBe(false);
      release();
      await archived;
      await expect(declared).rejects.toMatchObject({
        code: 'invalid',
        message: `${created.path} is not a folder`,
      });
      expect(existsSync(created.path)).toBe(false);
    });

    it('records a workspace declaration that waited for a cleanup that kept the folder', async () => {
      const { created, other, archived, release } = await heldArchive('declare1', true);
      const declared = client.request('mcp.call', {
        caller: { sessionEnv: other.id, parentPid: 0 },
        tool: 'declare_workspace',
        args: { path: created.path },
      });
      expect(await settlesSoon(declared)).toBe(false);
      release();
      await archived;
      expect(await declared).toEqual({ text: `Recorded ${created.path}.` });
      expect(daemon.sessions.get(other.id).workspaces).toContain(created.path);
    });

    it('fails a file editor that waited for a cleanup that removed its folder', async () => {
      await setConfig({ editor: `sh -c "touch '{dir}/edited'"` });
      const { created, other, archived, release } = await heldArchive('files0t0', false);
      const opened = client.request('files.openInEditor', {
        sessionId: other.id,
        root: created.path,
        path: 'restore.go',
        line: 1,
      });
      expect(await settlesSoon(opened)).toBe(false);
      release();
      await archived;
      await expect(opened).rejects.toMatchObject({
        code: 'invalid',
        message: `${created.path} is not a folder`,
      });
    });

    it('opens a worktree in the editor only after a cleanup that kept it', async () => {
      await setConfig({ editor: `sh -c "touch '{dir}/edited'"` });
      const { created, other, archived, release } = await heldArchive('trees0u0', false, true);
      const opened = client.request('worktrees.openInEditor', {
        sessionId: other.id,
        path: created.path,
      });
      expect(await settlesSoon(opened)).toBe(false);
      release();
      await archived;
      await opened;
      await waitFor(() => existsSync(join(created.path, 'edited')));
    });

    it('fails a worktree editor that waited for a cleanup that removed the worktree', async () => {
      await setConfig({ editor: `sh -c "touch '{dir}/edited'"` });
      const { created, other, archived, release } = await heldArchive('trees1v0', false);
      // The marker says that the other session made the worktree, so its Worktrees tab
      // lists it, but the other session does not work in it.
      writeFileSync(join(repo, '.git', 'worktrees', 'trees1v0', MARKER_FILE), `${other.id}\n`);
      const opened = client.request('worktrees.openInEditor', {
        sessionId: other.id,
        path: created.path,
      });
      expect(await settlesSoon(opened)).toBe(false);
      release();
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
      const stopped = gate();
      const waitForExit = daemon.host.waitForExit.bind(daemon.host);
      vi.spyOn(daemon.host, 'waitForExit').mockImplementation(async (id, timeoutMs) => {
        await waitForExit(id, timeoutMs);
        await stopped.held;
      });
      const archived = daemon.sessions.archive(session.id, 'archive');
      await new Promise((resolve) => setTimeout(resolve, 100));
      stopped.release();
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

  it('does not stop as idle while a session is live', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    expect(await client.request('daemon.stopIfIdle', {})).toBe(false);
    expect((await client.request('sessions.reopen', { sessionId: session.id })).id).toBe(
      session.id,
    );
  });

  it('does not stop as idle while a session that is not in the list yet starts', async () => {
    const start = client.request('sessions.create', { cwd: repo });
    const stop = client.request('daemon.stopIfIdle', {});
    expect(await stop).toBe(false);
    expect((await start).state).toBe('starting');
  });

  it('does not stop as idle while a session waits for the cleanup of its folder', async () => {
    const cleanup = Promise.withResolvers<void>();
    const cleaning = daemon.sessions['cleaning'];
    const folder = realpathSync(repo);
    cleaning.set(folder, cleanup.promise);
    const start = client.request('sessions.create', { cwd: repo });
    start.catch(() => {});
    expect(await client.request('daemon.stopIfIdle', {})).toBe(false);
    cleaning.delete(folder);
    cleanup.resolve();
    expect((await start).state).toBe('starting');
  });

  it('does not stop as idle while an ended session has a live shell', async () => {
    const { id: sessionId } = await client.request('sessions.create', { cwd: repo });
    await client.request('sessions.stop', { sessionId });
    const shell = await client.request('terminals.openShell', { sessionId });
    expect(await client.request('daemon.stopIfIdle', {})).toBe(false);
    await client.request('terminals.close', { terminalId: shell.id });
    await waitFor(() => !daemon.sessions['host'].isAlive(shell.id));
    expect(await client.request('daemon.stopIfIdle', {})).toBe(true);
    await daemon.stopped;
  });

  it('does not stop as idle while an ended session reopens', async () => {
    const { id: sessionId } = await client.request('sessions.create', { cwd: repo });
    await client.request('sessions.stop', { sessionId });
    const reopen = client.request('sessions.reopen', { sessionId });
    const stop = client.request('daemon.stopIfIdle', {});
    reopen.catch(() => {});
    expect(await stop).toBe(false);
    expect((await reopen).state).toBe('starting');
  });

  it('stops as idle after a reopen failed', async () => {
    await expect(client.request('sessions.reopen', { sessionId: 'none' })).rejects.toThrow();
    expect(await client.request('daemon.stopIfIdle', {})).toBe(true);
    await daemon.stopped;
  });

  it('refuses a session as soon as an idle stop begins', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    await client.request('sessions.stop', { sessionId: session.id });
    expect(daemon.sessions.beginStopIfIdle()).toBe(true);
    await expect(client.request('sessions.create', { cwd: repo })).rejects.toThrow(
      'sessionhub is stopping',
    );
  });

  it('opens no terminal while the daemon stops, and leaves the session for the next start', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    await client.request('sessions.stop', { sessionId: session.id });
    const before = daemon.sessions.get(session.id);
    daemon.sessions.beginStop();
    for (const open of ['terminals.openShell', 'sessions.reopen'] as const)
      await expect(client.request(open, { sessionId: session.id })).rejects.toThrow(
        'sessionhub is stopping',
      );
    expect(daemon.sessions.get(session.id)).toEqual(before);
    const terminals = await client.request('terminals.list', { sessionId: session.id });
    expect(terminals.filter((terminal) => terminal.alive)).toEqual([]);
  });

  it('sends a message to Codex through its queue, also while the owner has a draft', async () => {
    const codex = fakeCodex(home);
    const log = join(home, 'queue.json');
    writeFileSync(
      join(repo, 'queue'),
      `require('node:fs').writeFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)));`,
    );
    await setConfig({ agents: { codex: { command: `${codex} ${fakeAgent}`, resume: null } } });
    const session = await client.request('sessions.create', { cwd: repo, agent: 'codex' });
    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    expect(await waitForAgentArgs(() => daemon.host.buffer(terminal!.id))).toEqual(['--no-daemon']);

    const threadId = '01a289eb-65e1-7433-8a5f-46b2d51483c5';
    await client.request('hooks.event', {
      agent: 'codex',
      event: 'SessionStart',
      payload: { session_id: threadId },
      sessionEnv: session.id,
      configDir: null,
      ancestors: [],
      searchPath: process.env.PATH!,
      at: Date.now(),
    });
    await client.request('terminals.write', { terminalId: terminal!.id, data: 'half a thought' });
    await daemon.sessions.refreshAgents();
    const label = { from: 'sessionhub', purpose: 'test' } as const;
    expect(await daemon.sessions.deliverToAgent(session.id, '-- Fix it', { label })).toBe(true);
    expect(JSON.parse(readFileSync(log, 'utf8'))).toEqual([
      `--thread=${threadId}`,
      expect.stringMatching(/^--message=-- Fix it\n/),
    ]);
    expect(daemon.host.buffer(terminal!.id)).not.toContain('Fix it');
  });

  // Codex runs its first hook when a turn starts, so these resumed agents never check in alone.
  describe('a resumed Codex before its first hook', () => {
    const threadId = '01a289eb-65e1-7433-8a5f-46b2d51483c5';
    const label = { from: 'sessionhub', purpose: 'test' } as const;
    const checkIn = (sessionId: string, searchPath?: string, event = 'SessionStart') =>
      client.request('hooks.event', {
        ...hookEvent(
          event,
          { session_id: threadId, source: 'resume' },
          { agent: 'codex', sessionEnv: sessionId, ...agentChain(sessionId) },
        ),
        ...(searchPath ? { searchPath } : {}),
      });
    const queued = () => {
      const log = join(home, 'queue.log');
      return existsSync(log) ? readFileSync(log, 'utf8') : '';
    };
    const output = (sessionId: string) =>
      daemon.host.buffer(daemon.sessions.agentTerminal(sessionId)!.id);
    const deliver = async (sessionId: string, text: string) => {
      await daemon.sessions.refreshAgents();
      return daemon.sessions.deliverToAgent(sessionId, text, { label });
    };
    const start = async ({ searchPath = process.env.PATH } = {}) => {
      writeFileSync(
        join(repo, 'queue'),
        `const fs = require('node:fs');
        if (fs.existsSync(${JSON.stringify(join(home, 'queue-fails'))})) process.exit(1);
        fs.appendFileSync(${JSON.stringify(join(home, 'queue.log'))}, process.argv.slice(2).join(' ') + '\\n');`,
      );
      const command = `${fakeCodex(home)} ${fakeAgent}`;
      await setConfig({
        agents: { codex: { command, resume: `${command} --resume {id} --edit-input` } },
      });
      const session = await client.request('sessions.create', { cwd: repo, agent: 'codex' });
      await waitFor(() => output(session.id).includes('fake agent ready'));
      await checkIn(session.id, searchPath);
      return session.id;
    };
    const restart = async (id: string, state: 'waiting' | 'working') => {
      daemon.store.updateSession(id, {
        state,
        ...(state === 'waiting' ? { attention: 'CI on #5', waitingSince: Date.now() } : {}),
      });
      await restartDaemon();
      await waitFor(() => output(id).includes('fake agent ready'));
    };

    it('takes a message in its queue after a restart, and keeps its wait', async () => {
      const id = await start();
      await restart(id, 'waiting');
      await waitFor(() => daemon.sessions.tracksTurns(id));
      expect(daemon.sessions.get(id)).toMatchObject({ state: 'waiting', hooksSeen: false });
      expect(await deliver(id, 'Rename it.')).toBe(true);
      expect(queued()).toContain(`--thread=${threadId} --message=Rename it.`);
      expect(output(id)).not.toContain('Rename it.');
    });

    it('continues an interrupted turn once', async () => {
      const id = await start();
      await restart(id, 'working');
      await waitFor(() => queued().includes('[sessionhub restart]'));
      await checkIn(id, process.env.PATH);
      expect(await deliver(id, 'marker')).toBe(true);
      expect(queued().match(/\[sessionhub restart\]/g)).toHaveLength(1);
      expect(output(id)).not.toContain('[sessionhub restart]');
    });

    it('is idle and takes messages when the owner reopens it', async () => {
      const id = await start();
      await client.request('sessions.stop', { sessionId: id });
      await client.request('sessions.reopen', { sessionId: id });
      await waitFor(() => daemon.sessions.get(id).state === 'idle');
      expect(await deliver(id, 'Rename it.')).toBe(true);
      expect(queued()).toContain('--message=Rename it.');
    });

    it('tracks the turns of the new process after the owner reopens it', async () => {
      const id = await start();
      await client.request('sessions.stop', { sessionId: id });
      await client.request('sessions.reopen', { sessionId: id });
      // On Windows the session can turn idle before the process that agentChain looks for exists.
      await waitFor(() => output(id).includes('fake agent ready'));
      await waitFor(() => daemon.sessions.get(id).state === 'idle');
      await checkIn(id, process.env.PATH);
      expect(daemon.sessions.get(id).hooksSeen).toBe(true);
      await checkIn(id, process.env.PATH, 'UserPromptSubmit');
      expect(daemon.sessions.get(id).state).toBe('working');
    });

    it('never gets a message as typed text when its queue fails', async () => {
      const id = await start();
      await restart(id, 'waiting');
      await waitFor(() => daemon.sessions.tracksTurns(id));
      writeFileSync(join(home, 'queue-fails'), '');
      const errors = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      const sent = deliver(id, 'Rename it.');
      await waitFor(() => errors.mock.calls.some(([text]) => String(text).includes('codex queue')));
      errors.mockRestore();
      rmSync(join(home, 'queue-fails'));
      expect(output(id)).not.toContain('Rename it.');
      await checkIn(id, process.env.PATH);
      expect(await sent).toBe(true);
      expect(queued()).toContain('--message=Rename it.');
      expect(output(id)).not.toContain('Rename it.');
    });

    it('stays out of reach when no earlier hook gave its PATH', async () => {
      const id = await start({ searchPath: '' });
      await restart(id, 'waiting');
      await waitFor(() => daemon.sessions.agentRunning(id));
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(daemon.sessions.tracksTurns(id)).toBe(false);
    });
  });

  describe('agent instructions', () => {
    let claude: string;
    const instructionsFile = (sessionId: string) =>
      join(paths.stateDir, 'agent-instructions', `${sessionId}.md`);
    const argsOf = async (sessionId: string) => {
      const [terminal] = await client.request('terminals.list', { sessionId });
      return waitForAgentArgs(() => daemon.host.buffer(terminal!.id));
    };
    /** The instructions of the session without the rule about messages, and that rule. */
    const instructionsOf = (sessionId: string) => {
      const text = readFileSync(instructionsFile(sessionId), 'utf8').trimEnd();
      const code = text.match(/Sent through sessionhub, code (\w+)\./)?.[1];
      const rule = messageRule(code!);
      expect(text).toContain(rule);
      return text.replace(rule, '').trim();
    };
    const setReviews = async (patch: Partial<Config['reviews']>) => {
      const config = await client.request('config.get', {});
      await client.request('config.set', {
        config: { ...config, reviews: { ...config.reviews, ...patch } },
      });
    };

    beforeEach(async () => {
      // A program named claude that is the fake agent, so that the Claude side is used.
      claude = slashed(join(home, 'bin', 'claude'));
      mkdirSync(join(home, 'bin'));
      writeFileSync(claude, `#!/bin/sh\nexec ${fakeAgentCommand} "$@"\n`, {
        mode: 0o755,
      });
      await setConfig({
        agents: {
          claude: { command: claude, resume: `${claude} --resume {id}`, prompt: '-- {prompt}' },
          fake: { command: fakeAgentCommand, resume: null },
        },
        agentInstructions: 'Report to the hub.',
      });
    });

    it('hands Claude a file with the general text, and leaves the auto-fix rule out while auto-fix is off', async () => {
      await setReviews({ autoFix: false, autoFixRule: 'No review loops.', ciResults: false });
      const session = await client.request('sessions.create', { cwd: repo, agent: 'claude' });
      const file = instructionsFile(session.id);
      expect(await argsOf(session.id)).toEqual(['--append-system-prompt-file', file]);
      expect(instructionsOf(session.id)).toBe('Report to the hub.');
      if (!windowsLacks('file modes')) expect(statSync(file).mode & 0o777).toBe(0o600);
    });

    it('puts the file before the prompt arguments', async () => {
      const session = await client.request('sessions.create', {
        cwd: repo,
        agent: 'claude',
        prompt: 'Say hello.',
      });
      expect(await argsOf(session.id)).toEqual([
        '--append-system-prompt-file',
        instructionsFile(session.id),
        '--',
        'Say hello.',
      ]);
    });

    it('writes the settings of the moment again when the session reopens, with the rule while auto-fix is on', async () => {
      const session = await client.request('sessions.create', { cwd: repo, agent: 'claude' });
      await argsOf(session.id);
      await client.request('sessions.stop', { sessionId: session.id });
      await setConfig({
        hosts: { github: { enabled: true, liveIntervalMinutes: 2, idleIntervalMinutes: 15 } },
      });
      await setReviews({ autoFix: true, autoFixRule: 'No review loops.', ciRule: 'Wait for CI.' });
      daemon.store.updateSession(session.id, { agentSessionId: 'abc' });
      await client.request('sessions.reopen', { sessionId: session.id });
      const file = instructionsFile(session.id);
      expect(await argsOf(session.id)).toEqual([
        '--resume',
        'abc',
        '--append-system-prompt-file',
        file,
      ]);
      expect(instructionsOf(session.id)).toBe(
        'Report to the hub.\n\nNo review loops.\n\nWait for CI.',
      );
    });

    it('leaves out the CI rule while sessionhub does not read GitHub', async () => {
      await setReviews({ autoFix: false, ciResults: true, ciRule: 'Wait for CI.' });
      const session = await client.request('sessions.create', { cwd: repo, agent: 'claude' });
      await argsOf(session.id);
      expect(readFileSync(instructionsFile(session.id), 'utf8')).not.toContain('Wait for CI.');
    });

    it('tells Claude only how sessionhub sends messages when the instructions are empty', async () => {
      await setConfig({ agentInstructions: '  ' });
      await setReviews({ autoFix: false, ciResults: false });
      const session = await client.request('sessions.create', { cwd: repo, agent: 'claude' });
      await argsOf(session.id);
      expect(instructionsOf(session.id)).toBe('');
    });

    it('adds nothing for an agent that takes no instructions', async () => {
      const session = await client.request('sessions.create', { cwd: repo, agent: 'fake' });
      expect(await argsOf(session.id)).toEqual([]);
      expect(existsSync(instructionsFile(session.id))).toBe(false);
    });

    it('ends the instructions of a project session with the project rule, and only there', async () => {
      const { id: projectId } = await client.request('projects.create', { name: 'Export' });
      const inProject = await client.request('sessions.create', {
        cwd: repo,
        agent: 'claude',
        projectId,
      });
      const outside = await client.request('sessions.create', { cwd: repo, agent: 'claude' });
      await argsOf(inProject.id);
      await argsOf(outside.id);
      const text = readFileSync(instructionsFile(inProject.id), 'utf8');
      expect(text).toContain('Report to the hub.\n\n');
      expect(text.endsWith(`\n\n${PROJECT_LAUNCH_RULE}\n`)).toBe(true);
      expect(PROJECT_LAUNCH_RULE.endsWith(PROJECT_RULE)).toBe(true);
      expect(readFileSync(instructionsFile(outside.id), 'utf8')).not.toContain(PROJECT_RULE);
    });

    it('gives a project session the project rule when its other instructions are empty', async () => {
      await setConfig({ agentInstructions: '  ' });
      await setReviews({ autoFix: false, ciResults: false });
      const { id: projectId } = await client.request('projects.create', { name: 'Export' });
      const session = await client.request('sessions.create', {
        cwd: repo,
        agent: 'claude',
        projectId,
      });
      await argsOf(session.id);
      expect(instructionsOf(session.id)).toBe(PROJECT_LAUNCH_RULE);
    });

    it('deletes the file when the session is archived', async () => {
      const session = await client.request('sessions.create', { cwd: repo, agent: 'claude' });
      await argsOf(session.id);
      expect(existsSync(instructionsFile(session.id))).toBe(true);
      await client.request('sessions.archive', {
        sessionId: session.id,
        running: 'archive',
      });
      expect(existsSync(instructionsFile(session.id))).toBe(false);
    });
  });

  it('puts the prompt after the arguments of the agent prompt template', async () => {
    await setConfig({
      agents: {
        fake: { command: fakeAgentCommand, resume: null, prompt: '-- {prompt}' },
      },
    });
    const session = await client.request('sessions.create', { cwd: repo, prompt: '--version' });
    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    await waitForAgentArgs(() => daemon.host.buffer(terminal!.id));
    expect(daemon.host.buffer(terminal!.id)).toContain(
      `args: ${JSON.stringify(['--', '--version'])}`,
    );
    // A parser such as commander runs a subcommand that comes after `--`.
    await expect(
      client.request('sessions.create', { cwd: repo, prompt: 'logout' }),
    ).rejects.toMatchObject({ code: 'invalid' });
  });

  it('refuses an option as the prompt when `--` is not right before it in the template', async () => {
    for (const prompt of ['-- --model x {prompt}', '{prompt} --', '-- "x" {prompt}']) {
      await setConfig({ agents: { fake: { command: 'agent', resume: null, prompt } } });
      await expect(
        client.request('sessions.create', { cwd: repo, prompt: '--version' }),
      ).rejects.toMatchObject({ code: 'invalid' });
    }
    await setConfig({
      agents: { fake: { command: 'agent', resume: null, prompt: "-- '{prompt}'" } },
    });
    await expect(
      client.request('sessions.create', { cwd: repo, prompt: '--version' }),
    ).resolves.toHaveProperty('id');
  });

  it('resumes a session whose spooled end is older than the start', async () => {
    const { session } = await startSession();
    // The daemon that stopped killed the agent, so its end does not count.
    await restartDaemon(() =>
      writeFileSync(
        paths.spool,
        JSON.stringify(hookEvent('SessionEnd', {}, { sessionEnv: session.id })) + '\n',
      ),
    );
    await waitFor(() => !daemon.sessions.get(session.id).needsReopen);
    expect(daemon.sessions.get(session.id).state).not.toBe('ended');
  });

  it('ends a session whose spooled end is newer than the start', async () => {
    await restartDaemon(() => {}, { spoolDrainMs: 100 });
    const { session } = await startSession();
    writeFileSync(
      paths.spool,
      JSON.stringify(hookEvent('SessionEnd', {}, { sessionEnv: session.id })) + '\n',
    );
    await waitFor(() => daemon.sessions.get(session.id).state === 'ended');
  });

  it('reads the spool while it runs', async () => {
    await restartDaemon(() => {}, { spoolDrainMs: 100 });
    writeFileSync(
      paths.spool,
      JSON.stringify(hookEvent('SessionStart', { session_id: 'abc', cwd: repo })) + '\n',
    );
    await waitFor(() => daemon.store.listSessions().length === 1);
  });

  it('handles a hook event with an id once, and refuses one of another form', async () => {
    const event = hookEvent(
      'UserPromptSubmit',
      { session_id: 'abc', cwd: repo, prompt: 'Fix it' },
      { id: 'event-1' },
    );
    await client.request('hooks.event', event);
    await client.request('hooks.event', event);
    const [session] = daemon.store.listSessions();
    expect(
      daemon.store.activityOf([session!.id]).filter((entry) => entry.text === 'Fix it'),
    ).toHaveLength(1);
    await expect(
      client.request('hooks.event', { ...event, id: 'event-2', ancestors: ['1'] } as never),
    ).rejects.toMatchObject({ code: 'invalid' });
  });

  it('answers invalid, not internal, to a request without params', async () => {
    await expect(client.request('sessions.rename', null as never)).rejects.toMatchObject({
      code: 'invalid',
    });
  });

  it.skipIf(windowsLacks('file modes'))(
    'keeps its state folder private, also when they existed with wider permissions',
    async () => {
      await restartDaemon(() => chmodSync(paths.stateDir, 0o755));
      expect(statSync(paths.stateDir).mode & 0o777).toBe(0o700);
    },
  );

  it('closes the connection of a client that does not read its terminal output', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    const slow = await connectRaw(paths);
    slow.pause();
    const closed = new Promise((resolve) => slow.once('close', resolve));
    slow.write(
      JSON.stringify({ id: 1, method: 'terminals.attach', params: { terminalId: terminal!.id } }) +
        '\n',
    );
    await waitFor(() => slow.readableLength > 0);
    const chunk = 'x'.repeat(1024 * 1024);
    for (let i = 0; i < 64; i++) daemon.host.emit('data', terminal!.id, chunk, i * chunk.length, 1);
    slow.resume();
    slow.on('data', () => {});
    await closed;
    expect(await client.request('hello', { client: 'test' })).toMatchObject({ pid: process.pid });
  });

  it.skipIf(windowsLacks('socket files'))(
    'starts over a socket file that a crashed daemon left behind',
    async () => {
      await restartDaemon(() => writeFileSync(paths.socket, ''));
      expect(await client.request('hello', { client: 'test' })).toMatchObject({ pid: process.pid });
    },
  );

  it('stops when a client asks it to, and leaves the process to its owner', async () => {
    await client.request('daemon.stop', {});
    await daemon.stopped;
    await expect(connectToDaemon(paths, 500)).rejects.toThrow();
  });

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

    const prepareTrustWait = async () => {
      const folders: string[] = [];
      await restartDaemon(() => {}, { processFolders: async () => folders });
      await turnOn();
      const caller = await daemon.sessions.create({ cwd: repo, inMainCheckout: true });
      await setConfig({
        agents: {
          fake: { command: fakeAgentCommand, resume: null },
          claude: { command: fakeAgentCommand, resume: null },
        },
      });
      return { folders, caller };
    };

    it.each(['regular', 'sibling'])(
      'stops a %s launch while the trust check waits',
      async (kind) => {
        const { caller } = await prepareTrustWait();
        const writes = vi.spyOn(daemon.host, 'write');
        let stop: Promise<void> | undefined;
        let trusted = false;
        vi.spyOn(claudePreparer, 'trust').mockImplementationOnce(
          async (_main, _cwd, _dir, mayTrust, afterWait) => {
            const session = daemon.store.listSessions().find((s) => s.id !== caller.id)!;
            stop = daemon.sessions.stop(session.id);
            if (await afterWait?.()) trusted = !!mayTrust?.();
          },
        );
        const start = daemon.sessions.create(
          { cwd: repo, agent: 'claude', prompt: 'Check the import.' },
          'agent',
          kind === 'sibling' ? { siblingOf: caller.id } : {},
        );
        if (kind === 'sibling') await expect(start).rejects.toThrow(/cancelled/i);
        else await expect(start).resolves.toMatchObject({ state: 'ended' });
        expect(stop).toBeDefined();
        await stop;
        expect(trusted).toBe(false);
        expect(writes).not.toHaveBeenCalled();
      },
    );

    it.each(['released', 'timed out', 'still free'])(
      'rechecks occupancy for a sibling launch after a trust check waits (%s)',
      async (outcome) => {
        const { folders, caller } = await prepareTrustWait();
        let trusted = false;
        vi.spyOn(claudePreparer, 'trust').mockImplementationOnce(
          async (_main, cwd, _dir, mayTrust, afterWait) => {
            if (outcome !== 'still free') folders.push(cwd);
            if ((await afterWait?.()) && outcome !== 'timed out') trusted = !!mayTrust?.();
          },
        );
        const writes = vi.spyOn(daemon.host, 'write');
        const start = daemon.sessions.create({ cwd: repo, agent: 'claude' }, 'agent', {
          siblingOf: caller.id,
        });
        if (outcome === 'still free') {
          const sibling = await start;
          expect(writes).toHaveBeenCalled();
          expect(trusted).toBe(true);
          expect(sibling.cwd).not.toBe(caller.cwd);
          return;
        }
        await expect(start).rejects.toThrow(/cancelled/i);
        expect(writes).not.toHaveBeenCalled();
        expect(trusted).toBe(false);
        expect(existsSync(join(folders[0]!, 'restore.go'))).toBe(true);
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
          if (stage === 'crash') paths = { ...paths, database };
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
          paths = { ...paths, database };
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
      const bin = join(home, 'slow-git');
      mkdirSync(bin);
      const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
      const ready = join(home, 'adding');
      const cleaning = join(home, 'cleaning');
      const release = join(home, 'release');
      writeProgram(
        bin,
        'git',
        `for arg; do
          case "$arg" in
            add) '${real}' "$@" || exit 1; touch '${slashed(ready)}'; sleep 20; exit 0 ;;
            reflog) touch '${slashed(cleaning)}'
              while [ ! -f '${slashed(release)}' ]; do sleep 0.1; done ;;
          esac
        done
        exec '${real}' "$@"`,
      );
      await withFirstOnPath(bin, async () => {
        let settled = false;
        const start = daemon.sessions.create({ cwd: repo }).catch(() => (settled = true));
        try {
          await waitFor(() => existsSync(ready));
          daemon.sessions.beginStop();
          await waitFor(() => existsSync(cleaning));
          await daemon.sessions.settleStarts(1);
          await daemon.stop();
          await waitFor(() => settled, 2000);
        } finally {
          writeFileSync(release, '');
          await start;
        }
      });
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
