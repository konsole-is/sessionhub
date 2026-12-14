import { connect, type Socket } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { RpcClient, type RequestOptions, type Transport } from './rpc.ts';

/** Folders and files of sessionhub, following the XDG base directory rules. */
export interface Paths {
  runtimeDir: string;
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
 */
export function resolvePaths(env: NodeJS.ProcessEnv = process.env): Paths {
  const home = env.HOME ?? homedir();
  const runtimeDir =
    env.SESSIONHUB_RUNTIME_DIR ?? join(env.XDG_RUNTIME_DIR ?? join(home, '.cache'), 'sessionhub');
  const stateDir =
    env.SESSIONHUB_STATE_DIR ??
    join(env.XDG_STATE_HOME ?? join(home, '.local', 'state'), 'sessionhub');
  const configDir =
    env.SESSIONHUB_CONFIG_DIR ?? join(env.XDG_CONFIG_HOME ?? join(home, '.config'), 'sessionhub');
  return {
    runtimeDir,
    socket: join(runtimeDir, 'daemon.sock'),
    stateDir,
    database: join(stateDir, 'sessionhub.db'),
    spool: join(stateDir, 'spool.jsonl'),
    configDir,
    config: join(configDir, 'config.json'),
    log: join(stateDir, 'daemon.log'),
    savedCopies: join(stateDir, 'saved'),
  };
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
 * variables that tie a process to one agent session or to Electron. The daemon outlives
 * the process that starts it, and passes its environment to every terminal.
 */
export function daemonEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const copy = { ...env };
  for (const name of Object.keys(copy)) {
    if (
      name === 'CLAUDECODE' ||
      name.startsWith('CLAUDE_CODE_') ||
      name === 'CLAUDE_CONFIG_DIR' ||
      name === 'SESSIONHUB_SESSION' ||
      name === 'SESSIONHUB_CLI_COMMAND' ||
      name === 'ELECTRON_RUN_AS_NODE'
    )
      delete copy[name];
  }
  return copy;
}

export function socketTransport(socket: Socket): Transport {
  socket.setEncoding('utf8');
  // Without a listener, an 'error' event throws out of the event loop. The 'close'
  // event that follows it rejects the pending requests.
  socket.on('error', () => {});
  return {
    write: (data) => socket.write(data),
    onData: (listener) => socket.on('data', (chunk: string) => listener(chunk)),
    onClose: (listener) => socket.on('close', listener),
    // A peer that never closes its side must not keep this process alive.
    close: () => socket.end(() => socket.destroy()),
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
