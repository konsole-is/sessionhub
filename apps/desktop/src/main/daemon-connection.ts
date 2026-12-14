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

/** A command line that runs the sessionhub CLI, without the CLI's own arguments. */
export interface CliCommand {
  command: string;
  args: string[];
}

/**
 * The CLI of the workspace, run by the system Node. `make start` and `make dev` use it.
 * A packaged app passes its own launcher instead.
 */
export function workspaceCli(): CliCommand {
  const bin = join(
    dirname(createRequire(import.meta.url).resolve('@sessionhub/cli/package.json')),
    'bin',
    'sessionhub.js',
  );
  return { command: process.env.SESSIONHUB_NODE ?? 'node', args: [bin] };
}

function startDaemon(cli: CliCommand): void {
  const child = spawn(cli.command, [...cli.args, 'daemon', 'start'], {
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

  private readonly cli: CliCommand;

  constructor(cli: CliCommand) {
    super();
    this.cli = cli;
  }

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
        startDaemon(this.cli);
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
