import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { appendFileSync, globSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { shellQuote } from '@sessionhub/protocol/node';
import { stringify } from 'smol-toml';
import { expect, it, onTestFinished, vi } from 'vitest';
import { WebSocketServer, type VerifyClientCallbackSync, type WebSocket } from 'ws';
import { slashed } from '../../../test/platform.ts';
import { manyGitCommands, waitTimeout } from '../../../test/timeouts.ts';
import {
  client,
  daemon,
  daemonEnv,
  home,
  hookEvent,
  repo,
  restartDaemon,
  setConfig,
  useDaemon,
} from './daemon-suite.ts';

const bin = process.env.SESSIONHUB_MCP_CLIENTS;
const approvalId = 69201;
const skipHint = /(?:\^|ctrl\+|⌃)\] skip/;
const wait = (check: () => void) => vi.waitFor(check, { timeout: waitTimeout, interval: 25 });

async function startCodex(bin: string) {
  const vendor = join(
    bin,
    '..',
    '@openai',
    'codex-' + process.platform + '-' + process.arch,
    'vendor',
  );
  const [binary] = globSync('*/bin/codex{,.exe}', { cwd: vendor });
  if (!binary) throw new Error('Missing Codex executable in ' + vendor);
  const cli = join(vendor, binary);
  const config = join(home, '.codex');
  const token = randomUUID();
  const verifyClient: VerifyClientCallbackSync = ({ req }) =>
    req.headers.authorization === 'Bearer ' + token;
  await restartDaemon(undefined, {
    env: { ...daemonEnv(), CODEX_HOME: config, CODEX_TEST_TOKEN: token },
  });
  mkdirSync(config, { recursive: true });
  writeFileSync(
    join(config, 'config.toml'),
    stringify({
      check_for_update_on_startup: false,
      model: 'gpt-5.4',
      model_provider: 'local_test',
      model_providers: {
        local_test: { name: 'Test', base_url: 'http://127.0.0.1:1/v1', wire_api: 'responses' },
      },
      projects: { [repo]: { trust_level: 'trusted' } },
    }),
  );
  const server = new WebSocketServer({
    host: '127.0.0.1',
    port: 0,
    verifyClient,
  });
  const app = spawn(cli, ['app-server', '--listen', 'stdio://'], {
    cwd: repo,
    env: {
      PATH: process.env.PATH,
      HOME: home,
      USERPROFILE: home,
      CODEX_HOME: config,
      TMPDIR: home,
      SystemRoot: process.env.SystemRoot,
      TEMP: home,
      TMP: home,
    },
  });
  onTestFinished(() => {
    for (const socket of server.clients) socket.terminate();
    server.close();
    app.kill();
  });
  app.stderr.resume();
  await Promise.all([once(server, 'listening'), once(app, 'spawn')]);
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Missing local port');
  const url = 'ws://127.0.0.1:' + address.port;
  const turnId = randomUUID();
  let socket: WebSocket;
  let threadId: string;
  let approval: string | undefined;
  const replies: { expectedTurnId: string; input: { text: string }[] }[] = [];
  const emit = (message: unknown) => socket.send(JSON.stringify(message));
  // The client uses its own app server for startup. No turn or approval goes to a model.
  server.on('connection', (ws) => {
    socket = ws;
    ws.on('message', (data) => {
      const { id, method, params, result } = JSON.parse(String(data));
      if (id === approvalId) approval = result.decision;
      else if (method === 'turn/steer' || method === 'turn/start') {
        replies.push(params);
        emit({ id, result: { turnId } });
      } else if (method === 'account/read')
        emit({ id, result: { account: null, requiresOpenaiAuth: false } });
      else app.stdin.write(String(data) + '\n');
    });
  });
  createInterface({ input: app.stdout }).on('line', (line) => {
    const { result } = JSON.parse(line);
    if (result?.thread?.id) threadId = result.thread.id;
    socket?.send(line);
  });
  daemon.host.on('data', (terminal: string, data: string) => {
    if (data.includes('\x1b[6n')) daemon.host.write(terminal, '\x1b[1;1R');
    if (data.includes('\x1b[c')) daemon.host.write(terminal, '\x1b[?1;2c');
    if (data.includes('\x1b[?u')) daemon.host.write(terminal, '\x1b[?0u');
  });
  const command =
    shellQuote(slashed(cli)) + ' --remote ' + url + ' --remote-auth-token-env CODEX_TEST_TOKEN';
  await setConfig({ agents: { codex: { command, resume: null } }, defaultAgent: 'codex' });
  const { id: sessionId } = await client.request('sessions.create', { agent: 'codex', cwd: repo });
  const terminal = daemon.sessions.agentTerminal(sessionId)!.id;
  const text = () => {
    const screen = daemon.host.liveScreen(terminal);
    return screen && screen !== 'redrawing' ? screen.lines.join('\n') : '';
  };
  const visible = (label: string) => wait(() => expect(text()).toContain(label));
  await visible('› ');
  await wait(() => expect(threadId).toBeDefined());
  await daemon.sessions.refreshAgents();
  return {
    sessionId,
    terminal,
    threadId: threadId!,
    turnId,
    visible,
    text,
    emit,
    replies,
    approval: () => approval,
  };
}

