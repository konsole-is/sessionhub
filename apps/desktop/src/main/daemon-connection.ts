import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { EventEmitter } from 'node:events';
import type {
  MethodName,
  NotificationName,
  ParamsOf,
  RequestOptions,
  ResultOf,
  RpcClient,
} from '@sessionhub/protocol';
import { RpcError, VERSION } from '@sessionhub/protocol';
import {
  connectToDaemon,
  daemonEnv,
  resolvePaths,
  type CliCommand,
} from '@sessionhub/protocol/node';
import type { ConnectionState, DaemonInfo } from '../shared/bridge.ts';
import { TerminalAttachments } from './terminal-attachments.ts';

const NOTIFICATIONS = Object.keys({
  changed: true,
  'terminal.data': true,
  'terminal.exit': true,
  'git.alert': true,
  'session.alert': true,
  'project.alert': true,
  'theme.proposed': true,
  'theme.ended': true,
} satisfies Record<NotificationName, true>) as NotificationName[];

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
    cwd: homedir(),
    env: { ...daemonEnv(), ...cli.env },
    detached: true,
    windowsHide: true,
    stdio: 'ignore',
  });
  child.on('error', (error) => console.error(`sessionhub: could not start the daemon: ${error}`));
  child.unref();
}

export interface DaemonConnectionOptions {
  cli: CliCommand;
  /** Settles before the connection starts the daemon, such as when PATH is ready. */
  beforeStart?: Promise<unknown>;
  /** How long a daemon that accepted the connection has to answer hello. Default 3 s. */
  helloTimeoutMs?: number;
  /** The least time between two starts of the daemon. Default 10 s. */
  restartIntervalMs?: number;
}

/**
 * One connection to the daemon for all windows. It reconnects, and starts the daemon
 * when it does not answer.
 */
