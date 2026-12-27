import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import type { Server, Socket } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolvePaths } from '@sessionhub/protocol/node';
import { listenAsDaemon } from '../../../../test/fake-daemon.ts';
import { DaemonConnection } from './daemon-connection.ts';

/** Time for Node.js to start on a busy machine. */
const SOON = { timeout: 5000 };

let work: string;
let log: string;
let connection: DaemonConnection | null = null;
let server: Server | null = null;
const saved = { ...process.env };

/** A CLI that records each start of the daemon: the CLAUDECODE it sees and its folder. */
function fakeCli() {
  const file = join(work, 'sessionhub.mjs');
  writeFileSync(
    file,
    `import { appendFileSync } from 'node:fs';
    const words = [...process.argv.slice(2), process.env.CLAUDECODE ?? 'unset', process.cwd()];
    appendFileSync(${JSON.stringify(log)}, words.join(' ') + '\\n');`,
  );
  return { command: process.execPath, args: [file] };
}

function starts(): string[] {
  return existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
}

/**
 * A daemon at the socket that answers hello with `version`, and every other request with
 * an empty buffer, or, when `version` is null, accepts and never answers. `methods` collects the methods of the requests.
 * Without `features`, the hello names none, as a daemon from before the features does.
 */
async function fakeDaemon(
  version: string | null,
  sockets: Socket[] = [],
  methods: string[] = [],
  features?: string[],
): Promise<Server> {
  return listenAsDaemon(resolvePaths(), (connection) => {
    sockets.push(connection);
    connection.setEncoding('utf8');
    connection.on('data', (chunk: string) => {
      for (const line of chunk.split('\n').filter(Boolean)) {
        const { id, method } = JSON.parse(line) as { id: number; method: string };
        methods.push(method);
        const result = method === 'hello' ? { version, pid: 1, features } : { buffer: '' };
        if (version) connection.write(JSON.stringify({ id, result }) + '\n');
      }
    });
  });
}

/** Connects to a daemon that gives every request after hello to `stop`. */
async function daemonThatAnswersStop(stop: (socket: Socket, id: number) => void) {
  const methods: string[] = [];
  server = await listenAsDaemon(resolvePaths(), (socket) => {
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      const { id, method } = JSON.parse(chunk) as { id: number; method: string };
      methods.push(method);
      if (method === 'hello')
        socket.write(JSON.stringify({ id, result: { version: '0.1.0', pid: 1 } }) + '\n');
      else stop(socket, id);
    });
  });
  connection = new DaemonConnection({ cli: fakeCli() });
  connection.connect();
  await vi.waitFor(() => expect(connection!.state).toBe('connected'));
  return { methods };
}

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'sessionhub-desktop-'));
  log = join(work, 'starts.log');
  process.env.SESSIONHUB_RUNTIME_DIR = join(work, 'run');
  process.env.SESSIONHUB_STATE_DIR = join(work, 'state');
  process.env.CLAUDECODE = '1';
});

afterEach(() => {
  connection?.close();
  connection = null;
  server?.close();
  server = null;
  process.env = { ...saved };
});

