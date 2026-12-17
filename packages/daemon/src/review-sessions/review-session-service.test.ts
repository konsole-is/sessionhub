import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MethodName, ParamsOf, RpcClient } from '@sessionhub/protocol';
import { connectToDaemon, resolvePaths } from '@sessionhub/protocol/node';
import { Daemon } from '../daemon.ts';

describe('reviews requests before the review sessions are built', () => {
  let home: string;
  let daemon: Daemon;
  let client: RpcClient;

  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), 'sessionhub-reviews-'));
    const paths = resolvePaths({ HOME: home, SESSIONHUB_RUNTIME_DIR: join(home, 'run') });
    daemon = new Daemon({ paths, env: { PATH: process.env.PATH, HOME: home }, pollHosts: false });
    await daemon.start();
    client = await connectToDaemon(paths.socket, 2000);
  });

  afterEach(async () => {
    client.close();
    await daemon.stop();
    rmSync(home, { recursive: true, force: true });
  });

  const requests: { [M in MethodName]?: ParamsOf<M> } = {
    'reviews.candidates': {},
    'reviews.start': { repo: '/nowhere', number: 1 },
    'reviews.get': { sessionId: 's' },
    'reviews.readFile': { sessionId: 's', path: 'a.ts', side: 'base' },
    'reviews.addDraft': {
      sessionId: 's',
      path: 'a.ts',
      fromLine: null,
      toLine: 1,
      head: 'c'.repeat(40),
      body: 'b',
      origin: 'you',
    },
    'reviews.updateComment': { sessionId: 's', id: 1, action: 'delete' },
    'reviews.propose': { sessionId: 's' },
    'reviews.submit': { sessionId: 's', event: 'comment', body: '', head: 'c'.repeat(40) },
  };

  for (const [method, params] of Object.entries(requests))
    it(`answers ${method} with the code unavailable`, async () => {
      await expect(client.request(method as MethodName, params as never)).rejects.toMatchObject({
        code: 'unavailable',
      });
    });
});
