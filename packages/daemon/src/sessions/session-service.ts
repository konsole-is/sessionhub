import { randomUUID } from 'node:crypto';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute, resolve } from 'node:path';
import type {
  Config,
  CreateSessionParams,
  RestartStatus,
  Session,
  Terminal,
} from '@sessionhub/protocol';
import { RpcError } from '@sessionhub/protocol';
import { shellQuote } from '@sessionhub/protocol/node';
import { expandHome, fillTemplate } from '../config.ts';
import { changesChanged, type Notifier } from '../notifier.ts';
import type { TerminalHost } from '../pty/terminal-host.ts';
import type { SessionRecord, Store, TerminalRecord } from '../store/store.ts';
import { childEnv, spawnDetached } from './child-process.ts';
import { ANY_CONTROL_CHARACTER, toSubmittedInput } from './terminal-input.ts';

export interface SessionServiceOptions {
  store: Store;
  host: TerminalHost;
  notifier: Notifier;
  config: () => Config;
  env?: NodeJS.ProcessEnv;
}

/** The largest start prompt, in bytes. Linux refuses a larger variable at exec. */
const PROMPT_LIMIT_BYTES = 100 * 1024;

/** Throws when text holds a control character, a line feed or a tab included. */
function rejectControlCharacters(text: string, what: string): void {
  if (ANY_CONTROL_CHARACTER.test(text))
    throw new RpcError(`the ${what} must not hold control characters`, 'invalid');
}

/**
 * Throws for a start prompt that the agent command can read as an option or a
 * subcommand, or that is too large to start the agent.
 */
function rejectUnsafePrompt(prompt: string): void {
  if (prompt.includes('\0')) throw new RpcError('the prompt must not hold NUL', 'invalid');
  if (Buffer.byteLength(prompt) > PROMPT_LIMIT_BYTES)
    throw new RpcError(`the prompt must not be larger than ${PROMPT_LIMIT_BYTES} bytes`, 'invalid');
  // Not every agent accepts `--` before its prompt, so a prompt that an agent can
  // read as an option, such as --settings=<file>, is refused.
  if (prompt.startsWith('-')) throw new RpcError('the prompt must not start with "-"', 'invalid');
  // A word such as "logout" or "update" is a subcommand of the agent.
  if (/^[a-z][a-z0-9-]*$/.test(prompt))
    throw new RpcError(
      'the prompt must be a full sentence: a single lowercase word can run a subcommand of the agent',
      'invalid',
    );
}

const TERMINAL_EXIT_MS = 2000;

/** Shows only the fields of a session record that clients use. */
export function publicSession(record: SessionRecord): Session {
  const { ancestors: _ancestors, ...session } = record;
  return session;
}

/** Starts, stops and reopens sessions, and runs their terminals. */
export class SessionService {
  private readonly store: Store;
  private readonly host: TerminalHost;
  private readonly notifier: Notifier;
  private readonly config: () => Config;
  private readonly env: NodeJS.ProcessEnv;
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly archiving = new Set<string>();

  constructor(options: SessionServiceOptions) {
    this.store = options.store;
    this.host = options.host;
    this.notifier = options.notifier;
    this.config = options.config;
    this.env = options.env ?? process.env;
    this.host.on('exit', (terminalId) => this.onTerminalExit(terminalId));
  }

  list(): Session[] {
    return this.store.listSessions().map(publicSession);
  }

  get(sessionId: string): SessionRecord {
    const session = this.store.getSession(sessionId);
    if (!session) throw new RpcError(`no session ${sessionId}`, 'not_found');
    return session;
  }

  async create(params: CreateSessionParams): Promise<Session> {
    rejectControlCharacters(params.cwd, 'folder');
    const title = params.title?.trim();
    if (title) rejectControlCharacters(title, 'title');
    if (params.prompt !== undefined) rejectUnsafePrompt(params.prompt);
    const cwd = this.absoluteFolder(params.cwd, params.parentId);
    const agent = params.agent ?? this.config().defaultAgent;
    const agentConfig = this.agentConfig(agent);
    if (!agentConfig) throw new RpcError(`no agent named ${agent} in the configuration`, 'invalid');
    const now = Date.now();
    const record: SessionRecord = {
      id: randomUUID(),
      title: title || basename(cwd),
      cwd,
      agent,
      state: 'starting',
      outside: false,
      parentId: params.parentId ?? null,
      agentSessionId: null,
      configDir: null,
      transcriptPath: null,
      attention: null,
      needsReopen: false,
      hooksSeen: false,
      workspaces: [],
      ancestors: [],
      createdAt: now,
      updatedAt: now,
      endedAt: null,
    };
    this.store.insertSession(record);
    if (record.parentId)
      this.store.addActivity(record.parentId, `Started session "${record.title}"`);
    this.store.addActivity(record.id, `Started ${agent} in ${cwd}`);
    // The shell expands the variable, so no character of the prompt reaches the
    // shell's line editor or its history.
    const command = params.prompt
      ? `${agentConfig.command} "$SESSIONHUB_PROMPT"`
      : agentConfig.command;
    await this.startAgentTerminal(
      record,
      command,
      params.prompt ? { SESSIONHUB_PROMPT: params.prompt } : {},
    );
    this.notifier.changed('sessions');
    return publicSession(this.get(record.id));
  }