describe('DaemonConnection', () => {
  it('ends a request without an answer after the time that the caller gives', async () => {
    const { methods } = await daemonThatAnswersStop(() => {});
    const request = connection!.request('config.get', {}, 1, { timeoutMs: 50 });
    await expect(request).rejects.toMatchObject({ code: 'timeout' });
    expect(methods).toContain('config.get');
  });

  it('starts the daemon only after beforeStart settles, without the agent variables, in the home folder', async () => {
    let ready = () => {};
    const beforeStart = new Promise<void>((resolve) => (ready = resolve));
    connection = new DaemonConnection({ cli: fakeCli(), beforeStart });
    connection.connect();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(starts()).toEqual([]);

    ready();
    await vi.waitFor(() => expect(starts()).toEqual([`daemon start unset ${homedir()}`]), SOON);
  });

  it('closes a connection whose daemon does not answer hello, and starts the daemon', async () => {
    const sockets: Socket[] = [];
    server = await fakeDaemon(null, sockets);
    connection = new DaemonConnection({ cli: fakeCli(), helloTimeoutMs: 200 });
    connection.connect();

    await vi.waitFor(() => expect(starts()).toHaveLength(1), SOON);
    await vi.waitFor(() => expect(sockets[0]?.closed).toBe(true));
    expect(connection.state).toBe('connecting');
  });

  it('starts the daemon again after the daemon that it started stops', async () => {
    connection = new DaemonConnection({ cli: fakeCli(), restartIntervalMs: 0 });
    connection.connect();
    await vi.waitFor(() => expect(starts()).toHaveLength(1), SOON);

    const sockets: Socket[] = [];
    server = await fakeDaemon('0.1.0', sockets);
    await vi.waitFor(() => expect(connection!.state).toBe('connected'));
    const before = starts().length;

    server.close();
    for (const socket of sockets) socket.destroy();
    await vi.waitFor(() => expect(starts().length).toBeGreaterThan(before), { timeout: 3000 });
  });

  it('reports the version of the daemon that answered', async () => {
    server = await fakeDaemon('0.0.9');
    connection = new DaemonConnection({ cli: fakeCli() });
    expect(connection.daemonInfo.daemon).toBeNull();
    connection.connect();
    await vi.waitFor(() => expect(connection!.state).toBe('connected'));
    expect(connection.daemonInfo).toEqual({
      app: expect.any(String),
      daemon: '0.0.9',
      features: [],
    });
  });

  it('reports the features that the daemon names in its hello', async () => {
    server = await fakeDaemon('0.1.0', [], [], ['archive-keeps-running']);
    connection = new DaemonConnection({ cli: fakeCli() });
    connection.connect();
    await vi.waitFor(() => expect(connection!.state).toBe('connected'));
    expect(connection.daemonInfo.features).toEqual(['archive-keeps-running']);
  });

  it.each([true, false])('says whether an idle daemon restarts (%s)', async (stops) => {
    const daemon = await daemonThatAnswersStop((socket, id) =>
      socket.write(JSON.stringify({ id, result: stops }) + '\n'),
    );
    expect(await connection!.restartIfIdle()).toBe(stops);
    expect(daemon.methods).toEqual(['hello', 'daemon.stopIfIdle']);
  });

  it('takes a daemon that ends before it answers as one that restarts', async () => {
    await daemonThatAnswersStop((socket) => socket.destroy());
    expect(await connection!.restartIfIdle()).toBe(true);
  });

  it('does not stop a daemon that cannot tell whether it is idle', async () => {
    const daemon = await daemonThatAnswersStop((socket, id) =>
      socket.write(
        JSON.stringify({ id, error: { message: 'unknown method', code: 'unknown_method' } }) + '\n',
      ),
    );
    await expect(connection!.restartIfIdle()).rejects.toThrow('unknown method');
    expect(daemon.methods).toEqual(['hello', 'daemon.stopIfIdle']);
  });

  it('does not detach a terminal for a pane whose attach is still on its way', async () => {
    const methods: string[] = [];
    server = await fakeDaemon('0.1.0', [], methods);
    connection = new DaemonConnection({ cli: fakeCli() });
    connection.connect();
    await vi.waitFor(() => expect(connection!.state).toBe('connected'));

    await connection.request('terminals.attach', { terminalId: 't1' }, 1);
    const secondAttach = connection.request('terminals.attach', { terminalId: 't1' }, 2);
    await connection.request('terminals.detach', { terminalId: 't1' }, 1);
    await secondAttach;

    expect(methods.filter((method) => method.startsWith('terminals.'))).toEqual([
      'terminals.attach',
      'terminals.attach',
    ]);
  });

  it('releases pending and late replays when another window still holds the terminal', async () => {
    const calls: unknown[] = [];
    server = await listenAsDaemon(resolvePaths(), (peer) => {
      peer.setEncoding('utf8');
      let attaches = 0;
      peer.on('data', (chunk: string) => {
        for (const line of chunk.split('\n').filter(Boolean)) {
          const { id, method, params } = JSON.parse(line);
          if (method === 'terminals.replay' || method === 'terminals.detach') calls.push(params);
          if (method === 'terminals.replay' && params.replayId === '1') {
            peer.write(
              JSON.stringify({ id, error: { code: 'not_found', message: 'gone' } }) + '\n',
            );
            continue;
          }
          const result =
            method === 'hello'
              ? { version: '0.1.0', pid: 1 }
              : method === 'terminals.attach'
                ? { buffer: 'first', replayId: String(++attaches) }
                : { buffer: '' };
          peer.write(JSON.stringify({ id, result }) + '\n');
        }
      });
    });
    connection = new DaemonConnection({ cli: fakeCli() });
    connection.connect();
    await vi.waitFor(() => expect(connection!.state).toBe('connected'));
    const params = { terminalId: 't1', paged: true };
    await connection.request('terminals.attach', params, 1);
    await connection.request('terminals.attach', params, 2);
    const late = connection.request('terminals.attach', params, 2);
    connection.forgetWindow(2);
    await late;
    await vi.waitFor(() =>
      expect(calls).toEqual([
        { terminalId: 't1', replayId: '2', cancel: true },
        { terminalId: 't1', replayId: '3', cancel: true },
      ]),
    );
    calls.length = 0;
    await connection.request('terminals.detach', { terminalId: 't1' }, 1);
    const cancel = { terminalId: 't1', replayId: '1', cancel: true };
    await expect(connection.request('terminals.replay', cancel, 1)).rejects.toThrow('gone');
    connection.forgetWindow(1);
    await connection.request('terminals.attach', params, 3);
    expect(calls).toEqual([{ terminalId: 't1' }, cancel]);
  });

  it('keeps the count of a reloaded page when an attach of the old page fails late', async () => {
    const methods: string[] = [];
    let failFirstAttach = () => {};
    server = await listenAsDaemon(resolvePaths(), (peer) => {
      peer.setEncoding('utf8');
      let attaches = 0;
      peer.on('data', (chunk: string) => {
        for (const line of chunk.split('\n').filter(Boolean)) {
          const { id, method } = JSON.parse(line) as { id: number; method: string };
          methods.push(method);
          const answer = (frame: object) => peer.write(JSON.stringify({ id, ...frame }) + '\n');
          if (method === 'terminals.attach' && ++attaches === 1)
            failFirstAttach = () => answer({ error: { message: 'gone', code: 'error' } });
          else answer({ result: method === 'hello' ? { version: '0.1.0', pid: 1 } : null });
        }
      });
    });
    connection = new DaemonConnection({ cli: fakeCli() });
    connection.connect();
    await vi.waitFor(() => expect(connection!.state).toBe('connected'));

    const oldAttach = connection.request('terminals.attach', { terminalId: 't1' }, 1);
    await vi.waitFor(() => expect(methods).toContain('terminals.attach'));
    connection.forgetWindow(1);
    await connection.request('terminals.attach', { terminalId: 't1' }, 1);
    await connection.request('terminals.attach', { terminalId: 't1' }, 2);
    failFirstAttach();
    await expect(oldAttach).rejects.toThrow('gone');
    methods.length = 0;

    await connection.request('terminals.detach', { terminalId: 't1' }, 2);
    expect(methods).toEqual([]);
  });
});