useDaemon();

async function startTurn(bin: string) {
  const { sessionId, terminal, threadId, turnId, visible, text, emit, replies, approval } =
    await startCodex(bin);
  const file = join(home, 'questions.jsonl');
  writeFileSync(file, '');
  const hook = (event: string) =>
    client.request(
      'hooks.event',
      hookEvent(
        event,
        { session_id: threadId, turn_id: turnId, transcript_path: file },
        { agent: 'codex', sessionEnv: sessionId },
      ),
    );
  const notify = (method: string, params: object) =>
    emit({ method, params: { threadId, ...params } });
  const questions = [{ title: 'Which site?', options: ['Alpine', 'Baltic'] }];
  const record = (id: string) =>
    appendFileSync(
      file,
      JSON.stringify({
        type: 'event_msg',
        timestamp: new Date().toISOString(),
        payload: {
          type: 'item_completed',
          thread_id: threadId,
          turn_id: turnId,
          item: { type: 'AgentMessage', id, delivery: 'async', questions },
        },
      }) + '\n',
    );
  const owner = (keys: string) => daemon.sessions.ownerTypes(terminal, keys);
  const showQuestion = (id: string) => {
    notify('item/completed', {
      turnId,
      item: {
        type: 'agentMessage',
        id,
        delivery: 'async',
        questions,
        text: '',
      },
      completedAtMs: Date.now(),
    });
  };
  const openQuestion = async (id: string) => {
    showQuestion(id);
    await visible('1 question');
    owner('\x1b[1;2D');
    await wait(() => expect(text()).toMatch(skipHint));
    await wait(() => expect(question()?.status, text()).toBe('ready'));
  };
  const question = () => {
    daemon.sessions.codexPrompts.poll();
    return daemon.overview(sessionId).session.pendingQuestions?.[0];
  };
  const choose = (questionId: string) =>
    client.request('sessions.choose', { sessionId, questionId, option: 1 });
  await hook('SessionStart');
  await hook('UserPromptSubmit');
  expect(daemon.overview(sessionId).session).toMatchObject({
    state: 'working',
    agentSessionId: threadId,
    transcriptPath: file,
  });
  notify('turn/started', {
    turn: {
      id: turnId,
      items: [],
      itemsView: 'full',
      status: 'inProgress',
      startedAt: Math.floor(Date.now() / 1000),
    },
  });

  const requestApproval = async () => {
    emit({
      id: approvalId,
      method: 'item/commandExecution/requestApproval',
      params: {
        threadId,
        turnId,
        itemId: 'approval-check',
        kind: 'command',
        environmentId: null,
        startedAtMs: Date.now(),
        command: 'echo harmless',
        commandActions: [{ type: 'unknown', command: 'echo harmless' }],
        cwd: repo,
        reason: 'Local approval',
      },
    });
    await visible('Local approval');
  };
  return {
    sessionId,
    terminal,
    turnId,
    visible,
    text,
    replies,
    approval,
    owner,
    hook,
    record,
    showQuestion,
    openQuestion,
    question,
    choose,
    requestApproval,
  };
}

