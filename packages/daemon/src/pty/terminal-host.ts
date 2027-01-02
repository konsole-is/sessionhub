import { accessSync, constants } from 'node:fs';
import { findPackageJSON } from 'node:module';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setImmediate as nextTurn, setTimeout as sleep } from 'node:timers/promises';
import { EventEmitter } from 'node:events';
import { RpcError, type ResultOf, type TerminalProgress } from '@sessionhub/protocol';
import {
  windowsTerminalPrograms,
  windowsSessionJob,
  type WindowsTerminalPrograms,
} from '@sessionhub/protocol/windows';
import { macProcessInfo } from '@sessionhub/protocol/node';
import * as pty from 'node-pty';
import {
  type ForegroundGroupReader,
  foregroundGroupFromProc,
  foregroundGroupsFromPs,
} from './process-group.ts';
import { Scrollback } from './scrollback.ts';
import { linuxProcess } from './background-commands.ts';
import { currentStart, type ProcessFamily } from './session-programs.ts';
import type { TerminalReplays } from './terminal-replays.ts';
import { allowShellStartup, readShellState, removeShellState } from './shell-state.ts';
import { makeSpawnHelperExecutable } from './spawn-helper.ts';

export interface SpawnOptions {
  id: string;
  shell: string;
  args: string[];
  /** commandFor already quoted the arguments for cmd.exe. */
  windowsVerbatimArguments?: boolean;
  cwd: string;
  env: Record<string, string>;
  family?: ProcessFamily;
  cols?: number;
  rows?: number;
  /** On Windows, the file where the shell writes whether it runs a command. */
  stateFile?: string;
}

interface Running {
  generation: number;
  parsed: number;
  process: pty.IPty;
  supervised: boolean;
  started: string | undefined;
  scrollback: Scrollback;
  stateFile: string | null;
  windowsShell?: { pid: number; started: string };
  exited: Promise<void>;
  /** Only on Windows, until the terminal closes or its shell exits. */
  programs: WindowsTerminalPrograms | null;
}

export interface TerminalHostEvents {
  /** `start` is the position of `data` in all the output of the terminal. */
  data: [id: string, data: string, start: number, generation: number];
  exit: [id: string, code: number | null, generation: number];
}

const GROUPS_REFRESH_MS = 1000;
/** How many times a failed read of the foreground groups runs before the groups count as unreadable. */
const GROUPS_READ_ATTEMPTS = 3;

// A descendant can keep the PTY open or keep writing after the shell exits.
async function drainOutput(entry: Running): Promise<void> {
  const deadline = performance.now() + 200;
  do {
    const before = entry.scrollback.end;
    entry.process.resume();
    // Two check phases enclose a full I/O poll, even when resume ran in a timer.
    await nextTurn();
    await nextTurn();
    if (before === entry.scrollback.end) return;
  } while (performance.now() < deadline);
}

function checksShellStart() {
  return process.platform === 'linux' || process.platform === 'darwin';
}

export interface TerminalHostOptions {
  /**
   * Reads the foreground process groups of the shells. Without it, Linux reads /proc for
   * each question, and macOS runs `ps` for all shells every second. Windows has no process
   * groups: there each shell writes its own state (`SpawnOptions.stateFile`).
   */
  readForegroundGroups?: ForegroundGroupReader;
}

/** Runs the pseudo-terminals of all sessions and keeps their recent output. */
export class TerminalHost extends EventEmitter<TerminalHostEvents> {
  private readonly running = new Map<string, Running>();
  private generation = 0;
  private checkedHelper = false;
  private closingAll = false;
  private readonly readGroups: ForegroundGroupReader | null;
  /** The last foreground process group read for each terminal. */
  private readonly groups = new Map<string, number>();
  private groupsTimer: NodeJS.Timeout | null = null;
  private groupsReads = 0;
  private groupsApplied = 0;
  private groupsReading = false;