  rename(sessionId: string, title: string): void {
    const trimmed = title.trim();
    rejectControlCharacters(trimmed, 'title');
    this.get(sessionId);
    this.store.updateSession(sessionId, { title: trimmed || 'Untitled' });
    this.notifier.changed('sessions');
  }

  /**
   * Resolves once every terminal of the session has exited or has been sent SIGKILL.
   * A stop, reopen or archive of a session starts after the earlier one of that
   * session finished.
   */
  stop(sessionId: string): Promise<void> {
    return this.inTurn(sessionId, () => this.stopNow(sessionId));
  }

  private async stopNow(sessionId: string): Promise<void> {
    const session = this.get(sessionId);
    const terminals = this.store.terminalsOf(sessionId);
    for (const terminal of terminals) this.host.kill(terminal.id);
    if (session.state !== 'ended' && session.state !== 'archived') {
      this.store.updateSession(sessionId, {
        state: 'ended',
        endedAt: Date.now(),
        attention: null,
        needsReopen: false,
      });
      this.store.addActivity(sessionId, 'Stopped', 'done');
    }
    this.notifier.changed('sessions');
    await Promise.all(
      terminals.map((terminal) => this.host.waitForExit(terminal.id, TERMINAL_EXIT_MS)),
    );
  }

  async archive(sessionId: string): Promise<void> {
    const ids = [sessionId, ...this.store.descendantsOf(sessionId).map((child) => child.id)];
    for (const id of ids) this.archiving.add(id);
    try {
      await Promise.all(
        ids.map((id) =>
          this.inTurn(id, async () => {
            await this.stopNow(id);
            this.store.updateSession(id, { state: 'archived', needsReopen: false });
          }),
        ),
      );
    } finally {
      for (const id of ids) this.archiving.delete(id);
    }
    this.notifier.changed('sessions');
  }