it.runIf(bin).each(['hook', 'dialog'])(
  'keeps stale choices out of approvals and later questions when the Codex %s arrives first',
  manyGitCommands,
  async (order) => {
    const {
      turnId,
      text,
      replies,
      approval,
      owner,
      hook,
      record,
      openQuestion,
      question,
      choose,
      requestApproval,
    } = await startTurn(bin!);
    record('first');
    await openQuestion('first');
    const first = question()!.id;
    if (order === 'hook') {
      await hook('PermissionRequest');
      expect(await choose(first)).toBe(false);
    }
    await requestApproval();
    expect(await choose(first)).toBe(false);
    expect(approval()).toBeUndefined();
    if (order === 'dialog') await hook('PermissionRequest');
    owner('1');
    await wait(() => expect(approval()).toBe('accept'));
    await wait(() => expect(text()).toMatch(skipHint));
    await hook('PostToolUse');
    await wait(() => expect(question()?.status).toBe('ready'));
    expect(replies).toEqual([]);

    record('second');
    owner('\x1d');
    const second = question()!;
    expect(second.id).not.toBe(first);
    expect(second.status).toBe('terminal');
    expect(await choose(second.id)).toBe(false);
    await wait(() => {
      expect(text()).toContain('› ');
      expect(text()).not.toMatch(skipHint);
    });
    await openQuestion('second');
    expect(await choose(second.id)).toBe(true);
    await wait(() => expect(replies).toHaveLength(1));
    expect(replies[0]!.expectedTurnId).toBe(turnId);
    expect(JSON.parse(replies[0]!.input[0]!.text.split('\n')[1]!)).toMatchObject([
      {
        questionItemId: JSON.stringify(['request_user_input_async', 'second', 0]),
        answer: 'Baltic',
      },
    ]);
  },
);

it.runIf(bin).each(['approve', 'cancel'])(
  'keeps a private draft and a card click separate from a queued message during Codex approval (%s)',
  manyGitCommands,
  async (action) => {
    const {
      sessionId,
      terminal,
      text,
      visible,
      replies,
      approval,
      hook,
      record,
      showQuestion,
      question,
      choose,
      requestApproval,
      owner,
    } = await startTurn(bin!);
    daemon.sessions.setInbox(sessionId, null);
    const write = vi.spyOn(daemon.host, 'write');
    const sent = daemon.sessions.deliverToAgent(sessionId, 'queued comment', {
      label: { from: 'sessionhub', purpose: 'test' },
    });
    await wait(() => expect(write).toHaveBeenCalledWith(terminal, 'queued comment'));
    owner(action === 'cancel' ? 'private draft' : '\x1b[200~private');
    await hook('PermissionRequest');
    await requestApproval();
    record('queued');
    showQuestion('queued');
    const id = question()!.id;
    expect(await choose(id)).toBe(false);
    expect(approval()).toBeUndefined();
    expect(replies).toEqual([]);

    if (action === 'cancel') {
      owner('\x03');
      await wait(() => {
        expect(text()).toContain('› ');
        expect(text()).not.toContain('Local approval');
      });
      await hook('Interrupt');
      expect(await sent).toBe(false);
      await visible('private draft');
      expect(text()).not.toContain('queued comment');
      expect(replies).toEqual([]);
      return;
    }

    owner(' draft\x1b[201~1');
    await wait(() => expect(approval()).toBe('accept'));
    await hook('PostToolUse');
    await visible('1 question');
    expect(await choose(id)).toBe(false);
    owner('\x1b[1;2D');
    await wait(() => expect(text()).toMatch(skipHint));
    expect(replies).toEqual([]);
    owner('\x1d');
    await wait(() => expect(question()).toBeUndefined());
    expect(await sent).toBe(true);
    await wait(() => expect(replies).toHaveLength(1));
    expect(replies[0]!.input[0]!.text).toBe('queued comment');
    await visible('private draft');
  },
);
