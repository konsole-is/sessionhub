import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { RpcClient, Session } from '@sessionhub/protocol';
import {
  connectToDaemon,
  isPipe,
  resolvePaths,
  shellQuote,
  type Paths,
} from '@sessionhub/protocol/node';

const root = fileURLToPath(new URL('../..', import.meta.url));
const daemonBin = join(root, 'packages/daemon/bin/sessionhubd.js');
export const cliBin = join(root, 'packages/cli/bin/sessionhub.js');
const fakeAgent = join(root, 'packages/daemon/test/fixtures/fake-agent.mjs');
/** Where a failed flow, or a daemon that did not start, leaves its daemon log for CI to upload. */
export const FAILED_LOGS = join(root, 'test-results', 'e2e');

/** A daemon process that `startTestDaemon` started. */
export interface TestDaemon {
  client: RpcClient;
  stateDir: string;
  /**
   * SESSIONHUB_RUNTIME_DIR, SESSIONHUB_STATE_DIR and SESSIONHUB_CONFIG_DIR of this daemon,
   * all in one temporary folder, with HOME in that folder too. The socket comes from the
   * runtime folder. Every process that the harness starts gets this environment.
   */
  env: Record<string, string>;
  /** The socket of this daemon, below the temporary folder, or on Windows its named pipe. */
  socket: string;
  /** A real path in the temporary folder, for the git repositories of a test. */
  home: string;
  stop(): Promise<void>;
  /** What the daemon wrote to its standard output and error. */
  log(): string;
}

/**
 * The environment of every process of a test daemon. It starts empty, so that no variable of
 * the user's own sessionhub or agents reaches the daemon, its terminals or `sessionhub mcp`.
 */
function isolatedEnv(home: string): Record<string, string> {
  return {
    ...(process.platform === 'win32' ? windowsEnv(home) : {}),
    HOME: home,
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    SHELL: '/bin/sh',
    TMPDIR: home,
    LANG: 'C.UTF-8',
    SESSIONHUB_RUNTIME_DIR: join(home, 'run'),
    SESSIONHUB_STATE_DIR: join(home, 'state'),
    SESSIONHUB_CONFIG_DIR: join(home, 'config'),
    // Hooks and MCP registrations that the daemon writes run this checkout's CLI, not an
    // installed one.
    SESSIONHUB_CLI_COMMAND: JSON.stringify({ command: process.execPath, args: [cliBin] }),
  };
}

/** What programs need on Windows to start and to find Git, with the folders of the user below `home`. */
function windowsEnv(home: string): Record<string, string> {
  const env: Record<string, string> = {
    USERPROFILE: home,
    APPDATA: join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(home, 'AppData', 'Local'),
    TEMP: home,
    TMP: home,
    GIT_CONFIG_NOSYSTEM: '1',
  };
  for (const name of [
    'SystemRoot',
    'windir',
    'SystemDrive',
    'ComSpec',
    'PATHEXT',
    'ProgramFiles',
  ]) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

/** A real daemon process on a temporary state folder, and a client on its socket. */
export async function startTestDaemon(scriptAgent = fakeAgent): Promise<TestDaemon> {
  // Match the daemon's path, including Windows short names and macOS symlinks.
  const folder = mkdtempSync(join(tmpdir(), 'e2e-'));
  const home = process.platform === 'win32' ? realpathSync.native(folder) : realpathSync(folder);
  const env = isolatedEnv(home);
  const paths = resolvePaths(env);
  // The name of a pipe comes from a key in the state folder, where the database is too.
  const socketFile = isPipe(paths.socket) ? [] : [paths.socket];
  for (const path of [...socketFile, paths.database, paths.config])
    if (!path.startsWith(home + sep))
      throw new Error(`the test daemon would use ${path}, outside its folder ${home}`);
  mkdirSync(paths.configDir, { recursive: true });
  mkdirSync(paths.stateDir, { recursive: true });
  writeFileSync(
    paths.config,
    JSON.stringify({
      agents: {
        script: {
          command: [process.execPath, scriptAgent].map(shellQuote).join(' '),
          resume: null,
        },
      },
      defaultAgent: 'script',
      claudeConfigDirs: [],
      hosts: { github: { enabled: false } },
      worktrees: { startSessionsInWorktree: false },
    }),
  );
  const logFile = join(home, 'daemon.log');
  const out = openSync(logFile, 'a');
  const child = spawn(process.execPath, [daemonBin], {
    cwd: home,
    env,
    stdio: ['ignore', out, out],
  });
  closeSync(out);
  // A test worker that dies before stop must not leave its daemon running.
  const killOnExit = () => child.kill('SIGKILL');
  process.once('exit', killOnExit);
  const exited = new Promise<void>((resolve) =>
    child.once('exit', () => {
      process.off('exit', killOnExit);
      resolve();
    }),
  );
  const log = () => {
    try {
      return readFileSync(logFile, 'utf8');
    } catch {
      return '';
    }
  };
  let client: RpcClient;
  try {
    client = await connectWhenUp(paths, child);
  } catch (error) {
    await kill(child, exited);
    const text = log();
    mkdirSync(FAILED_LOGS, { recursive: true });
    writeFileSync(join(FAILED_LOGS, `start-${basename(home)}.log`), text);
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    throw new Error(`${(error as Error).message}\n--- daemon log ---\n${text}`, { cause: error });
  }
  return {
    client,
    stateDir: paths.stateDir,
    env,
    socket: paths.socket,
    home,
    log,
    async stop() {
      // Windows has no signal that lets the daemon close its terminals.
      if (process.platform === 'win32') {
        await client.request('daemon.stop', {}, { timeoutMs: 5000 }).catch(() => {});
        await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5000))]);
      }
      client.close();
      await kill(child, exited);
      // On macOS a process of the stopped daemon can still write into the folder while it goes.
      rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}

