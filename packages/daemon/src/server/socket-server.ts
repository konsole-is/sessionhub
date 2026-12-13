import { chmodSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { createServer, connect, type Server, type Socket } from 'node:net';
import { dirname } from 'node:path';
import type {
  MethodName,
  NotificationName,
  Notifications,
  ParamsOf,
  ResultOf,
} from '@sessionhub/protocol';
import { encodeFrame, FrameDecoder, isRequest, RpcError } from '@sessionhub/protocol';

export interface Connection {
  readonly id: number;
  /** Terminals whose output this client receives. */
  readonly attached: Set<string>;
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
    if (!existsSync(path)) return resolve(false);
    const socket = connect(path);
    socket.once('connect', () => {
      socket.end();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

/** Serves the JSON-RPC protocol on a Unix socket that only the owner can open. */
export class SocketServer {
  private readonly server: Server;
  private readonly connections = new Set<Connection & { socket: Socket }>();
  private nextId = 1;
  private readonly handlers: Handlers;

  constructor(handlers: Handlers) {
    this.handlers = handlers;
    this.server = createServer((socket) => this.accept(socket));
  }

  async listen(path: string): Promise<void> {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    if (await isSocketAlive(path)) throw new Error(`another daemon already listens on ${path}`);
    rmSync(path, { force: true });
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(path, () => resolve());
    });
    chmodSync(path, 0o600);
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
    const decoder = new FrameDecoder();
    const connection = {
      id: this.nextId++,
      socket,
      attached: new Set<string>(),
      notify: <N extends NotificationName>(name: N, params: Notifications[N]) => {
        if (!socket.destroyed) socket.write(encodeFrame({ method: name, params }));
      },
    };
    this.connections.add(connection);
    socket.on('data', (chunk: string) => {
      let frames;
      try {
        frames = decoder.push(chunk);
      } catch {
        socket.destroy();
        return;
      }
      for (const frame of frames) {
        if (isRequest(frame))
          void this.dispatch(connection, socket, frame.id, frame.method, frame.params);
      }
    });
    socket.on('close', () => this.connections.delete(connection));
    socket.on('error', () => socket.destroy());
  }

  private async dispatch(
    connection: Connection,
    socket: Socket,
    id: number,
    method: string,
    params: unknown,
  ): Promise<void> {
    const handler = this.handlers[method as MethodName] as Handler<MethodName> | undefined;
    try {
      if (!handler) throw new RpcError(`unknown method ${method}`, 'unknown_method');
      const result = await handler(params as never, connection);
      if (!socket.destroyed) socket.write(encodeFrame({ id, result: result ?? null }));
    } catch (error) {
      const code = error instanceof RpcError ? error.code : 'internal';
      const message = error instanceof Error ? error.message : String(error);
      if (!socket.destroyed) socket.write(encodeFrame({ id, error: { message, code } }));
    }
  }
}
