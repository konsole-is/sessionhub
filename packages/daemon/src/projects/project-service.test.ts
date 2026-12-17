import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MethodName, ParamsOf, RpcClient } from '@sessionhub/protocol';
import { connectToDaemon, resolvePaths } from '@sessionhub/protocol/node';
import { Daemon } from '../daemon.ts';

describe('projects requests before the projects are built', () => {
  let home: string;
  let daemon: Daemon;
  let client: RpcClient;

  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), 'sessionhub-projects-'));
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
    'projects.list': {},
    'projects.get': { projectId: 'p1' },
    'projects.create': { name: 'Export', fromSessionId: 's1' },
    'projects.changePlan': {
      projectId: 'p1',
      changes: [{ kind: 'add', title: 'Docs', after: null, sessionId: null }],
      reason: 'The docs need a step',
      sessionId: 's1',
    },
    'projects.confirmChange': { changeId: 'c1', reason: 'Fine' },
    'projects.dropChange': { changeId: 'c1' },
    'projects.addSession': { projectId: 'p1', sessionId: 's1' },
    'projects.removeSession': { sessionId: 's1' },
  };

  for (const [method, params] of Object.entries(requests))
    it(`answers ${method} with the code unavailable`, async () => {
      await expect(client.request(method as MethodName, params as never)).rejects.toMatchObject({
        code: 'unavailable',
      });
    });
});
