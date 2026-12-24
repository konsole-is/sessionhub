import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClaudeInbox, deliversIn } from './claude-inbox.ts';

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

/** A message socket that keeps what it reads, with the folder of its settings. */
async function inbox(settings?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'inbox-'));
  if (settings !== undefined) writeFileSync(join(dir, 'settings.json'), settings);
  const address =
    process.platform === 'win32'
      ? `\\\\.\\pipe\\${dir.replaceAll(/[^\w-]/g, '-')}`
      : join(dir, 'a.sock');
  const received: string[] = [];
  const server = createServer((socket) => {
    socket.on('error', () => {});
    socket.on('data', (data) => received.push(data.toString('utf8')));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(address, resolve));
  const lines = () =>
    received
      .join('')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as unknown);
  return { dir, address, lines };
}

describe('ClaudeInbox', () => {
  it('sends the token and then the message, each on a line of its own', async () => {
    const { dir, address, lines } = await inbox();
    const open = await new ClaudeInbox({ address, token: 'secret' }, dir).open();
    expect(await open!.send('one\ntwo')).toBe(true);
    expect(lines()).toEqual([
      { type: 'auth', token: 'secret' },
      { type: 'user', message: { role: 'user', content: 'one\ntwo' } },
    ]);
  });

  it('sends only the message when the session has no token', async () => {
    const { dir, address, lines } = await inbox();
    const open = await new ClaudeInbox({ address, token: null }, dir).open();
    expect(await open!.send('hello')).toBe(true);
    expect(lines()).toEqual([{ type: 'user', message: { role: 'user', content: 'hello' } }]);
  });

  it('reports uncertain delivery if the socket times out before the write finishes', async () => {
    const { dir, address } = await inbox();
    const open = await new ClaudeInbox({ address, token: null }, dir).open();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const delivery = open!.send('hello');
      vi.runOnlyPendingTimers();
      await expect(delivery).rejects.toThrow('Claude inbox delivery is uncertain');
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not open when no session listens on the socket', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'inbox-'));
    const address = { address: join(dir, 'gone.sock'), token: null };
    expect(await new ClaudeInbox(address, dir).open()).toBeNull();
  });

  it.each(['hold', 'refuse'])(
    'does not open when the user settings %s messages from other sessions',
    async (crossSessionInbound) => {
      const { dir, address } = await inbox(JSON.stringify({ crossSessionInbound }));
      expect(await new ClaudeInbox({ address, token: null }, dir).open()).toBeNull();
    },
  );

  it.each(['{"crossSessionInbound":"accept"}', '{}', '{ not json'])(
    'opens with the user settings %s',
    async (settings) => {
      const { dir, address } = await inbox(settings);
      const open = await new ClaudeInbox({ address, token: null }, dir).open();
      expect(open).not.toBeNull();
      open!.close();
    },
  );
});

describe('deliversIn', () => {
  it('is false only for the modes in which Claude Code can hold a message for approval', () => {
    expect(['default', 'acceptEdits', 'auto', 'dontAsk'].map(deliversIn)).toEqual(
      Array(4).fill(true),
    );
    expect(['bypassPermissions', 'plan'].map(deliversIn)).toEqual([false, false]);
  });
});