  constructor(options: TerminalHostOptions = {}) {
    super();
    this.readGroups =
      options.readForegroundGroups ??
      (process.platform === 'darwin' ? foregroundGroupsFromPs : null);
  }

  /**
   * Kills a process that still runs with the same id, and keeps only the new one. Throws an
   * RpcError once killAll started.
   */
  spawn(options: SpawnOptions): void {
    if (this.closingAll) throw new RpcError('sessionhub is stopping', 'unavailable');
    this.groups.delete(options.id);
    const previous = this.running.get(options.id);
    if (previous) {
      this.running.delete(options.id);
      signal(previous, 'SIGKILL');
    }
    if (!this.checkedHelper && process.platform === 'darwin') makeSpawnHelperExecutable();
    this.checkedHelper = true;
    const windows = process.platform === 'win32';
    const mark = windows ? randomUUID() : '';
    if (windows && options.family) options.family.job ??= windowsSessionJob();
    const supervised = process.platform === 'linux' && !!options.family;
    let { shell, args } = options;
    if (supervised) {
      args = [shell, ...args];
      shell = join(dirname(findPackageJSON('.', import.meta.url)!), 'out', 'session-reaper');
      accessSync(shell, constants.X_OK);
    }
    const argv = windows && options.windowsVerbatimArguments ? args.join(' ') : args;
    const child = pty.spawn(shell, argv, {
      name: 'xterm-256color',
      cols: options.cols ?? 120,
      rows: options.rows ?? 32,
      cwd: options.cwd,
      env: windows ? { ...options.env, SESSIONHUB_TERMINAL: mark } : options.env,
    });
    let started: string | undefined;
    if (checksShellStart()) {
      try {
        if (process.platform === 'darwin' && options.family) {
          const info = macProcessInfo(child.pid);
          started = info?.started;
          if (info?.uniqueId && info.ppid === process.pid)
            options.family.attachMacShell(
              child.pid,
              info.uniqueId,
              options.env.SESSIONHUB_PROCESS_OWNER!,
            );
        } else started = currentStart(child.pid);
      } catch (error) {
        process.stderr.write(`could not identify the shell: ${(error as Error).message}\n`);
      }
    }
    let markExited = () => {};
    const exited = new Promise<void>((resolve) => (markExited = resolve));
    const entry: Running = {
      generation: ++this.generation,
      parsed: 0,
      process: child,
      supervised,
      started,
      scrollback: new Scrollback(undefined, child),
      stateFile: options.stateFile ?? null,
      exited,
      programs: windows ? programsOfNewest(`SESSIONHUB_TERMINAL=${mark}`) : null,
    };
    this.running.set(options.id, entry);
    if (this.readGroups && !this.groupsTimer) {
      this.groupsTimer = setInterval(() => {
        if (!this.groupsReading) void this.refreshForeground();
      }, GROUPS_REFRESH_MS);
      this.groupsTimer.unref();
    }
    child.onData((data) => {
      if (this.running.get(options.id) !== entry) return;
      const start = entry.scrollback.end;
      entry.scrollback.append(data);
      this.emit('data', options.id, data, start, entry.generation);
    });
    const finishExit = (exitCode: number) => {
      markExited();
      if (!closed.has(child)) entry.programs?.close();
      // A shell tab that reopens keeps its id, so a new process can hold it by now.
      if (this.running.get(options.id) !== entry) return;
      this.running.delete(options.id);
      this.groups.delete(options.id);
      if (entry.stateFile) removeShellState(entry.stateFile);
      if (this.running.size === 0 && this.groupsTimer) {
        clearInterval(this.groupsTimer);
        this.groupsTimer = null;
      }
      this.emit('exit', options.id, exitCode, entry.generation);
    };
    let monitor: NodeJS.Timeout | undefined;
    let draining = false;
    if (windows && options.family && entry.stateFile) {
      const { stateFile } = entry;
      const { family } = options;
      monitor = setInterval(() => {
        if (this.running.get(options.id) !== entry || closed.has(child)) {
          clearInterval(monitor);
          return;
        }
        try {
          if (
            allowShellStartup(stateFile, mark, (pid) => {
              const shell = family.attachWindowsShell(pid, `SESSIONHUB_TERMINAL=${mark}`);
              if (!shell) return false;
              entry.windowsShell = shell;
              return true;
            })
          )
            clearInterval(monitor);
        } catch (error) {
          clearInterval(monitor);
          process.stderr.write(`could not track the terminal: ${(error as Error).message}\n`);
        }
      }, 25);
      monitor.unref();
    } else if (supervised && started) {
      const reapers = options.family!.reapers;
      reapers.set(child.pid, started);
      // node-pty reports the subreaper's exit. The shell can finish much earlier.
      monitor = setInterval(() => {
        const row = linuxProcess(child.pid);
        if (row?.started === started && row.name?.startsWith('exit:')) {
          clearInterval(monitor);
          draining = true;
          const code = Number(row.name.slice(5));
          void drainOutput(entry).then(() => finishExit(code));
        }
      }, 200);
      monitor.unref();
    }
    child.onExit(({ exitCode }) => {
      clearInterval(monitor);
      const reapers = options.family?.reapers;
      if (started && reapers?.get(child.pid) === started) reapers.delete(child.pid);
      if (!draining) finishExit(exitCode);
    });
  }

