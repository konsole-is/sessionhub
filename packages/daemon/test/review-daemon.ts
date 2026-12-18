import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { vi } from 'vitest';
import { slashed } from '../../../test/platform.ts';
import type { RpcClient, Session } from '@sessionhub/protocol';
import { connectToDaemon, shellQuote } from '@sessionhub/protocol/node';
import { Daemon } from '../src/daemon.ts';
import { HostRegistry } from '../src/hosts/registry.ts';
import { testRepoWithPullRequest } from '../src/worktrees/test-repo.ts';
import { FakeCodeHost } from './fake-code-host.ts';
import { testDaemonPaths } from './helpers.ts';

const fakeAgent = fileURLToPath(new URL('./fixtures/fake-agent.mjs', import.meta.url));

export function fakeClaude(home: string): string {
  const program = join(home, 'claude');
  writeFileSync(
    program,
    `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(fakeAgent)} "$@"\n`,
    {
      mode: 0o755,
    },
  );
  return program;
}

/**
 * A daemon with the fake agent and a fake GitHub that has the pull request acme/widgets#1 of
 * `testRepoWithPullRequest`, whose clone is on the list of repositories. `start` starts the
 * review session of that pull request, and resolves once its agent runs. Call `close` after
 * each test. It stubs the git
 * configuration in the environment until then.
 */
export async function reviewDaemon() {
  const repo = testRepoWithPullRequest();
  // The origin is on GitHub for the daemon, and git fetches it from the bare repository.
  repo.git(repo.dir, 'remote', 'set-url', 'origin', 'https://github.com/acme/widgets.git');
  const gitConfig = join(repo.home, 'gitconfig');
  writeFileSync(
    gitConfig,
    `[url "${slashed(repo.origin)}"]\n\tinsteadOf = https://github.com/acme/widgets.git\n`,
  );
  vi.stubEnv('GIT_CONFIG_GLOBAL', gitConfig);
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  const home = join(repo.home, 'home');
  mkdirSync(home);
  const paths = testDaemonPaths(home);
  mkdirSync(paths.configDir, { recursive: true });
  writeFileSync(
    paths.config,
    JSON.stringify({
      agents: { fake: { command: fakeClaude(home), resume: null } },
      defaultAgent: 'fake',
      hosts: { github: { enabled: false } },
      roots: [repo.home],
      scanDepth: 1,
    }),
  );
  const host = new FakeCodeHost();
  host.reviewable.set('acme/widgets#1', {
    url: 'https://github.com/acme/widgets/pull/1',
    title: 'Faster export',
    author: 'mona',
    baseRefName: 'main',
    baseRefOid: repo.baseTip,
    headRefName: 'faster-export',
    headRefOid: repo.head,
    state: 'open',
    viewerIsAuthor: false,
    reviewRequested: false,
  });
  const daemon = new Daemon({
    paths,
    env: { PATH: process.env.PATH, HOME: home, SHELL: '/bin/sh' },
    pollHosts: false,
    hosts: new HostRegistry([host]),
  });
  await daemon.start();
  const client: RpcClient = await connectToDaemon(paths, 2000);
  return {
    repo,
    daemon,
    client,
    host,
    start: async (): Promise<Session> => {
      const session = await client.request('reviews.start', { repo: repo.dir, number: 1 });
      // The shell starts the agent a moment after the session exists, and a message such as a
      // review question reaches only an agent that runs.
      await waitFor(() => daemon.sessions.agentRunning(session.id), 10_000);
      return session;
    },
    close: async () => {
      client.close();
      await daemon.stop();
      vi.unstubAllEnvs();
      rmSync(repo.home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      rmSync(paths.runtimeDir, { recursive: true, force: true });
    },
  };
}

/** Resolves once `check` holds, and rejects after `timeoutMs`. */
export function waitFor(check: () => boolean, timeoutMs = 5000): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      if (check()) resolve();
      else if (Date.now() - started > timeoutMs) reject(new Error('timed out'));
      else setTimeout(tick, 20);
    };
    tick();
  });
}