async function connectWhenUp(paths: Paths, child: ChildProcess): Promise<RpcClient> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`the test daemon exited with ${child.exitCode}`);
    try {
      return await connectToDaemon(paths, 500);
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

/** Stops the daemon with SIGTERM, and kills it when it does not end in time. */
async function kill(child: ChildProcess, exited: Promise<void>): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
  await exited;
  clearTimeout(timer);
}

/** The agent of one session, as a script: tool calls and hook events, through the real CLI. */
export interface AgentScript {
  /** Calls a sessionhub tool and returns the text of its answer. Fails when the tool fails. */
  call(tool: string, args: unknown): Promise<string>;
  /**
   * Sends both hooks for one tool call through `sessionhub hook` and returns the
   * answer the agent reads after the call.
   */
  toolUsed(tool: string): Promise<string>;
  close(): Promise<void>;
}

/** Calls a tool as the agent of `sessionId` does: through a `sessionhub mcp` process with SESSIONHUB_SESSION set. */
export async function agentScript(
  daemon: TestDaemon,
  sessionId: string,
  server: { command: string; args: string[]; env?: Record<string, string> } = {
    command: process.execPath,
    args: [cliBin, 'mcp'],
  },
): Promise<AgentScript> {
  const env = { ...daemon.env, SESSIONHUB_SESSION: sessionId };
  const transport = new StdioClientTransport({
    command: server.command,
    args: server.args,
    env: { ...env, ...server.env },
    cwd: daemon.home,
    stderr: 'pipe',
  });
  const mcp = new McpClient({ name: 'sessionhub-e2e', version: '0' });
  await mcp.connect(transport);
  let requestId = 0;
  return {
    async call(tool, args) {
      const result = await mcp.callTool({ name: tool, arguments: args as Record<string, unknown> });
      const content = result.content as { type: string; text?: string }[];
      const text = content.map((part) => part.text ?? '').join('');
      if (result.isError) throw new Error(`${tool} failed: ${text}`);
      return text;
    },
    async toolUsed(tool) {
      const terminals = await daemon.client.request('terminals.list', { sessionId });
      const agent = terminals.find((terminal) => terminal.kind === 'agent')!;
      const id = ++requestId;
      const file = join(daemon.stateDir, `hook-${sessionId}-${id}`);
      await daemon.client.request('terminals.write', {
        terminalId: agent.id,
        data: `tool ${id} ${tool}\r`,
      });
      await waitFor(() => existsSync(file), 'the project agent did not return its hook answer');
      return readFileSync(file, 'utf8');
    },
    close: () => mcp.close(),
  };
}

/** A session whose agent command is a script that waits, so that no real agent starts. */
export async function startScriptSession(
  daemon: TestDaemon,
  options: { cwd: string; projectId?: string; title?: string },
): Promise<Session> {
  const session = await daemon.client.request('sessions.create', {
    cwd: options.cwd,
    ...(options.projectId ? { projectId: options.projectId } : {}),
    ...(options.title ? { title: options.title } : {}),
  });
  // Change notes go only to a session whose agent runs, so the script must be up first.
  await waitForScriptAgent(daemon, session.id);
  return session;
}

/**
 * Both modes reject if listing or attaching to the terminal fails. If detach fails,
 * 'wait' rejects and 'diagnose' returns the observed status with the failure.
 */
export async function scriptAgentStatus(
  { client }: TestDaemon,
  sessionId: string,
  mode: 'wait' | 'diagnose',
) {
  const options = mode === 'diagnose' ? { timeoutMs: 1000 } : {};
  const terminals = await client.request('terminals.list', { sessionId }, options);
  const agent = terminals.find((terminal) => terminal.kind === 'agent');
  if (!agent) return 'no terminal';
  if (!agent.alive) return 'terminal exited';
  const terminal = { terminalId: agent.id };
  const screen = await client.request('terminals.attach', terminal, options);
  const status = screen.buffer.includes('fake agent ready')
    ? 'ready'
    : 'terminal open, no ready signal';
  try {
    await client.request('terminals.detach', terminal, options);
  } catch (error) {
    if (mode === 'wait') throw error;
    return `${status} (detach failed)`;
  }
  return status;
}

export async function waitForScriptAgent(daemon: TestDaemon, sessionId: string): Promise<void> {
  await waitFor(
    async () => (await scriptAgentStatus(daemon, sessionId, 'wait')) === 'ready',
    'the script agent did not start',
  );
}

/** A git repository with one commit, in the temporary folder of the daemon. */
export function gitRepo(daemon: TestDaemon, name: string): string {
  const dir = join(daemon.home, name);
  mkdirSync(dir, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: dir, env: daemon.env, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  writeFileSync(join(dir, 'README.md'), `# ${name}\n`);
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  return dir;
}

/** Waits until `check` is true. Fails with `message` after `timeoutMs`. */
export async function waitFor(
  check: () => boolean | Promise<boolean>,
  message: string | (() => Promise<string>),
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline)
      throw new Error(typeof message === 'string' ? message : await message());
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Copies the daemon log to FAILED_LOGS when the test `task` failed. Call it before `stop`. */
export function saveLogOnFailure(
  daemon: TestDaemon | undefined,
  task: { name: string; result?: { state?: string } },
): void {
  if (!daemon || task.result?.state !== 'fail') return;
  mkdirSync(FAILED_LOGS, { recursive: true });
  const name = task.name.replace(/[^\w-]+/g, '-').slice(0, 80);
  writeFileSync(join(FAILED_LOGS, `${name}.log`), daemon.log());
}