  isAlive(id: string): boolean {
    return this.running.has(id);
  }

  anyAlive(): boolean {
    return this.running.size > 0;
  }

  write(id: string, data: string): void {
    this.running.get(id)?.process.write(data);
  }

  /** False when the input is for a process that no longer owns this terminal. */
  acknowledge(id: string, { generation, end }: TerminalProgress): boolean {
    const entry = this.running.get(id);
    if (!entry || entry.generation !== generation) return false;
    if (Number.isSafeInteger(end) && end <= entry.scrollback.end)
      entry.parsed = Math.max(entry.parsed, end);
    return true;
  }

  resize(id: string, cols: number, rows: number): void {
    const entry = this.running.get(id);
    if (!entry || !(cols >= 1 && rows >= 1)) return;
    cols = Math.floor(cols);
    rows = Math.floor(rows);
    entry.process.resize(cols, rows);
    // On Windows node-pty can defer the resize until the first output arrives.
    entry.scrollback.resize(cols, rows);
  }

  buffer(id: string): string {
    return this.running.get(id)?.scrollback.text() ?? '';
  }

  /**
   * The buffer, the position of its end, and the size that the output was drawn for, for a
   * client that attaches. The size is absent when the terminal does not run.
   */
  async snapshot(
    id: string,
    replays?: TerminalReplays,
    latest = false,
  ): Promise<ResultOf<'terminals.attach'>> {
    const entry = this.running.get(id);
    if (!entry) return { buffer: '', end: 0 };
    const { scrollback, generation, parsed } = entry;
    const { cols, rows } = scrollback.currentSize;
    const end = scrollback.end;
    if (latest) return { end, generation, cols, rows, ...(await scrollback.latest(parsed)) };
    const pages = scrollback.pagedReplay();
    const page = replays ? await replays.start(id, pages) : await scrollback.replay(pages);
    // The snapshot can start with a shorter version of the discarded screen.
    const { length, prefixLength } = await pages;
    const replayStart = end - length;
    const replyFrom = Math.max(prefixLength, parsed - replayStart);
    return { ...page, end, generation, replayStart, replyFrom, cols, rows };
  }

  older(id: string, before: string): ResultOf<'terminals.older'> {
    return (
      this.running.get(id)?.scrollback.older(before) ?? {
        buffer: '',
        rows: 0,
        cols: 0,
        expired: true,
      }
    );
  }

  liveScreen(id: string) {
    return this.running.get(id)?.scrollback.liveScreen() ?? null;
  }

  outputEnd(id: string): number {
    return this.running.get(id)?.scrollback.end ?? 0;
  }

