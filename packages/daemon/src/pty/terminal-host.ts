import { EventEmitter } from 'node:events';
import * as pty from 'node-pty';
import { foregroundGroupOf } from './process-group.ts';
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
  exited: Promise<void>;
}

export interface TerminalHostEvents {
  /** `start` is the position of `data` in all the output of the terminal. */
  data: [id: string, data: string, start: number];
  exit: [id: string, code: number | null];
}

const JOB_CACHE_MS = 500;

/** Runs the pseudo-terminals of all sessions and keeps their recent output. */
export class TerminalHost extends EventEmitter<TerminalHostEvents> {
  private readonly running = new Map<string, Running>();
  private readonly jobs = new Map<string, { at: number; value: boolean | null }>();
  private checkedHelper = false;

  /** Kills a process that still runs with the same id, and keeps only the new one. */
  spawn(options: SpawnOptions): void {
    this.jobs.delete(options.id);
    const previous = this.running.get(options.id);
    if (previous) {
      this.running.delete(options.id);
      try {
        previous.process.kill('SIGKILL');
      } catch {
        // The process already ended.
      }
    }
    if (!this.checkedHelper && process.platform === 'darwin') makeSpawnHelperExecutable();
    this.checkedHelper = true;
    const child = pty.spawn(options.shell, options.args, {
      name: 'xterm-256color',
      cols: options.cols ?? 120,
      rows: options.rows ?? 32,
      cwd: options.cwd,
      env: options.env,
    });
    let markExited = () => {};
    const exited = new Promise<void>((resolve) => (markExited = resolve));
    const entry: Running = { process: child, scrollback: new Scrollback(), exited };
    this.running.set(options.id, entry);
    child.onData((data) => {
      if (this.running.get(options.id) !== entry) return;
      const start = entry.scrollback.end;
      entry.scrollback.append(data);
      this.emit('data', options.id, data, start);
    });
    child.onExit(({ exitCode }) => {
      markExited();
      // A shell tab that reopens keeps its id, so a new process can hold it by now.
      if (this.running.get(options.id) !== entry) return;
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

  /** The buffer and the position of its end, for a client that attaches. */
  snapshot(id: string): { buffer: string; end: number } {
    const scrollback = this.running.get(id)?.scrollback;
    return { buffer: scrollback?.text() ?? '', end: scrollback?.end ?? 0 };
  }

  screenTail(id: string, lines = 30): string {
    return this.running.get(id)?.scrollback.tail(lines) ?? '';
  }

  /** The name of the foreground process of the terminal, or null when it is not running. */
  foreground(id: string): string | null {
    return this.running.get(id)?.process.process ?? null;
  }

  /**
   * True when the shell of the terminal runs a job in the foreground, such as an agent
   * or a script that starts one. Off Linux the answer can be up to 500 ms old. Null when
   * the terminal is not running or its process groups cannot be read.
   */
  runsJob(id: string): boolean | null {
    const pid = this.pid(id);
    if (pid === null) return null;
    const cached = this.jobs.get(id);
    if (cached && Date.now() - cached.at < JOB_CACHE_MS) return cached.value;
    const group = foregroundGroupOf(pid);
    const value = group === null ? null : group !== pid;
    // ps runs for each read off Linux, and a hook or a view can ask often.
    if (process.platform !== 'linux') this.jobs.set(id, { at: Date.now(), value });
    return value;
  }

  /**
   * The foreground process group of the terminal, or null when the terminal is not running
   * or the group cannot be read.
   */
  foregroundGroup(id: string): number | null {
    const pid = this.pid(id);
    return pid === null ? null : foregroundGroupOf(pid);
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

  /**
   * Resolves once the terminal has exited. A terminal that is still alive after
   * timeoutMs gets SIGKILL. Resolves at once for a terminal that is not running.
   */
  async waitForExit(id: string, timeoutMs: number): Promise<void> {
    const entry = this.running.get(id);
    if (!entry) return;
    const timedOut = await Promise.race([
      entry.exited.then(() => false),
      delay(timeoutMs).then(() => true),
    ]);
    if (!timedOut) return;
    try {
      entry.process.kill('SIGKILL');
    } catch {
      // The process already ended.
    }
    await Promise.race([entry.exited, delay(timeoutMs)]);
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

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref());
