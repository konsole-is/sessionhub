import { EventEmitter } from 'node:events';
import * as pty from 'node-pty';
import { Scrollback } from './scrollback.ts';
import { makeSpawnHelperExecutable } from './spawn-helper.ts';

export interface SpawnOptions {
  id: string;
  shell: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  cols?: number;
  rows?: number;
}

interface Running {
  process: pty.IPty;
  scrollback: Scrollback;
}

export interface TerminalHostEvents {
  data: [id: string, data: string];
  exit: [id: string, code: number | null];
}

/** Runs the pseudo-terminals of all sessions and keeps their recent output. */
export class TerminalHost extends EventEmitter<TerminalHostEvents> {
  private readonly running = new Map<string, Running>();
  private checkedHelper = false;

  spawn(options: SpawnOptions): void {
    if (!this.checkedHelper && process.platform === 'darwin') makeSpawnHelperExecutable();
    this.checkedHelper = true;
    const child = pty.spawn(options.shell, options.args, {
      name: 'xterm-256color',
      cols: options.cols ?? 120,
      rows: options.rows ?? 32,
      cwd: options.cwd,
      env: options.env,
    });
    const entry: Running = { process: child, scrollback: new Scrollback() };
    this.running.set(options.id, entry);
    child.onData((data) => {
      entry.scrollback.append(data);
      this.emit('data', options.id, data);
    });
    child.onExit(({ exitCode }) => {
      this.running.delete(options.id);
      this.emit('exit', options.id, exitCode);
    });
  }

  isAlive(id: string): boolean {
    return this.running.has(id);
  }

  write(id: string, data: string): void {
    this.running.get(id)?.process.write(data);
  }

  resize(id: string, cols: number, rows: number): void {
    const entry = this.running.get(id);
    if (entry && cols > 0 && rows > 0) entry.process.resize(Math.floor(cols), Math.floor(rows));
  }

  buffer(id: string): string {
    return this.running.get(id)?.scrollback.text() ?? '';
  }

  screenTail(id: string, lines = 30): string {
    return this.running.get(id)?.scrollback.tail(lines) ?? '';
  }

  pid(id: string): number | null {
    return this.running.get(id)?.process.pid ?? null;
  }

  kill(id: string): void {
    const entry = this.running.get(id);
    if (!entry) return;
    try {
      entry.process.kill('SIGHUP');
    } catch {
      // The process already ended.
    }
  }

  killAll(): void {
    for (const id of this.running.keys()) this.kill(id);
  }

  /** Resolves once the terminal prints its first output, or after the timeout. */
  waitForOutput(id: string, timeoutMs: number): Promise<void> {
    return new Promise((resolve) => {
      if (this.buffer(id).length > 0) return resolve();
      const done = () => {
        clearTimeout(timer);
        this.off('data', onData);
        resolve();
      };
      const onData = (terminalId: string) => {
        if (terminalId === id) done();
      };
      const timer = setTimeout(done, timeoutMs);
      this.on('data', onData);
    });
  }
}