export class DaemonConnection extends EventEmitter<{
  state: [ConnectionState];
  notification: [name: NotificationName, params: unknown];
}> {
  private client: RpcClient | null = null;
  private current: ConnectionState = 'connecting';
  private lastStart = -Infinity;
  private retry: NodeJS.Timeout | null = null;
  private closed = false;
  private info: DaemonInfo = { app: VERSION, daemon: null, features: [] };
  private readonly attachments = new TerminalAttachments();
  private readonly replays = new Map<string, { windowId: number; terminalId: string }>();
  /** Window id to the number of page ends, so a late answer for an old page is ignored. */
  private readonly pages = new Map<number, number>();
  private readonly paths = resolvePaths();
  private readonly cli: CliCommand;
  private readonly beforeStart: Promise<unknown>;
  private readonly helloTimeoutMs: number;
  private readonly restartIntervalMs: number;

  constructor(options: DaemonConnectionOptions) {
    super();
    this.cli = options.cli;
    this.beforeStart = options.beforeStart ?? Promise.resolve();
    this.helloTimeoutMs = options.helloTimeoutMs ?? 3000;
    this.restartIntervalMs = options.restartIntervalMs ?? 10_000;
  }

  get state(): ConnectionState {
    return this.current;
  }

  /** The app version, and the version and features of the daemon that answered last; `daemon` is null before one did. */
  get daemonInfo(): DaemonInfo {
    return this.info;
  }

  connect(): void {
    void this.attempt();
  }

  /**
   * Sends one request for the window `windowId`. A terminal detach reaches the daemon
   * only when no other pane holds that terminal. `options` does not apply to
   * `terminals.attach` and `terminals.replay`.
   */
  async request<M extends MethodName>(
    method: M,
    params: ParamsOf<M>,
    windowId: number,
    options?: RequestOptions,
  ): Promise<ResultOf<M>> {
    if (!this.client)
      throw new RpcError('sessionhub is not connected to its daemon', 'disconnected');
    if (method === 'terminals.detach') {
      const { terminalId } = params as ParamsOf<'terminals.detach'>;
      if (!this.attachments.detach(terminalId, windowId)) return null as ResultOf<M>;
    }
    if (method === 'terminals.replay') {
      const { replayId, cancel } = params as ParamsOf<'terminals.replay'>;
      if (cancel) this.replays.delete(replayId);
      const result = await this.client.request(method, params);
      if (!(result as ResultOf<'terminals.replay'>).replayId) this.replays.delete(replayId);
      return result;
    }
    if (method !== 'terminals.attach') return this.client.request(method, params, options);
    // Counted before it is sent, so that a detach of another pane in the meantime
    // does not detach the terminal under this one.
    const { terminalId } = params as ParamsOf<'terminals.attach'>;
    this.attachments.attach(terminalId, windowId);
    const page = this.pages.get(windowId);
    try {
      const client = this.client;
      const result = await client.request(method, params);
      const replayId = (result as ResultOf<'terminals.attach'>)?.replayId;
      if (replayId && client === this.client) {
        if (this.pages.get(windowId) === page) this.replays.set(replayId, { windowId, terminalId });
        else this.cancelReplay(terminalId, replayId);
      }
      return result;
    } catch (error) {
      if (this.pages.get(windowId) === page) this.attachments.detach(terminalId, windowId);
      throw error;
    }
  }

  /** Detaches the terminals that only the window `windowId` held, when its page ends. */
  forgetWindow(windowId: number): void {
    this.pages.set(windowId, (this.pages.get(windowId) ?? 0) + 1);
    for (const [id, replay] of this.replays)
      if (replay.windowId === windowId) this.cancelReplay(replay.terminalId, id);
    for (const terminalId of this.attachments.forgetWindow(windowId))
      void this.client?.request('terminals.detach', { terminalId }).catch(() => {});
  }

  private cancelReplay(terminalId: string, replayId: string): void {
    this.replays.delete(replayId);
    void this.client
      ?.request('terminals.replay', { terminalId, replayId, cancel: true })
      .catch(() => {});
  }

  /**
   * Stops the daemon, and with it every session. The connection then starts a new daemon
   * at once, which marks the sessions that ran for a reopen.
   */
  async restartDaemon(): Promise<void> {
    const client = this.client;
    if (!client) throw new RpcError('sessionhub is not connected to its daemon', 'disconnected');
    this.lastStart = -Infinity;
    // The daemon can end before its answer arrives.
    await client.request('daemon.stop', {}).catch(() => {});
  }

  /** Restarts the daemon unless `daemon.stopIfIdle` refuses. Resolves whether it restarts. */
  async restartIfIdle(): Promise<boolean> {
    const client = this.client;
    if (!client) throw new RpcError('sessionhub is not connected to its daemon', 'disconnected');
    this.lastStart = -Infinity;
    return client.request('daemon.stopIfIdle', {}).catch((error: unknown) => {
      // The daemon can end before its answer arrives.
      if (error instanceof RpcError && error.code === 'closed') return true;
      throw error;
    });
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
    let client: RpcClient | null = null;
    try {
      client = await connectToDaemon(this.paths, 1000);
      const { version, features } = await client.request(
        'hello',
        { client: 'desktop' },
        { timeoutMs: this.helloTimeoutMs },
      );
      this.checkVersion(version, features ?? []);
      this.attachments.clear();
      this.replays.clear();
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
      client?.close();
      if (Date.now() - this.lastStart >= this.restartIntervalMs) {
        this.lastStart = Date.now();
        await this.beforeStart;
        startDaemon(this.cli);
      }
      this.schedule(500);
    }
  }

  // A daemon of another version can lack methods that this app calls, or answer in
  // another shape.
  private checkVersion(version: string, features: string[]): void {
    this.info = { app: VERSION, daemon: version, features };
    if (version !== VERSION)
      console.warn(
        `sessionhub: the daemon runs version ${version} and the app ${VERSION}. ` +
          'Run `sessionhub daemon stop`; the app then starts its own daemon.',
      );
  }

  private schedule(ms: number): void {
    if (this.closed) return;
    if (this.retry) clearTimeout(this.retry);
    this.retry = setTimeout(() => void this.attempt(), ms);
  }
}
