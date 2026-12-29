import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach } from 'vitest';
import type { Config, RpcClient } from '@sessionhub/protocol';
import { connectToDaemon, resolvePaths, type Paths } from '@sessionhub/protocol/node';
import { TurnReports } from '../src/agents/turn-reports.ts';
import { Daemon, type DaemonOptions } from '../src/daemon.ts';
import { windowsProcesses } from '@sessionhub/protocol/windows';
import { gitTestEnv } from '../src/worktrees/test-repo.ts';
import { fakeAgentCommand } from './helpers.ts';
import { waitFor, waitForAgentOutput } from './review-daemon.ts';

let snapshot = Promise.resolve();
const startTurn = TurnReports.prototype.start;
TurnReports.prototype.start = function (...args) {
  return (snapshot = startTurn.apply(this, args));
};

/** Waits while the daemon reads the files of the session at the start of a turn. */
export const snapshotTime = async () => {
  await new Promise((done) => setTimeout(done, process.platform === 'win32' ? 1500 : 300));
  // A slow machine needs longer than that.
  await snapshot;
};

export function gitRepo(dir: string): void {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  writeFileSync(join(dir, 'restore.go'), 'package app\n\nfunc restore() {\n\treturn\n}\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
}

export let home: string;
export let repo: string;
export let paths: Paths;
export let daemon: Daemon;
export let client: RpcClient;

// The variables that a Claude Code session and Electron leave behind when the
// daemon starts from inside them.
export const daemonEnv = () => ({
  PATH: process.env.PATH,
  HOME: home,
  TMPDIR: process.env.TMPDIR,
  SHELL: '/bin/sh',
  CLAUDECODE: '1',
  CLAUDE_CODE_ENTRYPOINT: 'cli',
  CLAUDE_CODE_SSE_PORT: '4000',
  ELECTRON_RUN_AS_NODE: '1',
  // An owner setting that Claude Code reads, not one that it sets.
  CLAUDE_CODE_USE_BEDROCK: '1',
});

export const startDaemon = async (options: Partial<DaemonOptions> = {}) => {
  daemon = new Daemon({ paths, env: daemonEnv(), pollHosts: false, ...options });
  await daemon.start();
  client = await connectToDaemon(paths, 2000);
};

export const restartDaemon = async (
  beforeStart: () => void = () => {},
  options: Partial<DaemonOptions> = {},
) => {
  client.close();
  await daemon.stop();
  beforeStart();
  await startDaemon(options);
};

export const hookEvent = (event: string, payload: Record<string, unknown>, patch = {}) => ({
  agent: 'claude',
  event,
  payload,
  sessionEnv: null,
  configDir: null,
  ancestors: [],
  at: Date.now(),
  ...patch,
});

/**
 * The ancestors of a hook that the agent of the session ran through `sh`. The agent is the
 * child of the shell of the agent terminal, on Windows below more than one `bash`.
 */
export const agentChain = (sessionId: string) => {
  const processes =
    process.platform === 'win32'
      ? windowsProcesses()
      : execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' })
          .split('\n')
          .map((line) => line.trim().split(/\s+/).map(Number))
          .map(([pid, ppid]) => ({ pid: pid!, ppid: ppid! }));
  const chain = [daemon.sessions.agentShellPid(sessionId)!];
  for (let child; (child = processes.find(({ ppid }) => ppid === chain[0]));)
    chain.unshift(child.pid);
  const shells = chain.slice(1).map(() => 'bash');
  return { ancestors: [900, ...chain], ancestorNames: ['sh', 'node', ...shells] };
};

/** Starts a session and waits until its agent runs. */
export const startSession = async () => {
  const session = await client.request('sessions.create', { cwd: repo });
  const [terminal] = await client.request('terminals.list', { sessionId: session.id });
  await waitForAgentOutput(() => daemon.host.buffer(terminal!.id), 'fake agent ready');
  // Without this read, macOS answers agentRunning from a timer that ticks once a second.
  await daemon.sessions.refreshAgents();
  await waitFor(() => daemon.sessions.agentRunning(session.id));
  return { session, terminal: terminal! };
};

export const setConfig = async (patch: Partial<Config>) => {
  const config = await client.request('config.get', {});
  await client.request('config.set', { config: { ...config, ...patch } });
};

/** A linked worktree of the repository, not marked as made by a session. Returns its real path. */
export const linkedWorktree = (): string => {
  const worktree = join(home, 'repo-wt');
  execFileSync('git', ['worktree', 'add', '-q', worktree, '-b', 'session/wt'], {
    cwd: repo,
    env: gitTestEnv,
  });
  return realpathSync(worktree);
};

/** Gives the daemon another set of paths, from its next start until the end of the test. */
export function replacePaths(next: Paths): void {
  paths = next;
}

/**
 * Starts a new daemon with the fake agent before each test of the suite, and stops it after the
 * test. The variables and helpers of this module belong to the daemon of the current test.
 */
export function useDaemon(): void {
  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), 'sessionhub-daemon-'));
    // The daemon stores the real path of a session folder, and tmpdir is a symlink
    // on macOS. home keeps its short path, so the socket path stays under the limit.
    mkdirSync(join(home, 'repo'));
    repo = realpathSync(join(home, 'repo'));
    gitRepo(repo);
    paths = resolvePaths({ HOME: home, SESSIONHUB_RUNTIME_DIR: join(home, 'run') });
    mkdirSync(paths.configDir, { recursive: true });
    writeFileSync(
      paths.config,
      JSON.stringify({
        agents: { fake: { command: fakeAgentCommand, resume: null } },
        defaultAgent: 'fake',
        hosts: { github: { enabled: false } },
        // The tests of session worktrees turn it on.
        worktrees: { startSessionsInWorktree: false },
      }),
    );
    await startDaemon();
  });

  afterEach(async () => {
    client.close();
    await daemon.stop();
  });
}
