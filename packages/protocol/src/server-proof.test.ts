import { mkdtempSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { answerChallenge, connectToDaemon } from './node.ts';

let server: Server | undefined;

afterEach(() => {
  server?.close();
  server = undefined;
});

/** A server that gives each connection to `serve`, and all that the clients sent to it. */
async function listen(serve: (connection: Socket) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'sessionhub-proof-'));
  const socket =
    process.platform === 'win32' ? `\\\\.\\pipe\\${dir.replaceAll('\\', '-')}` : join(dir, 's');
  let received = '';
  server = createServer((connection) => {
    connection.on('data', (chunk) => (received += chunk.toString()));
    connection.on('error', () => {});
    serve(connection);
  });
  await new Promise<void>((resolve) => server!.listen(socket, resolve));
  return { socket, received: () => received };
}

describe('connectToDaemon with a key', () => {
  it('connects to a server that knows the key', async () => {
    const { socket } = await listen((connection) => {
      void answerChallenge(connection, 'key').then(() =>
        connection.on('data', (chunk) => {
          const { id } = JSON.parse(chunk.toString()) as { id: number };
          connection.write(JSON.stringify({ id, result: { version: '1', pid: 2 } }) + '\n');
        }),
      );
    });
    const client = await connectToDaemon({ socket, socketKey: 'key' });
    expect(await client.request('hello', { client: 'cli' })).toEqual({ version: '1', pid: 2 });
    client.close();
  });

  it.each<[string, (connection: Socket) => void]>([
    ['proves another key', (connection) => void answerChallenge(connection, 'other')],
    ['sends the challenge back', (connection) => void connection.pipe(connection)],
    ['sends more than one line', (connection) => void connection.write('a\nb\n')],
    ['sends a line without an end', (connection) => void connection.write('a'.repeat(1000))],
    ['closes the connection', (connection) => void connection.once('data', () => connection.end())],
    ['says nothing', () => {}],
  ])('rejects a server that %s, and sends it only the challenge', async (_case, serve) => {
    const { socket, received } = await listen(serve);
    await expect(connectToDaemon({ socket, socketKey: 'key' }, 300)).rejects.toThrow();
    expect(received()).toMatch(/^([0-9a-f]{32}\n)?$/);
  });

  it('gives each connection a new challenge', async () => {
    const { socket, received } = await listen((connection) => connection.write('no\n'));
    for (let count = 0; count < 2; count++)
      await connectToDaemon({ socket, socketKey: 'key' }).catch(() => {});
    const challenges = received().trim().split('\n');
    expect(new Set(challenges).size).toBe(challenges.length);
  });
});
