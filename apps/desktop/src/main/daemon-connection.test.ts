import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolvePaths } from '@sessionhub/protocol/node';
import { DaemonConnection } from './daemon-connection.ts';

let work: string;
let log: string;
let connection: DaemonConnection | null = null;
let server: Server | null = null;
const saved = { ...process.env };

/** A CLI that records each start of the daemon: the CLAUDECODE it sees and its folder. */
function fakeCli() {
  const file = join(work, 'sessionhub');
  writeFileSync(file, `#!/bin/sh\necho "$* \${CLAUDECODE:-unset} $(pwd)" >> ${log}\n`);
  chmodSync(file, 0o755);
  return { command: file, args: [] };
}

function starts(): string[] {
  return existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
}

/** A daemon at the socket that answers hello with `version`, or accepts and never answers. */
async function fakeDaemon(version: string | null, sockets: Socket[] = []): Promise<Server> {
  const socket = resolvePaths().socket;
  mkdirSync(join(socket, '..'), { recursive: true });
  const created = createServer((connection) => {
    sockets.push(connection);
    connection.setEncoding('utf8');
    connection.on('data', (chunk: string) => {
      for (const line of chunk.split('\n').filter(Boolean)) {
        const { id } = JSON.parse(line) as { id: number };
        if (version) connection.write(JSON.stringify({ id, result: { version, pid: 1 } }) + '\n');
      }
    });
  });
  await new Promise<void>((resolve) => created.listen(socket, resolve));
  return created;
}

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'sessionhub-desktop-'));
  log = join(work, 'starts.log');
  process.env.SESSIONHUB_RUNTIME_DIR = join(work, 'run');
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
  it('starts the daemon only after beforeStart settles, without the agent variables, in the home folder', async () => {
    let ready = () => {};
    const beforeStart = new Promise<void>((resolve) => (ready = resolve));
    connection = new DaemonConnection({ cli: fakeCli(), beforeStart });
    connection.connect();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(starts()).toEqual([]);

    ready();
    await vi.waitFor(() => expect(starts()).toEqual([`daemon start unset ${homedir()}`]));
  });

  it('closes a connection whose daemon does not answer hello, and starts the daemon', async () => {
    const sockets: Socket[] = [];
    server = await fakeDaemon(null, sockets);
    connection = new DaemonConnection({ cli: fakeCli(), helloTimeoutMs: 200 });
    connection.connect();

    await vi.waitFor(() => expect(starts()).toHaveLength(1));
    await vi.waitFor(() => expect(sockets[0]?.closed).toBe(true));
    expect(connection.state).toBe('connecting');
  });

  it('starts the daemon again after a daemon that answered stops', async () => {
    const sockets: Socket[] = [];
    server = await fakeDaemon('0.1.0', sockets);
    connection = new DaemonConnection({ cli: fakeCli(), restartIntervalMs: 0 });
    connection.connect();
    await vi.waitFor(() => expect(connection!.state).toBe('connected'));
    expect(starts()).toEqual([]);

    server.close();
    for (const socket of sockets) socket.destroy();
    await vi.waitFor(() => expect(starts().length).toBeGreaterThan(0), { timeout: 3000 });
  });

  it('reports the version of the daemon that answered', async () => {
    server = await fakeDaemon('0.0.9');
    connection = new DaemonConnection({ cli: fakeCli() });
    expect(connection.daemonInfo.daemon).toBeNull();
    connection.connect();
    await vi.waitFor(() => expect(connection!.state).toBe('connected'));
    expect(connection.daemonInfo).toEqual({ app: expect.any(String), daemon: '0.0.9' });
  });
});
