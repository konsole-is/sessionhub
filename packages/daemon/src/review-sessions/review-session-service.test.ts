import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MethodName, ParamsOf, RpcClient } from '@sessionhub/protocol';
import { connectToDaemon, resolvePaths } from '@sessionhub/protocol/node';
import { FakeCodeHost } from '../../test/fake-code-host.ts';
import { Daemon } from '../daemon.ts';
import { HostRegistry } from '../hosts/registry.ts';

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

describe('reviews.candidates', () => {
  let home: string;
  let daemon: Daemon | null = null;
  let client: RpcClient | null = null;

  async function start(hosts: HostRegistry): Promise<RpcClient> {
    const paths = resolvePaths({ HOME: home, SESSIONHUB_RUNTIME_DIR: join(home, 'run') });
    mkdirSync(paths.configDir, { recursive: true });
    writeFileSync(paths.config, JSON.stringify({ roots: [join(home, 'code')] }));
    daemon = new Daemon({
      paths,
      env: { PATH: process.env.PATH, HOME: home },
      pollHosts: false,
      hosts,
    });
    await daemon.start();
    client = await connectToDaemon(paths.socket, 2000);
    return client;
  }

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'sessionhub-reviews-'));
  });

  afterEach(async () => {
    client?.close();
    await daemon?.stop();
    rmSync(home, { recursive: true, force: true });
  });

  it('lists the pull requests of a clone and the ones that ask the owner for a review', async () => {
    const repo = join(home, 'code', 'widgets');
    mkdirSync(repo, { recursive: true });
    execFileSync('git', ['init', '-q', repo]);
    execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'git@github.com:acme/widgets.git']);
    const row = (slug: string, number: number, reviewRequested: boolean) => ({
      slug,
      number,
      url: `https://github.com/${slug}/pull/${number}`,
      title: 'Export widgets',
      author: 'ada',
      headRefName: 'feat/export',
      baseRefName: 'main',
      draft: false,
      reviewRequested,
    });
    const host = new FakeCodeHost();
    host.open.set('acme/widgets', [row('acme/widgets', 3, false)]);
    host.requested = [row('other/thing', 5, true)];
    const rpc = await start(new HostRegistry([host]));
    const path = realpathSync(repo);
    await expect(rpc.request('reviews.candidates', {})).resolves.toEqual({
      repositories: [{ slug: 'acme/widgets', name: 'widgets', path }],
      pullRequests: [
        { ...row('acme/widgets', 3, false), repoPath: path },
        { ...row('other/thing', 5, true), repoPath: null },
      ],
      error: null,
    });
  });

  it('says so when the daemon cannot reach GitHub', async () => {
    const rpc = await start(new HostRegistry([]));
    await expect(rpc.request('reviews.candidates', {})).resolves.toEqual({
      repositories: [],
      pullRequests: [],
      error: 'sessionhub cannot reach GitHub.',
    });
  });
});
