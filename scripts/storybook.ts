// Starts Storybook for the worktree that holds this script, and prints a link to it. When
// Storybook already runs for the worktree, it prints the link of that server and starts no
// second one. Each worktree gets its own free port, so several can run at once.
//
// Usage: node scripts/storybook.ts [--story <id>] [--stop]
//
// --story <id>  prints a link that opens that story, such as settings--general. The id must
//               name a story that Storybook knows.
// --stop        stops the server of the worktree.
//
// The link is on a line of its own that starts with http://127.0.0.1:. The server keeps running after the script ends.
// Its process id and port are in apps/desktop/node_modules/.cache/storybook-server.json and
// its output is in storybook.log next to that file.
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const desktop = join(import.meta.dirname, '..', 'apps', 'desktop');
const cacheDir = join(desktop, 'node_modules', '.cache');
const stateFile = join(cacheDir, 'storybook-server.json');
const logFile = join(cacheDir, 'storybook.log');
const HOST = '127.0.0.1';
const FIRST_PORT = 6006;
const START_TIMEOUT_MS = 180_000;
const STOP_TIMEOUT_MS = 15_000;

interface ServerState {
  pid: number;
  port: number;
}

const { values } = parseArgs({
  options: { story: { type: 'string' }, stop: { type: 'boolean', default: false } },
});

function readState(): ServerState | null {
  try {
    const state = JSON.parse(readFileSync(stateFile, 'utf8')) as Partial<ServerState>;
    return typeof state.pid === 'number' && typeof state.port === 'number'
      ? { pid: state.pid, port: state.port }
      : null;
  } catch {
    return null;
  }
}

/**
 * True when the process runs the Storybook of the state. After a restart of the computer, the
 * id can belong to another program, which the script must never stop.
 */
function isServer({ pid, port }: ServerState): boolean {
  try {
    const command = execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' });
    return command.includes('storybook dev') && command.includes(`--port ${port}`);
  } catch {
    return false;
  }
}

/** True when a Storybook answers on the port. */
async function answers(port: number): Promise<boolean> {
  try {
    const response = await fetch(`http://${HOST}:${port}/index.json`, {
      signal: AbortSignal.timeout(2_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

function portIsFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen({ port }, () => server.close(() => resolve(true)));
  });
}

async function freePort(): Promise<number> {
  for (let port = FIRST_PORT; port < FIRST_PORT + 100; port++) {
    if (await portIsFree(port)) return port;
  }
  throw new Error(`No free port from ${FIRST_PORT} to ${FIRST_PORT + 99}.`);
}

function logTail(): string {
  try {
    return readFileSync(logFile, 'utf8').split('\n').slice(-30).join('\n');
  } catch {
    return '(no output)';
  }
}

/**
 * Stops the whole process group of the server (pnpm, Storybook and Vite), and waits until it
 * ends, so the port is free when this returns.
 */
async function stop(state: ServerState): Promise<void> {
  rmSync(stateFile, { force: true });
  if (!isServer(state)) return;
  try {
    process.kill(-state.pid, 'SIGTERM');
  } catch {
    return;
  }
  const deadline = Date.now() + STOP_TIMEOUT_MS;
  while (isServer(state) || !(await portIsFree(state.port))) {
    if (Date.now() > deadline) {
      throw new Error(
        `Storybook (process ${state.pid}) did not stop within ${STOP_TIMEOUT_MS / 1000} s.`,
      );
    }
    await sleep(200);
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function start(): Promise<ServerState> {
  const port = await freePort();
  mkdirSync(cacheDir, { recursive: true });
  const log = openSync(logFile, 'w');
  const child = spawn(
    'pnpm',
    ['exec', 'storybook', 'dev', '--ci', '--exact-port', '--host', HOST, '--port', String(port)],
    { cwd: desktop, detached: true, stdio: ['ignore', log, log] },
  );
  child.unref();
  if (child.pid === undefined) throw new Error('Storybook did not start.');
  const state = { pid: child.pid, port };
  writeFileSync(stateFile, JSON.stringify(state));
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (!isServer(state)) {
      rmSync(stateFile, { force: true });
      throw new Error(`Storybook stopped while it started. Its output:\n${logTail()}`);
    }
    if (await answers(port)) return state;
    await sleep(500);
  }
  await stop(state);
  throw new Error(
    `Storybook did not answer within ${START_TIMEOUT_MS / 1000} s. Its output:\n${logTail()}`,
  );
}

/** Fails with the ids that start like the given one when Storybook has no such story. */
async function checkStory(port: number, id: string): Promise<void> {
  const response = await fetch(`http://${HOST}:${port}/index.json`);
  const index = (await response.json()) as { entries: Record<string, { type: string }> };
  const stories = Object.keys(index.entries).filter((key) => index.entries[key]!.type === 'story');
  if (stories.includes(id)) return;
  const prefix = id.split('--')[0]!;
  const near = stories.filter((story) => story.startsWith(prefix));
  const list = (near.length > 0 ? near : stories).map((story) => `  ${story}`).join('\n');
  throw new Error(`Storybook has no story ${id}. Its stories:\n${list}`);
}

async function main(): Promise<void> {
  const running = readState();
  const alive = running !== null && isServer(running) && (await answers(running.port));
  if (values.stop) {
    if (running) await stop(running);
    console.log(alive ? `Stopped Storybook on port ${running.port}.` : 'Storybook did not run.');
    return;
  }
  let state: ServerState;
  if (alive) {
    state = running;
    console.log(`Storybook runs for this worktree on port ${state.port}.`);
  } else {
    if (running) await stop(running);
    console.log('Starting Storybook for this worktree.');
    state = await start();
  }
  const base = `http://${HOST}:${state.port}/`;
  if (values.story) {
    await checkStory(state.port, values.story);
    console.log(`${base}?path=/story/${values.story}`);
  } else {
    console.log(base);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
