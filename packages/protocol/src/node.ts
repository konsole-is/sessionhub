import { connect, type Socket } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { RpcClient, type Transport } from './rpc.ts';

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

export function resolvePaths(env: NodeJS.ProcessEnv = process.env): Paths {
  const home = env.HOME ?? homedir();
  const runtimeDir = join(
    env.SESSIONHUB_RUNTIME_DIR ?? env.XDG_RUNTIME_DIR ?? join(home, '.cache'),
    'sessionhub',
  );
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

export function socketTransport(socket: Socket): Transport {
  socket.setEncoding('utf8');
  return {
    write: (data) => socket.write(data),
    onData: (listener) => socket.on('data', (chunk: string) => listener(chunk)),
    onClose: (listener) => socket.on('close', listener),
    close: () => socket.end(),
  };
}

/** Connects to the daemon. Rejects when no daemon listens on the socket. */
export function connectToDaemon(socketPath: string, timeoutMs = 2000): Promise<RpcClient> {
  return new Promise((resolve, reject) => {
    const socket = connect(socketPath);
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`no answer from the daemon at ${socketPath}`));
    }, timeoutMs);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(new RpcClient(socketTransport(socket)));
    });
    socket.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}
