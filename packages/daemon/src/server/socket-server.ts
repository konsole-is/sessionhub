import { chmodSync, existsSync, rmSync } from 'node:fs';
import { createServer, connect, type Server, type Socket } from 'node:net';
import { dirname } from 'node:path';
import type {
  MethodName,
  NotificationName,
  Notifications,
  ParamsOf,
  ResultOf,
} from '@sessionhub/protocol';
import { encodeFrame, FrameDecoder, MAX_REQUEST_LENGTH, RpcError } from '@sessionhub/protocol';
import { answerChallenge, isPipe, type Paths } from '@sessionhub/protocol/node';
import { makePrivateDir } from '../private-dir.ts';
import { TerminalReplays } from '../pty/terminal-replays.ts';

export const MAX_PENDING_OUTPUT = 8 * 1024 * 1024;

export interface Connection {
  readonly id: number;
  /** Terminals whose output this client receives. */
  readonly attached: Set<string>;
  readonly replays: TerminalReplays;
  notify<N extends NotificationName>(name: N, params: Notifications[N]): void;
}

export type Handler<M extends MethodName> = (
  params: ParamsOf<M>,
  connection: Connection,
) => ResultOf<M> | Promise<ResultOf<M>>;
export type Handlers = { [M in MethodName]: Handler<M> };

/** True when another daemon answers on the socket. */
export function isSocketAlive(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    // A look at a named pipe opens it, and the daemon would see a client that goes away.
    if (!isPipe(path) && !existsSync(path)) return resolve(false);
    const socket = connect(path);
    socket.once('connect', () => {
      socket.end();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

/**
 * Serves the JSON-RPC protocol on a Unix socket that only the owner can open, or on a
 * Windows named pipe. Windows lets every user of the computer read from the pipe, but not
 * write to it, so a connection gets no notification before its first request. On a pipe, the
 * server first proves to each client that it knows the key.
 */
export class SocketServer {
  private readonly server: Server;
  private readonly connections = new Set<Connection & { socket: Socket }>();
  private nextId = 1;
  private key: string | null = null;
  private readonly handlers: Handlers;
  private readonly challengeTimeoutMs: number;

  constructor(handlers: Handlers, challengeTimeoutMs = 5000) {
    this.handlers = handlers;
    this.challengeTimeoutMs = challengeTimeoutMs;
    this.server = createServer((socket) => this.accept(socket));
  }

  /** Rejects when another daemon answers on the socket. */
  async listen({ socket: path, socketKey }: Pick<Paths, 'socket' | 'socketKey'>): Promise<void> {
    this.key = socketKey;
    const pipe = isPipe(path);
    if (!pipe) makePrivateDir(dirname(path));
    try {
      await this.bind(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
      if (await isSocketAlive(path))
        throw new Error(`another daemon already listens on ${path}`, { cause: error });
      // A pipe goes away with its daemon.
      if (pipe) throw error;
      // A daemon that crashed left the socket file behind.
      rmSync(path, { force: true });
      await this.bind(path);
    }
    if (!pipe) chmodSync(path, 0o600);
  }

  private bind(path: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(path, () => {
        this.server.off('error', reject);
        resolve();
      });
    });
  }

  broadcast<N extends NotificationName>(name: N, params: Notifications[N]): void {
    for (const connection of this.connections) connection.notify(name, params);
  }

  /** Sends terminal output only to the clients that show that terminal. */
  sendToAttached<N extends NotificationName>(
    terminalId: string,
    name: N,
    params: Notifications[N],
  ): void {
    for (const connection of this.connections) {
      if (connection.attached.has(terminalId)) connection.notify(name, params);
    }
  }

  close(): Promise<void> {
    for (const connection of this.connections) connection.socket.destroy();
    return new Promise((resolve) => this.server.close(() => resolve()));
  }

  private accept(socket: Socket): void {
    socket.setEncoding('utf8');
    const decoder = new FrameDecoder(MAX_REQUEST_LENGTH);
    // Notification bytes that the socket has not yet handed to the system. Replies do
    // not count, so a large reply never closes the connection.
    let pendingNotifications = 0;
    let sentRequest = false;
    const connection = {
      id: this.nextId++,
      socket,
      attached: new Set<string>(),
      replays: new TerminalReplays(),
      notify: <N extends NotificationName>(name: N, params: Notifications[N]) => {
        if (socket.destroyed || !sentRequest) return;
        // A client that falls this far behind would make the daemon hold its output
        // without limit. The app connects again and attaches for the buffer.
        if (pendingNotifications >= MAX_PENDING_OUTPUT) return void socket.destroy();
        const frame = encodeFrame({ method: name, params });
        const bytes = Buffer.byteLength(frame);
        pendingNotifications += bytes;
        socket.write(frame, () => (pendingNotifications -= bytes));
      },
    };
    this.connections.add(connection);
    const onData = (chunk: string) => {
      try {
        // The decoder returns only JSON objects, and throws for a line over the limit.
        for (const frame of decoder.push(chunk)) {
          const { id, method, params } = frame as unknown as Record<string, unknown>;
          if (typeof id !== 'number' || typeof method !== 'string') continue;
          sentRequest = true;
          void this.dispatch(connection, socket, id, method, params);
        }
      } catch {
        socket.destroy();
      }
    };
    socket.on('close', () => this.connections.delete(connection));
    socket.on('error', () => socket.destroy());
    if (this.key === null) return void socket.on('data', onData);
    // Another user can open the pipe but never send a challenge. A limit on the number of
    // such connections would let that user keep the owner out.
    const timer = setTimeout(() => socket.destroy(), this.challengeTimeoutMs);
    answerChallenge(socket, this.key)
      .then(
        () => socket.on('data', onData),
        () => socket.destroy(),
      )
      .finally(() => clearTimeout(timer));
  }

  private async dispatch(
    connection: Connection,
    socket: Socket,
    id: number,
    method: string,
    params: unknown,
  ): Promise<void> {
    const handler = Object.hasOwn(this.handlers, method)
      ? (this.handlers[method as MethodName] as Handler<MethodName>)
      : undefined;
    try {
      if (!handler) throw new RpcError(`unknown method ${method}`, 'unknown_method');
      if (typeof params !== 'object' || params === null || Array.isArray(params))
        throw new RpcError('the params must be an object', 'invalid');
      const result = await handler(params as never, connection);
      if (!socket.destroyed) socket.write(encodeFrame({ id, result: result ?? null }));
    } catch (error) {
      const code = error instanceof RpcError ? error.code : 'internal';
      const message = error instanceof Error ? error.message : String(error);
      if (!socket.destroyed) socket.write(encodeFrame({ id, error: { message, code } }));
    }
  }
}
