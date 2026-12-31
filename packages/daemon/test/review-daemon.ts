import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TestRunner, vi } from 'vitest';
import { slashed } from '../../../test/platform.ts';
import { waitTimeout } from '../../../test/timeouts.ts';
import type { RpcClient, Session } from '@sessionhub/protocol';
import { connectToDaemon } from '@sessionhub/protocol/node';
import { Daemon } from '../src/daemon.ts';
import { stripAnsi } from '../src/pty/scrollback.ts';
import { HostRegistry } from '../src/hosts/registry.ts';
import { testRepoWithPullRequest } from '../src/worktrees/test-repo.ts';
import { FakeCodeHost } from './fake-code-host.ts';
import { fakeAgentCommand, oneLine, testDaemonPaths } from './helpers.ts';

export function fakeClaude(home: string): string {
  return fakeProgram(home, 'claude');
}

export function fakeCodexAgent(home: string): string {
  return fakeProgram(home, 'codex');
}

function fakeProgram(home: string, name: string): string {
  const program = join(home, name);
  writeFileSync(program, `#!/bin/sh\nexec ${fakeAgentCommand} "$@"\n`, { mode: 0o755 });
  return slashed(program);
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
      const terminal = daemon.sessions.agentTerminal(session.id)!;
      await waitForAgentOutput(() => daemon.host.buffer(terminal.id), 'fake agent ready');
      await daemon.sessions.refreshAgents();
      await waitFor(() => daemon.sessions.agentRunning(session.id));
      return session;
    },
    close: async () => {
      client.close();
      await daemon.stop();
      vi.unstubAllEnvs();
      rmSync(repo.home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      rmSync(paths.runtimeDir, { recursive: true, force: true });
    },
  };
}

/** Rejects if the check throws or the condition still fails after the time limit. */
export async function waitFor(
  check: () => boolean,
  timeoutMs = waitTimeout,
  describe = () => 'the condition',
): Promise<void> {
  const signal = TestRunner.getCurrentTest()?.context.signal;
  const started = performance.now();
  const waiting = new Error();
  const aborted = () => {
    waiting.message = `Test ended while waiting for ${describe()}`;
    console.error(waiting);
  };
  signal?.addEventListener('abort', aborted);
  try {
    for (;;) {
      signal?.throwIfAborted();
      if (check()) return;
      if (performance.now() - started >= timeoutMs)
        throw new Error(`Timed out after ${timeoutMs} ms waiting for ${describe()}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  } finally {
    signal?.removeEventListener('abort', aborted);
  }
}

/** Matches text across terminal rows and reports the last output on timeout. */
export function waitForAgentOutput(buffer: () => string, text: string, timeoutMs = waitTimeout) {
  let output = '';
  return waitFor(
    () => {
      output = buffer();
      return oneLine(output).includes(text);
    },
    timeoutMs,
    () => `${JSON.stringify(text)}. Last output was ${JSON.stringify(output.slice(-500))}`,
  );
}

/** Waits for the fake agent's latest argument list, even if the terminal splits it across reads or rows. */
export async function waitForAgentArgs(buffer: () => string): Promise<string[]> {
  let args: string[] | undefined;
  await waitFor(() => {
    const lines = stripAnsi(buffer()).split('\n');
    const start = lines.findLastIndex((line) => line.startsWith('args: '));
    if (start < 0) return false;
    let json = '';
    for (const line of lines.slice(start)) {
      json += line.replaceAll('\r', '');
      if (!json.endsWith(']')) continue;
      try {
        args = JSON.parse(json.slice('args: '.length)) as string[];
        return true;
      } catch {
        // A closing bracket can belong to a prompt that the terminal has only partly delivered.
      }
    }
    return false;
  });
  return args!;
}
