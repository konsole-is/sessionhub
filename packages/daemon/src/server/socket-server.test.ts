import { mkdtempSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FrameDecoder, MAX_REQUEST_LENGTH } from '@sessionhub/protocol';
import { connectToDaemon, resolvePaths } from '@sessionhub/protocol/node';
import { MAX_PENDING_OUTPUT, SocketServer, isSocketAlive, type Handlers } from './socket-server.ts';

let server: SocketServer | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
});

/** The socket path of a new daemon, in the form of this system. */
function newSocket(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sessionhub-socket-'));
  return resolvePaths({ SESSIONHUB_RUNTIME_DIR: dir, SESSIONHUB_STATE_DIR: dir }).socket;
}

describe('SocketServer', () => {
  it('sends no notification to a connection before its first request', async () => {
    server = new SocketServer({ hello: () => ({}) } as unknown as Handlers);
    const path = newSocket();
    await server.listen({ socket: path, socketKey: null });
    const client = connect(path);
    client.setEncoding('utf8');
    const decoder = new FrameDecoder();
    const frames: Array<Record<string, unknown>> = [];
    client.on('data', (chunk: string) =>
      frames.push(...(decoder.push(chunk) as unknown as Array<Record<string, unknown>>)),
    );
    const { connections } = server as unknown as { connections: Set<{ socket: Socket }> };
    await waitUntil(() => connections.size === 1);
    server.broadcast('changed', { topic: 'sessions', sessionId: 'early' });
    client.write(JSON.stringify({ id: 1, method: 'hello', params: {} }) + '\n');
    await waitUntil(() => frames.length === 1);
    server.broadcast('changed', { topic: 'sessions', sessionId: 'late' });
    await waitUntil(() => frames.length === 2);
    client.destroy();
    expect(frames).toEqual([
      { id: 1, result: {} },
      { method: 'changed', params: { topic: 'sessions', sessionId: 'late' } },
    ]);
  });

  it('answers requests only after it proved to the client that it knows the key', async () => {
    server = new SocketServer({ hello: () => ({ pid: 7 }) } as unknown as Handlers);
    const socket = newSocket();
    await server.listen({ socket, socketKey: 'key' });
    const client = await connectToDaemon({ socket, socketKey: 'key' });
    expect(await client.request('hello', { client: 'cli' })).toEqual({ pid: 7 });
    client.close();

    const unproved = connect(socket);
    unproved.setEncoding('utf8');
    let received = '';
    unproved.on('data', (chunk: string) => (received += chunk));
    const closed = new Promise((resolve) => unproved.once('close', resolve));
    unproved.write(JSON.stringify({ id: 1, method: 'hello', params: { client: 'cli' } }) + '\n');
    await closed;
    expect(received).toBe('');
  });

  it('closes a connection that sends no challenge in time, and keeps one that did', async () => {
    server = new SocketServer({ hello: () => ({ pid: 7 }) } as unknown as Handlers, 200);
    const socket = newSocket();
    await server.listen({ socket, socketKey: 'key' });
    const client = await connectToDaemon({ socket, socketKey: 'key' });
    const silent = connect(socket);
    await new Promise((resolve) => silent.once('close', resolve));
    expect(await client.request('hello', { client: 'cli' })).toEqual({ pid: 7 });
    client.close();
  });

  it('refuses a second server on the socket, and listens again after the first one closed', async () => {
    const path = newSocket();
    server = new SocketServer({} as Handlers);
    await server.listen({ socket: path, socketKey: null });
    await expect(
      new SocketServer({} as Handlers).listen({ socket: path, socketKey: null }),
    ).rejects.toThrow(`another daemon already listens on ${path}`);
    await server.close();
    expect(await isSocketAlive(path)).toBe(false);
    server = new SocketServer({} as Handlers);
    await server.listen({ socket: path, socketKey: null });
    expect(await isSocketAlive(path)).toBe(true);
  });

  it('sends a reply larger than the output limit and a notification after it', async () => {
    const content = 'x'.repeat(MAX_PENDING_OUTPUT + 1024 * 1024);
    const handlers = {
      'files.read': () => {
        setImmediate(() => server!.broadcast('changed', { topic: 'sessions', sessionId: null }));
        return { content };
      },
    } as unknown as Handlers;
    server = new SocketServer(handlers);
    const path = newSocket();
    await server.listen({ socket: path, socketKey: null });
    const client = connect(path);
    client.setEncoding('utf8');
    const decoder = new FrameDecoder();
    const frames: Array<Record<string, unknown>> = [];
    const done = new Promise<void>((resolve, reject) => {
      client.on('data', (chunk: string) => {
        frames.push(...(decoder.push(chunk) as unknown as Array<Record<string, unknown>>));
        if (frames.length === 2) resolve();
      });
      client.on('close', () => reject(new Error(`closed after ${frames.length} frames`)));
    });
    client.write(JSON.stringify({ id: 1, method: 'files.read', params: {} }) + '\n');
    await done;
    client.destroy();
    expect(frames.map((frame) => frame.id ?? frame.method)).toEqual([1, 'changed']);
  });

  it('keeps a client that reads a little behind the output for longer than the limit', async () => {
    server = new SocketServer({} as Handlers);
    const path = newSocket();
    await server.listen({ socket: path, socketKey: null });
    const client = connect(path);
    client.pause();
    await new Promise((resolve) => client.once('connect', resolve));
    client.write(JSON.stringify({ id: 1, method: 'none', params: {} }) + '\n');
    const { connections } = server as unknown as { connections: Set<{ socket: Socket }> };
    await waitUntil(() => connections.size === 1);
    const { socket } = [...connections][0]!;
    await waitUntil(() => socket.bytesRead > 0);
    const data = 'x'.repeat(1024);
    const send = (bytes: number) => {
      for (let sent = 0; sent < bytes; sent += data.length)
        server!.broadcast('terminal.data', { terminalId: 't1', data });
    };
    // A queue that never empties: the client reads only what the daemon sent long ago.
    while (socket.writableLength < 512 * 1024) send(64 * 1024);
    let received = 0;
    let closed = false;
    await new Promise<void>((resolve) => {
      client.on('close', () => {
        closed = true;
        resolve();
      });
      client.on('data', (chunk: Buffer) => {
        received += chunk.length;
        if (received > 2 * MAX_PENDING_OUTPUT) return resolve();
        send(chunk.length);
      });
      client.resume();
    });
    expect(closed).toBe(false);
    client.destroy();
  });

  it('closes a connection that sends a request longer than MAX_REQUEST_LENGTH', async () => {
    server = new SocketServer({} as Handlers);
    const path = newSocket();
    await server.listen({ socket: path, socketKey: null });
    const client = connect(path);
    client.on('error', () => {});
    const closed = new Promise<void>((resolve) => client.on('close', () => resolve()));
    client.write('x'.repeat(MAX_REQUEST_LENGTH + 1));
    await closed;
  });
});

async function waitUntil(check: () => boolean): Promise<void> {
  while (!check()) await new Promise((resolve) => setTimeout(resolve, 10));
}
