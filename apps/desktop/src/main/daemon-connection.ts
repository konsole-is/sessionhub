import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { EventEmitter } from 'node:events';
import type {
  MethodName,
  NotificationName,
  ParamsOf,
  ResultOf,
  RpcClient,
} from '@sessionhub/protocol';
import { RpcError } from '@sessionhub/protocol';
import { connectToDaemon, resolvePaths } from '@sessionhub/protocol/node';
import type { ConnectionState } from '../shared/bridge.ts';

const NOTIFICATIONS: NotificationName[] = ['changed', 'terminal.data', 'terminal.exit'];

/**
 * The CLI starts the daemon. The daemon runs on the system Node, not inside
 * Electron, so its native PTY module needs no rebuild for Electron.
 */
function startDaemon(): void {
  const cli = join(
    dirname(createRequire(import.meta.url).resolve('@sessionhub/cli/package.json')),
    'bin',
    'sessionhub.js',
  );
  const child = spawn(process.env.SESSIONHUB_NODE ?? 'node', [cli, 'daemon', 'start'], {
    detached: true,
    stdio: 'ignore',
  });
  child.on('error', () => {});
  child.unref();
}

/** One connection to the daemon for all windows. It reconnects, and starts the daemon when it does not run. */
export class DaemonConnection extends EventEmitter<{
  state: [ConnectionState];
  notification: [name: NotificationName, params: unknown];
}> {
  private client: RpcClient | null = null;
  private current: ConnectionState = 'connecting';
  private startedDaemon = false;
  private retry: NodeJS.Timeout | null = null;
  private closed = false;
  private readonly socket = resolvePaths().socket;

  get state(): ConnectionState {
    return this.current;
  }

  connect(): void {
    void this.attempt();
  }

  async request<M extends MethodName>(method: M, params: ParamsOf<M>): Promise<ResultOf<M>> {
    if (!this.client)
      throw new RpcError('sessionhub is not connected to its daemon', 'disconnected');
    return this.client.request(method, params);
  }

  close(): void {
    this.closed = true;
    if (this.retry) clearTimeout(this.retry);
    this.client?.close();
  }

  private setState(state: ConnectionState): void {
    if (state === this.current) return;
    this.current = state;
    this.emit('state', state);
  }

  private async attempt(): Promise<void> {
    if (this.closed) return;
    try {
      const client = await connectToDaemon(this.socket, 1000);
      await client.request('hello', { client: 'desktop' });
      this.client = client;
      for (const name of NOTIFICATIONS)
        client.on(name, (params) => this.emit('notification', name, params));
      client.onClose(() => {
        this.client = null;
        this.setState('disconnected');
        this.schedule(1000);
      });
      this.setState('connected');
    } catch {
      if (!this.startedDaemon) {
        this.startedDaemon = true;
        startDaemon();
      }
      this.setState(this.current === 'connected' ? 'disconnected' : this.current);
      this.schedule(500);
    }
  }

  private schedule(ms: number): void {
    if (this.closed) return;
    if (this.retry) clearTimeout(this.retry);
    this.retry = setTimeout(() => void this.attempt(), ms);
  }
}
