import { mkdtempSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FrameDecoder, MAX_REQUEST_LENGTH } from '@sessionhub/protocol';
import { MAX_PENDING_OUTPUT, SocketServer, type Handlers } from './socket-server.ts';

let server: SocketServer | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
});

describe('SocketServer', () => {
  it('sends a reply larger than the output limit and a notification after it', async () => {
    const content = 'x'.repeat(MAX_PENDING_OUTPUT + 1024 * 1024);
    const handlers = {
      'files.read': () => {
        setImmediate(() => server!.broadcast('changed', { topic: 'sessions', sessionId: null }));
        return { content };
      },
    } as unknown as Handlers;
    server = new SocketServer(handlers);
    const path = join(mkdtempSync(join(tmpdir(), 'sessionhub-socket-')), 'daemon.sock');
    await server.listen(path);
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
    const path = join(mkdtempSync(join(tmpdir(), 'sessionhub-socket-')), 'daemon.sock');
    await server.listen(path);
    const client = connect(path);
    client.pause();
    await new Promise((resolve) => client.once('connect', resolve));
    const { connections } = server as unknown as { connections: Set<{ socket: Socket }> };
    await waitUntil(() => connections.size === 1);
    const { socket } = [...connections][0]!;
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
    const path = join(mkdtempSync(join(tmpdir(), 'sessionhub-socket-')), 'daemon.sock');
    await server.listen(path);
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