  /** Runs work after the earlier stop, reopen or archive of the session settled. */
  private inTurn<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(sessionId) ?? Promise.resolve();
    const result = previous.then(work, work);
    const settled = result.then(
      () => {},
      () => {},
    );
    this.queues.set(sessionId, settled);
    void settled.then(() => {
      if (this.queues.get(sessionId) === settled) this.queues.delete(sessionId);
    });
    return result;
  }

  /**
   * Starts the agent again with its resume command, and reopens the shell tabs empty.
   * Throws while the session is being archived.
   */
  async reopen(sessionId: string): Promise<Session> {
    if (this.archiving.has(sessionId))
      throw new RpcError('the session is being archived', 'invalid');
    return this.inTurn(sessionId, () => this.reopenNow(sessionId));
  }

  private async reopenNow(sessionId: string): Promise<Session> {
    const session = this.get(sessionId);
    if (session.state === 'archived') throw new RpcError('the session is archived', 'invalid');
    const agentConfig = this.agentConfig(session.agent);
    const agentSessionId = session.agentSessionId;
    const resume =
      agentSessionId && agentConfig?.resume
        ? // Quotes that the owner put around {id} would quote the quoted id a second time.
          agentConfig.resume.replaceAll(/(["']?)\{id\}\1/g, () => shellQuote(agentSessionId))
        : (agentConfig?.command ?? session.agent);
    const terminals = this.store.terminalsOf(sessionId);
    const agentTerminal = terminals.find((terminal) => terminal.kind === 'agent');
    if (!agentTerminal || !this.host.isAlive(agentTerminal.id)) {
      if (agentTerminal) this.store.deleteTerminal(agentTerminal.id);
      this.store.updateSession(sessionId, {
        outside: false,
        state: 'starting',
        needsReopen: false,
        endedAt: null,
      });
      await this.startAgentTerminal(this.get(sessionId), resume);
    }
    for (const terminal of terminals) {
      if (terminal.kind === 'shell' && !this.host.isAlive(terminal.id)) this.spawnShell(terminal);
    }
    this.store.updateSession(sessionId, { needsReopen: false });
    this.store.addActivity(sessionId, 'Reopened');
    this.notifier.changed('sessions');
    this.notifier.changed('terminals', sessionId);
    return publicSession(this.get(sessionId));
  }

  async reopenAll(): Promise<number> {
    const waiting = this.store.listSessions().filter((session) => session.needsReopen);
    for (const session of waiting) await this.reopen(session.id);
    return waiting.length;
  }

  /** Moves a session that ran outside sessionhub into a hosted terminal. */
  async takeOver(sessionId: string): Promise<Session> {
    const session = this.get(sessionId);
    if (!session.outside) throw new RpcError('this session already runs in sessionhub', 'invalid');
    if (!session.agentSessionId)
      throw new RpcError('the agent has not reported a session id yet', 'invalid');
    return this.reopen(sessionId);
  }

  terminals(sessionId: string): Terminal[] {
    return this.store.terminalsOf(sessionId).map((terminal) => ({
      ...terminal,
      alive: this.host.isAlive(terminal.id),
    }));
  }

  openShell(sessionId: string): Terminal {
    const session = this.get(sessionId);
    const count = this.store
      .terminalsOf(sessionId)
      .filter((terminal) => terminal.kind === 'shell').length;
    const record: TerminalRecord = {
      id: randomUUID(),
      sessionId,
      kind: 'shell',
      title: `Shell ${count + 1}`,
      cwd: session.cwd,
    };
    this.store.insertTerminal(record);
    this.spawnShell(record);
    this.notifier.changed('terminals', sessionId);
    return { ...record, alive: true };
  }

  closeTerminal(terminalId: string): void {
    const terminal = this.findTerminal(terminalId);
    if (terminal.kind === 'agent')
      throw new RpcError('stop the session to close its agent terminal', 'invalid');
    this.host.kill(terminalId);
    this.store.deleteTerminal(terminalId);
    this.notifier.changed('terminals', terminal.sessionId);
  }

  async openExternal(sessionId: string): Promise<void> {
    const session = this.get(sessionId);
    const [command, ...args] = fillTemplate(this.config().externalTerminal, { dir: session.cwd });
    if (!command) throw new RpcError('the external terminal command is empty', 'invalid');
    await spawnDetached(command, args, session.cwd, this.env);
  }

  agentTerminal(sessionId: string): TerminalRecord | null {
    return this.store.terminalsOf(sessionId).find((terminal) => terminal.kind === 'agent') ?? null;
  }

  /** True when the session's agent terminal is alive, so that typed text reaches the agent. */
  agentRunning(sessionId: string): boolean {
    const terminal = this.agentTerminal(sessionId);
    return terminal !== null && this.host.isAlive(terminal.id);
  }

  /** Types a message into the agent's input box. Returns false when the session has no live terminal. */
  sendToAgent(sessionId: string, text: string): boolean {
    const terminal = this.agentTerminal(sessionId);
    if (!terminal || !this.host.isAlive(terminal.id)) return false;
    this.host.write(terminal.id, toSubmittedInput(text));
    return true;
  }

  /**
   * Answers a permission prompt with keystrokes, but only when the recent output shows
   * the prompt and, for a session that reports through hooks, while it waits for the
   * owner. An answer typed after the prompt closed would go into the input box. For a
   * known session, returns false when it typed nothing. A session that reports through
   * hooks counts as working after Allow and as idle after Deny, so a second answer is
   * refused.
   */
  answerPermission(sessionId: string, allow: boolean): boolean {
    const session = this.get(sessionId);
    if (session.hooksSeen && session.state !== 'needs_you') return false;
    const terminal = this.agentTerminal(sessionId);
    if (!terminal || !this.host.isAlive(terminal.id)) return false;
    const screen = this.host.screenTail(terminal.id, 25);
    if (!/Do you want to|Would you like to/i.test(screen)) return false;
    if (!/^[\s│]*(?:❯\s*)?1\.\s+Yes/m.test(screen)) return false;
    this.host.write(terminal.id, allow ? '1' : '\x1b');
    // The erased dialog stays in the scrollback, so the screen check alone would
    // answer it again.
    if (session.hooksSeen) {
      this.store.updateSession(sessionId, { state: allow ? 'working' : 'idle', attention: null });
      this.notifier.changed('sessions');
    }
    return true;
  }

  restartStatus(): RestartStatus {
    const sessions = this.store
      .listSessions()
      .filter((session) => !session.outside)
      .map(publicSession);
    const live = sessions.filter((session) =>
      ['starting', 'working', 'needs_you', 'idle'].includes(session.state),
    );
    const midTurn = live.filter(
      (session) => session.state === 'working' || session.state === 'needs_you',
    );
    return {
      safe: midTurn.length === 0,
      midTurn,
      live,
      needsReopen: sessions.filter((session) => session.needsReopen),
    };
  }

  /**
   * Runs once when the daemon starts. Terminals do not survive the daemon, so every
   * hosted session that was live must be reopened.
   */
  recoverAfterStart(): void {
    for (const session of this.store.listSessions()) {
      if (session.outside || session.state === 'ended' || session.state === 'archived') continue;
      this.store.updateSession(session.id, { needsReopen: true, state: 'idle', attention: null });
    }
  }

  private findTerminal(terminalId: string): TerminalRecord {
    const terminal = this.store.getTerminal(terminalId);
    if (!terminal) throw new RpcError(`no terminal ${terminalId}`, 'not_found');
    return terminal;
  }

  /**
   * Gives the real path of a folder. A relative path of a session that another session
   * starts is relative to the folder of that session; any other path must be absolute.
   */
  private absoluteFolder(path: string, parentId: string | null | undefined): string {
    let folder = expandHome(path);
    if (!isAbsolute(folder)) {
      if (!parentId) throw new RpcError(`the folder ${path} is not an absolute path`, 'invalid');
      folder = resolve(this.get(parentId).cwd, folder);
    }
    if (!existsSync(folder) || !statSync(folder).isDirectory())
      throw new RpcError(`${folder} is not a folder`, 'invalid');
    return realpathSync(folder);
  }

  private agentConfig(agent: string): Config['agents'][string] | undefined {
    const agents = this.config().agents;
    return Object.hasOwn(agents, agent) ? agents[agent] : undefined;
  }

  private shellCommand(): { shell: string; args: string[] } {
    return { shell: this.env.SHELL || '/bin/bash', args: ['-i'] };
  }

  private terminalEnv(sessionId: string): Record<string, string> {
    return {
      ...childEnv(this.env),
      SESSIONHUB_SESSION: sessionId,
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
    };
  }

  private async startAgentTerminal(
    session: SessionRecord,
    command: string,
    extraEnv: Record<string, string> = {},
  ): Promise<void> {
    const record: TerminalRecord = {
      id: randomUUID(),
      sessionId: session.id,
      kind: 'agent',
      title: session.agent,
      cwd: session.cwd,
    };
    this.store.insertTerminal(record);
    const { shell, args } = this.shellCommand();
    this.host.spawn({
      id: record.id,
      shell,
      args,
      cwd: session.cwd,
      env: { ...this.terminalEnv(session.id), ...extraEnv },
    });
    // Typing the command into the user's own shell applies the shell profile,
    // direnv and shell functions that choose the agent's configuration.
    await this.host.waitForOutput(record.id, 3000);
    this.host.write(record.id, command + '\r');
    this.notifier.changed('terminals', session.id);
    // A running agent takes replies to review threads, which changes their firstReply.
    changesChanged(this.notifier, this.store, session.id);
  }

  private spawnShell(record: TerminalRecord): void {
    const { shell, args } = this.shellCommand();
    this.host.spawn({
      id: record.id,
      shell,
      args,
      cwd: record.cwd,
      env: this.terminalEnv(record.sessionId),
    });
  }

  private onTerminalExit(terminalId: string): void {
    let terminal: TerminalRecord;
    try {
      terminal = this.findTerminal(terminalId);
    } catch {
      return;
    }
    if (terminal.kind === 'agent') {
      const session = this.store.getSession(terminal.sessionId);
      if (session && session.state !== 'archived' && session.state !== 'ended') {
        this.store.updateSession(session.id, {
          state: 'ended',
          endedAt: Date.now(),
          attention: null,
        });
        this.store.addActivity(session.id, 'Ended', 'done');
      }
      this.notifier.changed('sessions');
      changesChanged(this.notifier, this.store, terminal.sessionId);
    }
    this.notifier.changed('terminals', terminal.sessionId);
  }
}
