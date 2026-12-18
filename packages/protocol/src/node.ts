import { randomBytes } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { RpcClient, type RequestOptions, type Transport } from './rpc.ts';

/** Folders and files of sessionhub, following the XDG base directory rules. */
export interface Paths {
  runtimeDir: string;
  /** The socket file of the daemon, or on Windows its named pipe. */
  socket: string;
  stateDir: string;
  database: string;
  spool: string;
  configDir: string;
  config: string;
  log: string;
  savedCopies: string;
}

/**
 * `SESSIONHUB_RUNTIME_DIR`, `SESSIONHUB_STATE_DIR` and `SESSIONHUB_CONFIG_DIR` name the
 * folders themselves: no `sessionhub` folder is added below them.
 *
 * On Windows, the first read of `socket` makes the file that holds the name of the pipe,
 * and throws when that file cannot be made.
 */
export function resolvePaths(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Paths {
  const windows = platform === 'win32';
  // Git Bash sets HOME for the programs that it starts, also to a network drive, so HOME
  // can differ between a hook and the daemon. USERPROFILE is the same for both.
  const home = (windows ? env.USERPROFILE : undefined) ?? env.HOME ?? homedir();
  const runtimeDir =
    env.SESSIONHUB_RUNTIME_DIR ?? join(env.XDG_RUNTIME_DIR ?? join(home, '.cache'), 'sessionhub');
  const stateDir =
    env.SESSIONHUB_STATE_DIR ??
    join(env.XDG_STATE_HOME ?? join(home, '.local', 'state'), 'sessionhub');
  const configDir =
    env.SESSIONHUB_CONFIG_DIR ?? join(env.XDG_CONFIG_HOME ?? join(home, '.config'), 'sessionhub');
  let pipe: string | undefined;
  return {
    runtimeDir,
    get socket() {
      return windows ? (pipe ??= pipeName(stateDir)) : join(runtimeDir, 'daemon.sock');
    },
    stateDir,
    database: join(stateDir, 'sessionhub.db'),
    spool: join(stateDir, 'spool.jsonl'),
    configDir,
    config: join(configDir, 'config.json'),
    log: join(stateDir, 'daemon.log'),
    savedCopies: join(stateDir, 'saved'),
  };
}

const PIPE_PREFIX = '\\\\.\\pipe\\';

/** Whether a socket path names a Windows named pipe, which has no file, folder or mode. */
export function isPipe(socketPath: string): boolean {
  return socketPath.startsWith(PIPE_PREFIX);
}

/**
 * The named pipe of the daemon that keeps its state in `stateDir`. All users of a computer
 * share the pipe names, so a name that another user can guess lets them listen on it first.
 * The random part of the name is made once, and only the owner can read its file.
 */
function pipeName(stateDir: string): string {
  const file = join(stateDir, 'pipe-id');
  const id = readPipeId(file) ?? makePipeId(file, stateDir);
  return `${PIPE_PREFIX}sessionhub-${id}`;
}

function readPipeId(file: string): string | null {
  try {
    const id = readFileSync(file, 'utf8');
    return /^[0-9a-f]{32}$/.test(id) ? id : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function makePipeId(file: string, stateDir: string): string {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const draft = `${file}.${process.pid}.${randomBytes(4).toString('hex')}`;
  writeFileSync(draft, randomBytes(16).toString('hex'), { mode: 0o600, flag: 'wx' });
  try {
    // The link fails when another process made the file first, and that name then counts.
    linkSync(draft, file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    // A file with other content, such as after a disk error, names no pipe.
    if (readPipeId(file) === null) renameSync(draft, file);
  } finally {
    rmSync(draft, { force: true });
  }
  const id = readPipeId(file);
  if (id === null) throw new Error(`${file} does not hold the name of a pipe`);
  return id;
}

/** A command line that runs the sessionhub CLI, without the CLI's own arguments. */
export interface CliCommand {
  command: string;
  args: string[];
}

/**
 * The CLI command that the CLI handed to the daemon it runs, from `SESSIONHUB_CLI_COMMAND`,
 * or else the launcher in `SESSIONHUB_CLI`. Null when neither is set or valid.
 */
export function cliCommandFromEnv(env: NodeJS.ProcessEnv = process.env): CliCommand | null {
  try {
    const value: unknown = JSON.parse(env.SESSIONHUB_CLI_COMMAND ?? 'null');
    if (isCliCommand(value)) return { command: value.command, args: value.args };
  } catch {
    // Not JSON: fall back to the launcher.
  }
  return env.SESSIONHUB_CLI ? { command: env.SESSIONHUB_CLI, args: [] } : null;
}

function isCliCommand(value: unknown): value is CliCommand {
  const candidate = value as Partial<CliCommand> | null;
  return (
    typeof candidate?.command === 'string' &&
    candidate.command.length > 0 &&
    Array.isArray(candidate.args) &&
    candidate.args.every((arg) => typeof arg === 'string')
  );
}

/**
 * The environment for a daemon that this process starts: a copy of `env` without the
 * variables that tie a process to one agent session or to the launch of the app
 * (inheritedOnly). The daemon outlives
 * the process that starts it, and passes its environment to every terminal.
 * CLAUDE_CONFIG_DIR stays, also when a Claude Code session starts the daemon, as the MCP
 * server and an agent-run install do. The terminals of the daemon run a non-login
 * interactive shell, so a value that the owner sets in the login profile reaches them only
 * from here. A per-folder value comes from the interactive shell, which overrides it.
 */
export function daemonEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const copy = { ...env };
  for (const name of Object.keys(copy)) if (inheritedOnly(name, env)) delete copy[name];
  return copy;
}

/**
 * Variables that the tools which start a source run of the app set for it: pnpm or npm,
 * electron-vite and Electron. They describe that launch, not the owner's environment.
 */
const LAUNCH_VARIABLES = new Set([
  'NODE_ENV_ELECTRON_VITE',
  'ELECTRON_CLI_ARGS',
  'ELECTRON_ENTRY',
  'ELECTRON_EXEC_PATH',
  'ELECTRON_MAJOR_VER',
  'ELECTRON_RENDERER_URL',
  'CHROME_DESKTOP',
  'INIT_CWD',
  'PNPM_PACKAGE_NAME',
  'PNPM_SCRIPT_SRC_DIR',
]);

/**
 * Whether the variable `name` of `env` belongs to the process that holds it and must not
 * reach the daemon or its terminals: a session variable (SESSION_VARIABLES), a variable
 * of the launch of the app, or NODE_ENV when electron-vite set it.
 */
export function inheritedOnly(name: string, env: NodeJS.ProcessEnv): boolean {
  if (SESSION_VARIABLES.includes(name) || LAUNCH_VARIABLES.has(name)) return true;
  if (name.startsWith('npm_')) return true;
  return name === 'NODE_ENV' && env.NODE_ENV_ELECTRON_VITE !== undefined;
}

/**
 * Variables that Claude Code sets for the programs that it starts, that sessionhub sets
 * for one session, and that the desktop app's launcher sets. Claude Code refuses to start
 * under CLAUDECODE, and the session id, socket and token belong to that one session. Owner
 * settings such as CLAUDE_CODE_USE_BEDROCK and CLAUDE_CONFIG_DIR are not in the list.
 */
export const SESSION_VARIABLES: readonly string[] = [
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_SSE_PORT',
  'CLAUDE_CODE_EXECPATH',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_CHILD_NOTES_DIR',
  'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS',
  'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_MESSAGING_TOKEN',
  'CLAUDE_PID',
  'CLAUDE_PROJECT_DIR',
  'SESSIONHUB_SESSION',
  'SESSIONHUB_PROMPT',
  'SESSIONHUB_MODEL',
  'ELECTRON_RUN_AS_NODE',
];

/** Quotes one word for a POSIX shell. A word that the shell would not split or expand stays as it is. */
export function shellQuote(word: string): string {
  if (/^[\w@%+=:,./-]+$/.test(word)) return word;
  return `'${word.replaceAll("'", "'\\''")}'`;
}

export function socketTransport(socket: Socket): Transport {
  socket.setEncoding('utf8');
  // Without a listener, an 'error' event throws out of the event loop. The 'close'
  // event that follows it rejects the pending requests.
  socket.on('error', () => {});
  return {
    write: (data, flushed) => socket.write(data, (error) => error || flushed?.()),
    onData: (listener) => socket.on('data', (chunk: string) => listener(chunk)),
    onClose: (listener) => socket.on('close', listener),
    // A peer that never closes its side, or never reads, must not keep this process
    // alive: the socket is destroyed when its data is sent, or after one second.
    close: () => {
      socket.end(() => socket.destroy());
      setTimeout(() => socket.destroy(), 1000).unref();
    },
    destroy: () => socket.destroy(),
  };
}

/**
 * Connects to the daemon. Rejects when no daemon listens on the socket within `timeoutMs`.
 * `options` sets the default timeout of each request on the connection.
 */
export function connectToDaemon(
  socketPath: string,
  timeoutMs = 2000,
  options: RequestOptions = {},
): Promise<RpcClient> {
  return new Promise((resolve, reject) => {
    const socket = connect(socketPath);
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`no answer from the daemon at ${socketPath}`));
    }, timeoutMs);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(new RpcClient(socketTransport(socket), options));
    });
    socket.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}
