import { mkdtempSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FrameDecoder } from '@sessionhub/protocol';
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
});