  generationOf(id: string): number | undefined {
    return this.running.get(id)?.generation;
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
   * or a script that starts one. On macOS the answer can be old; await refreshForeground
   * first for a fresh one. Null when the terminal is not running or its process groups
   * cannot be read.
   */
  runsJob(id: string): boolean | null {
    const pid = this.pid(id);
    if (pid === null) return null;
    const stateFile = this.running.get(id)?.stateFile;
    if (stateFile) {
      const state = readShellState(stateFile);
      return state === null ? null : state === 'busy';
    }
    const group = this.foregroundGroup(id);
    return group === null ? null : group !== pid;
  }

  /** Null for unreadable groups. Pass fresh before a write to bypass the cached batch. */
  foregroundGroup(id: string, fresh = false): number | null {
    const pid = this.pid(id);
    if (!pid || this.running.get(id)?.stateFile) return null;
    if (fresh && process.platform === 'darwin') return macProcessInfo(pid)?.tpgid ?? null;
    return this.readGroups && !fresh ? (this.groups.get(id) ?? null) : foregroundGroupFromProc(pid);
  }

  /**
   * Resolves once runsJob answers from a read that started after this call. A failed read runs
   * again, because a caller that gets no answer drops its message to the agent.
   */
  async refreshForeground(): Promise<void> {
    const read = this.readGroups;
    if (!read) return;
    let number = 0;
    let shells: (readonly [string, number])[] = [];
    let groups: Map<number, number> | null = null;
    this.groupsReading = true;
    try {
      for (let attempt = 0; !groups && attempt < GROUPS_READ_ATTEMPTS; attempt++) {
        number = ++this.groupsReads;
        shells = [...this.running].map(([id, entry]) => [id, entry.process.pid] as const);
        groups = shells.length ? await read(shells.map(([, pid]) => pid)) : new Map();
        // A read that started earlier can end later.
        if (number < this.groupsApplied) return;
      }
    } finally {
      if (number === this.groupsReads) this.groupsReading = false;
    }
    this.groupsApplied = number;
    for (const [id, pid] of shells) {
      const group = groups?.get(pid);
      if (group === undefined || this.pid(id) !== pid) this.groups.delete(id);
      else this.groups.set(id, group);
    }
  }

  pid(id: string): number | null {
    const entry = this.running.get(id);
    if (!entry) return null;
    const pid = entry.process.pid;
    if (!entry.supervised) return pid;
    const row = linuxProcess(pid);
    return row?.started === entry.started && row?.name?.startsWith('shell:')
      ? Number(row.name.slice(6))
      : null;
  }

  /** Git Bash runs commands under a second shell below its launcher. */
  interactivePid(id: string): number | null {
    return this.windowsShell(id)?.pid ?? this.pid(id);
  }

  windowsShell(id: string) {
    return this.running.get(id)?.windowsShell;
  }

  /** The Unix terminal root recorded at launch, if available. */
  shellIdentity(id: string) {
    const entry = this.running.get(id);
    return entry?.started ? { pid: entry.process.pid, started: entry.started } : null;
  }

  kill(id: string): void {
    const entry = this.running.get(id);
    if (entry) signal(entry, 'SIGHUP');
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
    signal(entry, 'SIGKILL');
    await Promise.race([entry.exited, delay(timeoutMs)]);
  }

  /**
   * Closes all terminals. On Windows, it resolves once their programs ended, because a
   * program that starts while its terminal closes runs on after the daemon.
   */
  async killAll(): Promise<void> {
    this.closingAll = true;
    for (const id of [...this.running.keys()]) this.kill(id);
    const start = Date.now();
    while ([...closing].some(hasPrograms) && Date.now() < start + STOP_MS + END_MS) {
      if (Date.now() >= start + STOP_MS) for (const programs of closing) endPrograms(programs);
      await sleep(50);
    }
    for (const programs of closing) finishClosing(programs);
  }

  confirmShellReady(id: string, timeoutMs: number): Promise<boolean> {
    const entry = this.running.get(id);
    if (!entry) return Promise.resolve(false);
    const token = randomUUID();
    const marker = `sessionhub-${token}`;
    return new Promise((resolve) => {
      let tail = '';
      const finish = (ready: boolean) => {
        clearTimeout(timer);
        this.off('data', onData);
        this.off('exit', onExit);
        resolve(ready);
      };
      const onData = (terminalId: string, data: string) => {
        if (terminalId !== id) return;
        if (this.running.get(id) !== entry) return finish(false);
        tail += data;
        if (tail.includes(marker)) return finish(true);
        tail = tail.slice(1 - marker.length);
      };
      const onExit = (terminalId: string) => {
        if (terminalId === id) finish(false);
      };
      const timer = setTimeout(() => finish(false), timeoutMs);
      this.on('data', onData);
      this.on('exit', onExit);
      try {
        // Only the shell joins the two parts. The terminal can echo input during startup.
        entry.process.write(` 'echo' 'sessionhub-'${token}\r`);
      } catch {
        finish(false);
      }
    });
  }

  /**
   * Resolves once the terminal prints its first output, or after the timeout. A shell with a
   * state file must show its first prompt: Windows itself prints to a new terminal.
   */
  async waitForOutput(id: string, timeoutMs: number): Promise<void> {
    const stateFile = this.running.get(id)?.stateFile;
    if (stateFile) {
      const end = Date.now() + timeoutMs;
      while (readShellState(stateFile) !== 'idle' && this.isAlive(id) && Date.now() < end)
        await delay(25);
      return;
    }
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

/** The terminals that closed on Windows, where a second close of one is not safe. */
const closed = new WeakSet<pty.IPty>();
/** The time that Windows gives the programs of a closed terminal to end is 5 seconds. */
const PROGRAMS_END_MS = 6000;
/** The time that the programs of all terminals get to end when the daemon stops on Windows. */
const STOP_MS = 2000;
/**
 * The time after that to end the rest. A program that never ran ends only after one second,
 * and others can start until then.
 */
const END_MS = 1500;
/** The programs of the terminals that closed less than PROGRAMS_END_MS ago on Windows. */
const closing = new Set<WindowsTerminalPrograms>();

/**
 * Signals the shell of a terminal. Windows has no signals: there, both close the terminal,
 * and SIGKILL also ends its programs at once.
 */
function signal(
  { process: terminal, programs, started, supervised }: Running,
  name: 'SIGHUP' | 'SIGKILL',
): void {
  try {
    if (checksShellStart() && (!started || currentStart(terminal.pid) !== started)) return;
    if (process.platform !== 'win32')
      return terminal.kill(supervised && name === 'SIGKILL' ? 'SIGUSR1' : name);
    if (!closed.has(terminal)) {
      closed.add(terminal);
      terminal.kill();
      // A program that starts while the terminal closes is not told, and runs on without it.
      if (programs) {
        closing.add(programs);
        setTimeout(() => finishClosing(programs), PROGRAMS_END_MS).unref();
      }
    }
    if (name === 'SIGKILL') endPrograms(programs);
  } catch {
    // The process already ended.
  }
}

function programsOfNewest(variable: string): WindowsTerminalPrograms | null {
  try {
    return windowsTerminalPrograms(variable);
  } catch (error) {
    process.stderr.write(`could not find a terminal: ${(error as Error).message}\n`);
    return null;
  }
}

function finishClosing(programs: WindowsTerminalPrograms): void {
  if (!closing.delete(programs)) return;
  endPrograms(programs);
  programs.close();
}

function hasPrograms(programs: WindowsTerminalPrograms): boolean {
  try {
    return programs.remain();
  } catch {
    return false;
  }
}

function endPrograms(programs: WindowsTerminalPrograms | null): void {
  try {
    programs?.end();
  } catch (error) {
    process.stderr.write(`could not end the programs: ${(error as Error).message}\n`);
  }
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref());
