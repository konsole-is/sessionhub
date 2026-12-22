import { hookEnv } from '../worktrees/hooks.ts';
import { randomUUID } from 'node:crypto';
import { existsSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type {
  Config,
  CreatedWorktree,
  CreateSessionParams,
  HookEventParams,
  RestartStatus,
  Session,
  Terminal,
  TerminalHistory,
} from '@sessionhub/protocol';
import {
  agentInstructionsText,
  addAgentArguments,
  claudeCommand,
  codexCommand,
  RpcError,
  resolveWorktreeSettings,
  WAIT_MS,
} from '@sessionhub/protocol';
import { shellQuote, type CliCommand } from '@sessionhub/protocol/node';
import { codexLaunchPrompt } from '../agents/codex-events.ts';
import { terminalHistoryOf } from '../agents/terminal-history.ts';
import type { AgentLaunch } from '../agents/inbox-of.ts';
import { instructionsFor, isDirectClaude } from '../agents/launch-instructions.ts';
import { PROJECT_LAUNCH_RULE } from '../agents/project-skill.ts';
import { checkedModel, modelArgs, modelTemplate } from '../agents/model-args.ts';
import { removeAllCiLogs } from '../review/ci-logs.ts';
import { expandHome, fillTemplate, literalFolder } from '../config.ts';
import { gitEntryAbove, isSeparateMainCheckout, repository, unpinCommits } from '../git/git.ts';
import { reviewRefs } from '../review-sessions/pinned-diff.ts';
import {
  changesChanged,
  overviewChanged,
  terminalsChanged,
  worktreesChanged,
  type Notifier,
} from '../notifier.ts';
import { makePrivateDir } from '../private-dir.ts';
import {
  readProcesses,
  runsBackgroundCommands,
  type ProcessRow,
} from '../pty/background-commands.ts';
import type { ProjectService } from '../projects/project-service.ts';
import { findGitBash } from '../pty/git-bash.ts';
import { ProcessFamily, trackSessionPrograms } from '../pty/session-programs.ts';
import { excludePrompt, shellStateFiles } from '../pty/shell-state.ts';
import type { SpawnOptions, TerminalHost } from '../pty/terminal-host.ts';
import type { SessionRecord, Store, TerminalRecord } from '../store/store.ts';
import { childEnv, spawnDetached } from './child-process.ts';
import { RepositoryNames } from './repository-names.ts';
import { ANY_CONTROL_CHARACTER, SUBMIT, toInputText } from './terminal-input.ts';
import { DraftTracker } from './draft-tracker.ts';
import { takesInput } from '../review/takes-input.ts';
import type { AgentInbox } from '../agents/agent-inbox.ts';
import {
  prepareMcpLaunch,
  removeOldMcpLaunches,
  type HostedLaunch,
  type McpLaunch,
} from '../agents/mcp-launch.ts';
import { codexLaunchArgs } from '../agents/codex-launch.ts';
import { labelled, messageRule, type MessageLabel } from '../agents/message-label.ts';
import {
  createSessionWorktree,
  rollBackSessionWorktree,
  sessionMarker,
  writeSessionMarker,
} from '../worktrees/session-worktree.ts';
import { isHeldOpen, processFolders, sessionUsesFolder } from '../worktrees/folders-in-use.ts';
import { removeUnusedWorktree } from '../worktrees/remove-unused.ts';
import { isWithin, realPath, realPathOrSame } from '../fs/folders.ts';

export interface SessionServiceOptions {
  recordPermissionAnswer?: (
    session: SessionRecord,
    allow: boolean,
  ) => { state: 'needs_you' | 'working' | 'idle'; attention: string | null };
  store: Store;
  host: TerminalHost;
  notifier: Notifier;
  config: () => Config;
  env?: NodeJS.ProcessEnv;
  /** Lists the processes of the machine. Tests replace it. */
  readProcesses?: () => Promise<ProcessRow[]>;
  /**
   * sessionhub's git hooks folder (installGitHooks). Agent terminals use it as
   * core.hooksPath, so that a worktree that the agent makes names its session.
   */
  gitHooksDir?: string;
  /**
   * The folder of the files that hand each agent session its instructions. Without it, no
   * agent gets instructions.
   */
  instructionsDir?: string;
  /** The folder of the files where the shells on Windows write their state. Default a temporary one. */
  shellStateDir?: string;
  /** The command that runs sessionhub, as the install registers it with each agent. */
  cliCommand?: CliCommand;
  mcpUrl?: () => string | undefined;
  /**
   * Takes the first snapshot of the main checkout of a session that starts in a new
   * session worktree. The agent starts when the promise settles.
   */
  seeMainCheckout?: (session: SessionRecord) => Promise<void>;
  /** Drops the watch of the main checkout of an archived session. */
  forgetMainCheckout?: (sessionId: string) => void;
  /** Lists the current folder of each process, or rejects. Tests replace it. */
  processFolders?: () => Promise<string[]>;
  /** Adds the worktrees that a marker gives to the session to its declared folders. */
  claimWorktrees?: (session: SessionRecord) => Promise<void>;
  /**
   * Deletes the refs that pin the commits of the review of an archived review session, in
   * order with the other changes of the review. Without it, the archive deletes them at once.
   */
  unpinReview?: (sessionId: string) => Promise<void>;
}

/**
 * How long a stop of the daemon waits for the starts that place their session. A start
 * fetches for at most 10 seconds before it creates the worktree.
 */
const SETTLE_STARTS_MS = 15_000;

/** How long one list of processes answers restart checks. Reading /proc costs milliseconds. */
const PROCESSES_FRESH_MS = 2000;

/** The largest start prompt, in bytes. Linux refuses a larger variable at exec. */
export const PROMPT_LIMIT_BYTES = 100 * 1024;

/** Throws when text holds a control character, a line feed or a tab included. */
function rejectControlCharacters(text: string, what: string): void {
  if (ANY_CONTROL_CHARACTER.test(text))
    throw new RpcError(`the ${what} must not hold control characters`, 'invalid');
}

/**
 * Throws for a start prompt that the agent command can read as an option or a
 * subcommand, or that is too large to start the agent. `afterOptions` is true when the
 * agent's prompt template puts the prompt after `--`.
 */
function rejectUnsafePrompt(prompt: string, afterOptions: boolean): void {
  if (prompt.includes('\0')) throw new RpcError('the prompt must not hold NUL', 'invalid');
  if (Buffer.byteLength(prompt) > PROMPT_LIMIT_BYTES)
    throw new RpcError(`the prompt must not be larger than ${PROMPT_LIMIT_BYTES} bytes`, 'invalid');
  // Not every agent accepts `--` before its prompt, so a prompt that an agent can
  // read as an option, such as --settings=<file>, is refused.
  if (!afterOptions && prompt.startsWith('-'))
    throw new RpcError('the prompt must not start with "-"', 'invalid');
  // A word such as "logout" or "update" is a subcommand of the agent.
  if (/^[a-z][a-z0-9-]*$/.test(prompt))
    throw new RpcError(
      'the prompt must be a full sentence: a single lowercase word can run a subcommand of the agent',
      'invalid',
    );
}

const TERMINAL_EXIT_MS = 2000;

/** Windows gives a program 5 seconds to end after its terminal closed. */
const PROGRAM_EXIT_MS = 5000;

/** The most levels of sessions that agents can start below a session that the owner started. */
export const MAX_NESTING = 3;
/** The most child sessions of one session that run at the same time. */
export const MAX_LIVE_CHILDREN = 10;

/** The name of a program without its folder, and without the `-` of a login shell. */
function programName(path: string): string {
  return basename(path).replace(/^-/, '');
}

/** Shows only the fields of a session record that clients use. */
export function publicSession(record: SessionRecord): Session {
  const {
    ancestors: _ancestors,
    titleBy: _titleBy,
    createdWorktree: _createdWorktree,
    ...session
  } = record;
  return session;
}

/** Options of a session start that only the daemon gives, not a client. */
export interface InternalCreateOptions {
  /** The commit at which the new session worktree starts, in place of the default branch. */
  worktreeAt?: string;
  /**
   * The session worktree holds code that the owner does not trust, so no agent trusts the
   * folder. Use it with `alwaysWorktree`.
   */
  untrustedCode?: boolean;
  /**
   * Starts the session in a new session worktree, whatever the settings of the repository
   * say. The start fails with `worktree_failed` for a folder that is not in a main checkout.
   */
  alwaysWorktree?: boolean;
  /**
   * Runs after the session is stored and before its agent starts, unless the session is
   * archived by then. An archive of the session waits for it. When it rejects, the session
   * is archived and the start rejects with its error.
   */
  beforeLaunch?: (session: SessionRecord) => Promise<void>;
}

export interface SendOptions {
  label: MessageLabel;
  /** Tells, just before each try to send the message, if it still has to go out. */
  ready?: () => boolean;
  canSubmit?: () => boolean;
}

/** How long sendToAgent waits after the text before it presses Enter, and after the Enter. */
export const SUBMIT_DELAY_MS = 300;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref());

type StopScan = 'closing' | 'skipped' | 'failed';

/** Starts, stops and reopens sessions, and runs their terminals. */
export class SessionService {
  private loggedUnreadableGroups = false;
  /** The message that each agent terminal types now, by terminal id. */
  private readonly typing = new Map<string, Promise<void>>();
  /** The last message that waits to go out to each agent terminal, by terminal id. */
  private readonly messages = new Map<string, Promise<boolean>>();
  /** Where the agent in each agent terminal takes messages, by terminal id. */
  private readonly inboxes = new Map<string, AgentInbox>();
  private readonly drafts = new DraftTracker();
  /** The keys of the owner that wait until a message is submitted, by terminal id. */
  private readonly heldKeys = new Map<string, string[]>();
  /** What waits for the draft in each agent terminal, as the activity log names it. */
  private readonly waitsForDraft = new Map<string, Set<string>>();
  /** Wakes each message that waits, when a session changes. */
  private readonly wakes: (() => void)[] = [];
  /** The code that the agent of each session knows the messages of sessionhub by. */
  private readonly messageCodes = new Map<string, string>();
  private readonly continuations = new Map<string, { conversation: string; queued: boolean }>();
  /** How the agent of each agent terminal was started, by terminal id. */
  private readonly launches = new Map<string, AgentLaunch>();
  /** How to move through the history of the agent in each agent terminal, by terminal id. */
  private readonly histories = new Map<string, TerminalHistory>();
  private readonly repositories: RepositoryNames;
  private readonly recordPermissionAnswer: NonNullable<
    SessionServiceOptions['recordPermissionAnswer']
  >;
  private readonly store: Store;
  private readonly host: TerminalHost;
  private readonly notifier: Notifier;
  private readonly config: () => Config;
  private readonly env: NodeJS.ProcessEnv;
  private readonly readProcesses: () => Promise<ProcessRow[]>;
  private readonly gitHooksDir: string | null;
  private readonly seeMainCheckout: ((session: SessionRecord) => Promise<void>) | null;
  private readonly forgetMainCheckout: ((sessionId: string) => void) | null;
  private readonly instructionsDir: string | null;
  private readonly shellStateDir: string;
  private readonly cliCommand: CliCommand;
  private readonly mcpUrl: (() => string | undefined) | undefined;
  private readonly mcpCallers = new Map<string, { record: TerminalRecord; launch: McpLaunch }>();
  private processRead: { at: number; rows: Promise<ProcessRow[]> } | null = null;
  private loggedUnreadableProcesses = false;
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly archiving = new Map<string, Promise<void>>();
  private readonly closing = new Map<string, Promise<StopScan> | 'Stopped' | 'Ended'>();
  private readonly remainingPrograms = new Map<string, ProcessFamily>();
  private readonly stops = new Set<Promise<unknown>>();
  /** The number of children of each session that are starting and not yet stored. */
  private readonly startingChildren = new Map<string, number>();
  /** The starts that have not launched their agent, failed or given up yet. */
  private readonly placings = new Set<Promise<unknown>>();
  /** The starts whose session is stored and whose agent is not launched yet, by session. */
  private readonly starts = new Map<string, Promise<void>>();
  /** The last admission to each linked worktree, by its real path. */
  private readonly admissions = new Map<string, Promise<unknown>>();
  /**
   * The session worktrees that an archive checks and removes now, by real path, each with
   * the end of that work. A new session in one of them waits for that end.
   */
  private readonly cleaning = new Map<string, Promise<void>>();
  /** The folders that withFolderInUse holds now, by real path, with the number of holders. */
  private readonly reserved = new Map<string, number>();
  private readonly processFolders: () => Promise<string[]>;
  private readonly claimWorktrees: (session: SessionRecord) => Promise<void>;
  private readonly unpinReviewOf: ((sessionId: string) => Promise<void>) | null;
  /** True once the daemon stops. The agents that it kills then do not end their sessions. */
  private stopping = false;
  /** Set by `setProjects`: the daemon builds the projects after the sessions. */
  private projects: ProjectService | null = null;
  /** Aborts at beginStop, to stop the creation of session worktrees. */
  private readonly stopSignal = new AbortController();

  constructor(options: SessionServiceOptions) {
    this.recordPermissionAnswer =
      options.recordPermissionAnswer ??
      ((_, allow) => ({ state: allow ? 'working' : 'idle', attention: null }));
    this.store = options.store;
    this.host = options.host;
    this.notifier = options.notifier;
    this.notifier.on('changed', ({ topic }) => {
      if (topic === 'sessions') for (const wake of this.wakes.splice(0)) wake();
    });
    this.config = options.config;
    this.env = options.env ?? process.env;
    this.readProcesses = options.readProcesses ?? readProcesses;
    this.gitHooksDir = options.gitHooksDir ?? null;
    this.seeMainCheckout = options.seeMainCheckout ?? null;
    this.forgetMainCheckout = options.forgetMainCheckout ?? null;
    this.processFolders = options.processFolders ?? processFolders;
    this.claimWorktrees = options.claimWorktrees ?? (async () => {});
    this.unpinReviewOf = options.unpinReview ?? null;
    this.instructionsDir = options.instructionsDir ?? null;
    this.shellStateDir =
      options.shellStateDir ?? join(tmpdir(), `sessionhub-shells-${process.pid}`);
    this.mcpUrl = options.mcpUrl;
    this.cliCommand = options.cliCommand ?? { command: 'sessionhub', args: [] };
    this.repositories = new RepositoryNames((cwd) => {
      this.notifier.changed('sessions');
      this.sawRepository(cwd);
    });
    this.host.on('exit', (terminalId) => this.onTerminalExit(terminalId));
  }

  /** Hands over the projects, which a session joins at its start and leaves at its archive. */
  setProjects(projects: ProjectService): void {
    this.projects = projects;
  }

  /** Checkout paths for the project, null outside a repository, or undefined until git answers. */
  repositoryPaths(cwd: string) {
    return this.repositories.paths(cwd);
  }

  /** Lets the next lookup of `cwd` ask git again when git found no repository there, such as before a `git init`. */
  forgetRepositoryMiss(cwd: string): void {
    this.repositories.forgetMiss(cwd);
  }

  /** Tells the overview of the session and of each session above it that its status changed. */
  statusChanged(sessionId: string): void {
    overviewChanged(this.notifier, this.store, sessionId);
  }

  /**
   * Tells the projects of the sessions in `cwd` that git found its repository. Does nothing
   * once the daemon stops, because git can answer after the store closed.
   */
  private sawRepository(cwd: string): void {
    if (!this.projects || this.stopping) return;
    for (const session of this.store.listSessions())
      if (session.cwd === cwd && session.projectId) this.projects.sawRepository(session.id);
  }

  list(): Session[] {
    return this.store.listSessions().map((record) => {
      const repository = this.repositories.get(record.cwd);
      return repository === undefined
        ? publicSession(record)
        : { ...publicSession(record), repository };
    });
  }

  get(sessionId: string): SessionRecord {
    const session = this.store.getSession(sessionId);
    if (!session) throw new RpcError(`no session ${sessionId}`, 'not_found');
    return session;
  }

  /**
   * Starts a session. `titleBy` says who chose `params.title`: the owner, unless an agent
   * started the session. Without a title, the session has the name of its folder.
   */
  async create(
    params: CreateSessionParams,
    titleBy: 'owner' | 'agent' = 'owner',
    internal: InternalCreateOptions = {},
  ): Promise<Session> {
    rejectControlCharacters(params.cwd, 'folder');
    const title = params.title?.trim();
    if (title) rejectControlCharacters(title, 'title');
    const agent = params.agent ?? this.config().defaultAgent;
    const agentConfig = this.agentConfig(agent);
    if (!agentConfig) throw new RpcError(`no agent named ${agent} in the configuration`, 'invalid');
    const model = params.model === undefined ? null : checkedModel(params.model);
    const template = modelTemplate(agent, agentConfig);
    if (model !== null) {
      if (template === undefined)
        throw new RpcError(
          `the agent ${agent} cannot take a model: its configuration has no "model" arguments, such as "--model {model}"`,
          'invalid',
        );
    }
    if (params.prompt !== undefined)
      rejectUnsafePrompt(
        params.prompt,
        /(^|\s)--\s+(["']?)\{prompt\}\2/.test(agentConfig.prompt ?? ''),
      );
    if (this.stopping) throw new RpcError('sessionhub is stopping', 'unavailable');
    for (let wait = this.cleanupOf(params); wait; wait = this.cleanupOf(params)) await wait;
    const parentId = params.parentId ?? null;
    if (parentId) this.checkParent(parentId);
    if (params.projectId !== undefined && !this.store.project(params.projectId))
      throw new RpcError(`no project ${params.projectId}`, 'not_found');
    const folder = this.absoluteFolder(params.cwd, parentId);
    if (internal.untrustedCode || this.inUntrustedCode(folder))
      this.requireIsolatedLaunch(
        agent,
        agentConfig.command,
        model ? template : undefined,
        params.prompt ? agentConfig.prompt : undefined,
      );
    const usesCodex = agent === 'codex' || this.isCodexCommand(agentConfig.command);
    let prompt = params.prompt;
    if (prompt && usesCodex) {
      // Codex can leave installed hooks pending approval until after the first prompt.
      const context = this.launchInstructions(params.projectId !== undefined, false);
      if (context) {
        prompt = codexLaunchPrompt(context, prompt);
        rejectUnsafePrompt(prompt, false);
      }
    }
    const id = randomUUID();
    // Holds a place among the parent's children while the start awaits, so that
    // starts at the same time cannot pass the limit together.
    if (parentId) this.startingChildren.set(parentId, this.startingCount(parentId) + 1);
    let placeHeld = parentId !== null;
    const releasePlace = () => {
      if (!placeHeld || !parentId) return;
      placeHeld = false;
      const count = this.startingCount(parentId) - 1;
      if (count > 0) this.startingChildren.set(parentId, count);
      else this.startingChildren.delete(parentId);
    };
    let firstSnapshot: Promise<void> | undefined;
    const placing = (async () => {
      const repo = await this.repositoryOf(folder);
      const linked = repo?.worktree ? realPath(repo.worktree) : null;
      // From the check of the linked worktree's holders until the insert, one start at a time.
      return this.inAdmission(linked, async () => {
        const placed = await this.placeSession(id, folder, repo, agent, params, internal);
        // From the last wait to the insert, nothing awaits, so a cleanup that starts later
        // sees the new session.
        await this.waitForCleanup(realPathOrSame(placed.cwd));
        const refusal = this.stopping
          ? new RpcError('sessionhub is stopping', 'unavailable')
          : parentId && (this.archiving.has(parentId) || this.get(parentId).state === 'archived')
            ? new RpcError('the parent session is archived', 'invalid')
            : params.projectId !== undefined && !this.store.project(params.projectId)
              ? new RpcError(`no project ${params.projectId}`, 'not_found')
              : !existsSync(placed.cwd)
                ? new RpcError(`${placed.cwd} is not a folder`, 'invalid')
                : null;
        if (refusal) {
          if (placed.createdWorktree)
            await rollBackSessionWorktree(realPath(repo!.main), placed.createdWorktree);
          throw refusal;
        }
        const inserted = this.insertNewSession(
          id,
          folder,
          title,
          titleBy,
          agent,
          usesCodex,
          model,
          parentId,
          placed,
        );
        if (params.projectId !== undefined) this.projects?.addSession(params.projectId, id);
        if (placed.createdWorktree) firstSnapshot = this.seeMainCheckout?.(inserted);
        releasePlace();
        return inserted;
      });
    })();
    const launch = async (record: SessionRecord): Promise<Session> => {
      await firstSnapshot;
      const { beforeLaunch } = internal;
      if (beforeLaunch) {
        try {
          await this.inTurn(record.id, async () => {
            if (this.get(record.id).state === 'archived') return;
            await beforeLaunch(this.get(record.id));
          });
        } catch (error) {
          await this.archiveNow(record.id, 'failedStart');
          throw error;
        }
      }
      let pending;
      while ((pending = this.pendingStop(record.id))) await pending;
      const now = this.get(record.id);
      // The parent can be archived, or the daemon stopped, while the start waited.
      if (!this.mayLaunch(record.id)) return publicSession(now);
      // The shell expands the variable, so no character of the prompt reaches the
      // shell's line editor or its history.
      const promptArgs = (agentConfig.prompt ?? '{prompt}').replaceAll(
        /(["']?)\{prompt\}\1/g,
        '"$SESSIONHUB_PROMPT"',
      );
      const command = this.launchCommand(
        record.id,
        agentConfig.command,
        model !== null && template !== undefined ? modelArgs(template) : '',
        prompt ? ` ${promptArgs}` : '',
      );
      await this.startAgentTerminal(now, command, {
        ...(prompt ? this.promptEnv(prompt) : {}),
        ...(model !== null ? { SESSIONHUB_MODEL: model } : {}),
      });
      this.notifier.changed('sessions');
      return publicSession(this.get(record.id));
    };
    // The start stays tracked until its agent launched, so that a stop waits for it.
    const starting = (async () => {
      let record: SessionRecord;
      try {
        record = await placing;
      } finally {
        releasePlace();
      }
      let started!: () => void;
      this.starts.set(record.id, new Promise<void>((resolve) => (started = resolve)));
      try {
        return await launch(record);
      } finally {
        this.starts.delete(record.id);
        started();
      }
    })();
    this.placings.add(starting);
    try {
      return await starting;
    } finally {
      this.placings.delete(starting);
    }
  }

  /** Stores a new session and its first lines of activity. */
  private insertNewSession(
    id: string,
    folder: string,
    title: string | undefined,
    titleBy: 'owner' | 'agent',
    agent: string,
    usesCodex: boolean,
    model: string | null,
    parentId: string | null,
    placed: { cwd: string; createdWorktree: CreatedWorktree | null; notes: string[] },
  ): SessionRecord {
    const { cwd, createdWorktree, notes } = placed;
    const now = Date.now();
    const record: SessionRecord = {
      id,
      title: title || basename(folder),
      cwd,
      agent,
      usesCodex,
      model,
      state: 'starting',
      outside: false,
      parentId,
      agentSessionId: null,
      configDir: this.codexHome(agent),
      transcriptPath: null,
      attention: null,
      needsReopen: false,
      hooksSeen: false,
      workspaces: [],
      ancestors: [],
      titleBy: title ? titleBy : 'folder',
      createdWorktree,
      createdAt: now,
      updatedAt: now,
      endedAt: null,
    };
    this.store.insertSession(record);
    if (record.parentId)
      this.store.addActivity(record.parentId, `Started session "${record.title}"`);
    for (const note of notes) this.store.addActivity(record.id, note);
    this.store.addActivity(
      record.id,
      model ? `Started ${agent} with the model ${model} in ${cwd}` : `Started ${agent} in ${cwd}`,
    );
    return record;
  }

  /** The children of the session `parentId` that are starting and not yet stored. */
  private startingCount(parentId: string): number {
    return this.startingChildren.get(parentId) ?? 0;
  }

  /**
   * Runs `work` after the earlier admissions to the linked worktree `worktree` settle. A
   * null `worktree` runs it at once.
   */
  private async inAdmission<T>(worktree: string | null, work: () => Promise<T>): Promise<T> {
    if (worktree === null) return work();
    const before = this.admissions.get(worktree) ?? Promise.resolve();
    const run = before.then(work, work);
    this.admissions.set(worktree, run);
    try {
      return await run;
    } finally {
      if (this.admissions.get(worktree) === run) this.admissions.delete(worktree);
    }
  }

  rename(sessionId: string, title: string): void {
    const trimmed = title.trim();
    rejectControlCharacters(trimmed, 'title');
    this.get(sessionId);
    this.store.updateSession(sessionId, { title: trimmed || 'Untitled', titleBy: 'owner' });
    this.notifier.changed('sessions');
  }

  /**
   * Gives the session the title that its agent chose, unless the owner named the session.
   * Returns whether the title changed.
   */
  nameByAgent(sessionId: string, title: string): boolean {
    const trimmed = title.trim();
    rejectControlCharacters(trimmed, 'title');
    if (!trimmed) throw new RpcError('the title is empty', 'invalid');
    const session = this.get(sessionId);
    if (session.titleBy === 'owner') return false;
    this.store.updateSession(sessionId, { title: trimmed, titleBy: 'agent' });
    if (session.title !== trimmed)
      this.store.addActivity(sessionId, `Named the session "${trimmed}"`);
    this.notifier.changed('sessions');
    return true;
  }

  /**
   * Stops the terminals and their background programs before it marks the session ended.
   * A stop, reopen or archive of a session starts after the earlier one of that
   * session finished.
   */
  async stop(sessionId: string): Promise<void> {
    await this.queueStop(sessionId, () => this.stopNow(sessionId));
  }

  private queueStop<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
    return this.trackStop(() => this.inTurn(sessionId, work));
  }

  private async trackStop<T>(work: () => Promise<T>): Promise<T> {
    if (this.stopping) throw new RpcError('sessionhub is stopping', 'unavailable');
    const stop = work();
    this.stops.add(stop);
    try {
      return await stop;
    } finally {
      this.stops.delete(stop);
    }
  }

  /** After beginStop, wait for accepted stops before closing the terminals and the store. */
  async settleStops(): Promise<void> {
    await Promise.allSettled(this.stops);
  }

  /** After beginStop, wait for cleanup to succeed and leave live sessions eligible to resume. */
  async shutdownTerminals(): Promise<void> {
    await this.settleStops();
    // Closing a terminal can discard its shell identity before a failed scan retries.
    const remaining = Array.from(this.remainingPrograms, ([id, family]) => {
      const shells = this.shellIdentities(this.store.terminalsOf(id));
      return { id, family, scan: () => trackSessionPrograms(id, shells, family) };
    });
    const scans = await Promise.allSettled(remaining.map(({ scan }) => scan()));
    await this.host.killAll();
    await Promise.all(
      remaining.map(async ({ id, scan }, index) => {
        const initial = scans[index]!;
        // A replacement daemon cannot recover the Windows job or macOS process identities.
        const retry = async () => {
          let delay = 1000;
          for (;;) {
            try {
              const stop = await scan();
              await stop();
              return;
            } catch (error) {
              process.stderr.write(
                `could not stop programs for ${id}: ${String(error)}. Retrying in ${delay / 1000}s.\n`,
              );
              await pause(delay);
              delay = Math.min(delay * 2, 30_000);
            }
          }
        };
        if (initial.status === 'fulfilled') await initial.value().catch(retry);
        else await retry();
      }),
    );
    for (const { family } of remaining) family.close();
  }

  private shellIdentities(terminals: TerminalRecord[]) {
    return terminals.map(({ id }) => this.host.shellIdentity(id)).filter((shell) => shell !== null);
  }

  private family(sessionId: string): ProcessFamily {
    let family = this.remainingPrograms.get(sessionId);
    if (!family) {
      family = new ProcessFamily();
      this.remainingPrograms.set(sessionId, family);
    }
    return family;
  }

  private async stopNow(
    sessionId: string,
    reason: 'Stopped' | 'Ended' = 'Stopped',
    eligible?: (session: SessionRecord) => boolean,
  ): Promise<boolean> {
    let session = this.get(sessionId);
    if (eligible && !eligible(session)) return false;
    const terminals = this.store.terminalsOf(sessionId);
    const programs = this.family(sessionId);
    const scanned = Promise.withResolvers<StopScan>();
    this.closing.set(sessionId, scanned.promise);
    try {
      const stopPrograms = await trackSessionPrograms(
        sessionId,
        this.shellIdentities(terminals),
        programs,
      );
      session = this.get(sessionId);
      if (eligible && !eligible(session)) {
        scanned.resolve('skipped');
        return false;
      }
      this.closing.set(sessionId, reason);
      scanned.resolve('closing');
      for (const terminal of terminals) this.host.kill(terminal.id);
      await Promise.all(
        terminals.map((terminal) => this.host.waitForExit(terminal.id, TERMINAL_EXIT_MS)),
      );
      await stopPrograms();
      if (terminals.some((terminal) => this.host.isAlive(terminal.id)))
        throw new RpcError(
          'A terminal is still running. Try stopping the session again.',
          'unavailable',
        );
      programs.close();
      this.remainingPrograms.delete(sessionId);
    } catch (error) {
      programs.failed = true;
      scanned.resolve('failed');
      throw error;
    } finally {
      this.closing.delete(sessionId);
    }
    if (session.state !== 'ended' && session.state !== 'archived') {
      this.store.updateSession(sessionId, {
        state: 'ended',
        endedAt: Date.now(),
        attention: null,
        needsReopen: false,
      });
      this.projects?.discussionEnded(sessionId, true);
      this.store.addActivity(sessionId, reason, 'done');
    }
    // A stop moves a done session from the Done group to Ended, and keeps its report.
    const { done } = session;
    if (reason === 'Stopped' && done && done.clearedAt === null && session.state !== 'archived')
      this.store.updateSession(sessionId, { done: { ...done, clearedAt: Date.now() } });
    this.notifier.changed('sessions');
    return true;
  }

  isStopping(sessionId: string): boolean {
    return this.stopReason(sessionId) !== undefined;
  }

  hasFailedStop(sessionId: string): boolean {
    return this.remainingPrograms.get(sessionId)?.failed ?? false;
  }

  stopReason(sessionId: string): 'Stopped' | 'Ended' | undefined {
    const phase = this.closing.get(sessionId);
    return typeof phase === 'string' ? phase : undefined;
  }

  stopScan(sessionId: string): Promise<StopScan> | undefined {
    const scan = this.closing.get(sessionId);
    return typeof scan === 'string' ? undefined : scan;
  }

  /**
   * Stops and archives the session and sessions below it. With 'archive' for running, those
   * are all the sessions below it. With 'keep', they are the ended ones only: a session below
   * that still runs is not changed, and its activity names the parent that was archived.
   */
  archive(sessionId: string, running: 'keep' | 'archive'): Promise<void> {
    return this.trackStop(() => this.archiveNow(sessionId, running));
  }

  private async archiveNow(
    sessionId: string,
    running: 'keep' | 'archive' | 'failedStart',
  ): Promise<void> {
    const ids = [sessionId, ...this.store.descendantsOf(sessionId).map((session) => session.id)];
    // With 'keep', a stop or a reopen that was sent before the archive can still change
    // whether a session below is ended. So each of them gets the mark only in its turn, when
    // it is ended then. The mark would also stop the agent of such a reopen.
    const marked = running === 'keep' ? [sessionId] : [...ids];
    const finished = Promise.withResolvers<void>();
    for (const id of marked) this.archiving.set(id, finished.promise);
    const archived: string[] = [];
    const parents: string[] = [];
    const projectAnswers: Promise<void>[] = [];
    let results: PromiseSettledResult<void>[];
    try {
      results = await Promise.allSettled(
        ids.map((id) =>
          this.inTurn(id, async () => {
            const before = this.get(id).state;
            if (running === 'keep' && id !== sessionId) {
              if (before !== 'ended') return;
              if (!this.archiving.has(id)) {
                marked.push(id);
                this.archiving.set(id, finished.promise);
              }
              if (!(await this.stopNow(id, 'Stopped', (current) => current.state === 'ended')))
                return;
            } else if (
              running !== 'failedStart' ||
              id !== sessionId ||
              this.store.terminalsOf(id).length
            ) {
              await this.stopNow(id);
            }
            this.store.updateSession(id, { state: 'archived', needsReopen: false });
            if (this.projects) projectAnswers.push(this.projects.sessionArchived(id));
            this.forgetMainCheckout?.(id);
            this.removeInstructions(id);
            archived.push(id);
            if (before !== 'archived') parents.push(id);
          }),
        ),
      );
    } finally {
      for (const id of marked)
        if (this.archiving.get(id) === finished.promise) this.archiving.delete(id);
      finished.resolve();
    }
    if (running === 'keep') this.tellKeptSessions(parents);
    await this.finishArchive(archived, projectAnswers, results);
  }

  private async finishArchive(
    archived: string[],
    projectAnswers: Promise<void>[],
    results: PromiseSettledResult<void>[],
  ): Promise<void> {
    this.notifier.changed('sessions');
    await Promise.all(projectAnswers);
    for (const id of archived) this.removeCiLogs(id);
    for (const id of archived) await this.unpinReview(id);
    // A worktree can belong to several sessions. Wait for all stops before removing it.
    for (const id of archived) await this.removeCreatedWorktree(id, archived);
    const failure = results.find((result) => result.status === 'rejected');
    if (failure) throw failure.reason;
  }

  /** Writes, in the activity of each live session that a session of `parents` started, that its parent was archived. */
  private tellKeptSessions(parents: string[]): void {
    for (const id of parents) {
      const parent = this.get(id);
      for (const child of this.store.childrenOf(id)) {
        if (child.state === 'ended' || child.state === 'archived') continue;
        this.store.addActivity(child.id, `The parent session "${parent.title}" was archived`);
        overviewChanged(this.notifier, this.store, child.id);
      }
    }
  }

  /**
   * Deletes the CI logs that sessionhub saved in the folder of the session, unless a session
   * that is not archived works in the same folder and still needs them.
   */
  private removeCiLogs(sessionId: string): void {
    const { cwd } = this.get(sessionId);
    const shared = this.store
      .listSessions()
      .some((other) => other.id !== sessionId && other.cwd === cwd && other.state !== 'archived');
    if (shared) return;
    try {
      removeAllCiLogs(cwd);
    } catch (error) {
      process.stderr.write(
        `cannot delete the CI logs of session ${sessionId}: ${(error as Error).message}\n`,
      );
    }
  }

  /** Deletes the refs that pin the commits of the review of a review session. */
  private async unpinReview(sessionId: string): Promise<void> {
    const review = this.store.review(sessionId);
    if (!review) return;
    try {
      if (this.unpinReviewOf) await this.unpinReviewOf(sessionId);
      else await unpinCommits(review.mainCheckout, reviewRefs(sessionId).prefix);
    } catch (error) {
      process.stderr.write(
        `cannot delete the pinned commits of review session ${sessionId}: ${(error as Error).message}\n`,
      );
    }
  }

  /** The end of the cleanup of the worktree that holds the folder of a new session, or null. */
  private cleanupOf(params: CreateSessionParams): Promise<void> | null {
    if (this.cleaning.size === 0) return null;
    try {
      return this.cleanupHolding(this.absoluteFolder(params.cwd, params.parentId));
    } catch {
      return null;
    }
  }

  /** The end of the cleanup of the worktree that holds the real path `folder`, or null. */
  private cleanupHolding(folder: string): Promise<void> | null {
    for (const [root, done] of this.cleaning) if (isWithin(root, folder)) return done;
    return null;
  }

  /**
   * Waits until no cleanup holds the folder of the session. Throws for a session that is
   * archived or being archived, and once the daemon stops.
   */
  private async waitToOpen(sessionId: string): Promise<void> {
    this.rejectArchived(sessionId);
    await this.waitForCleanup(this.get(sessionId).cwd);
    this.rejectArchived(sessionId);
    if (this.stopping) throw new RpcError('sessionhub is stopping', 'unavailable');
  }

  /**
   * Runs `work` with the real path of the folder at `path`, once no worktree cleanup holds
   * the folder. A cleanup that starts while `work` runs keeps the worktree of the folder.
   * Throws when the folder is not there after the wait.
   */
  async withFolderInUse<T>(path: string, work: (real: string) => T | Promise<T>): Promise<T> {
    const held = realPathOrSame(path);
    await this.waitForCleanup(held);
    // A cleanup can start in the step after the wait. From this check to the reservation,
    // nothing awaits, so no cleanup starts between.
    if (this.cleanupHolding(held)) return this.withFolderInUse(path, work);
    if (!existsSync(path) || !statSync(path).isDirectory())
      throw new RpcError(`${path} is not a folder`, 'invalid');
    const real = realPath(path);
    this.reserved.set(real, (this.reserved.get(real) ?? 0) + 1);
    try {
      return await work(real);
    } finally {
      const left = this.reserved.get(real)! - 1;
      if (left === 0) this.reserved.delete(real);
      else this.reserved.set(real, left);
    }
  }

  /** Waits until no cleanup holds the real path `folder`. */
  private async waitForCleanup(folder: string): Promise<void> {
    for (let wait = this.cleanupHolding(folder); wait; wait = this.cleanupHolding(folder))
      await wait;
  }

  private rejectArchived(sessionId: string): void {
    if (this.get(sessionId).state === 'archived' || this.archiving.has(sessionId))
      throw new RpcError('the session is archived', 'invalid');
  }

  /**
   * Removes the session worktree that sessionhub created for the session, when the session
   * left it unused and no session outside `archived` that is not archived, and no process,
   * works in it. Logs the result in the session's activity.
   */
  private async removeCreatedWorktree(sessionId: string, archived: string[]): Promise<void> {
    const created = this.get(sessionId).createdWorktree;
    if (!created) return;
    const folder = realPathOrSame(created.path);
    const earlier = this.cleaning.get(folder);
    if (earlier) {
      await earlier;
      return this.removeCreatedWorktree(sessionId, archived);
    }
    let finish!: () => void;
    this.cleaning.set(folder, new Promise((resolve) => (finish = resolve)));
    try {
      await this.cleanWorktree(sessionId, created, folder, archived);
    } finally {
      this.cleaning.delete(folder);
      finish();
    }
  }

  /**
   * The folders that processes work in, or null when they cannot be listed. On Windows, the
   * programs of a terminal can end after its shell, so it waits a short time for `folder`.
   */
  private async foldersAfterStop(folder: string): Promise<string[] | null> {
    const end = Date.now() + (process.platform === 'win32' ? PROGRAM_EXIT_MS : 0);
    for (;;) {
      const folders = await this.processFolders().catch(() => null);
      if (!folders?.some((dir) => isWithin(folder, dir)) || Date.now() >= end) return folders;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  private async cleanWorktree(
    sessionId: string,
    created: CreatedWorktree,
    folder: string,
    archived: string[],
  ): Promise<void> {
    const reserved = () => [...this.reserved.keys()].some((dir) => isWithin(folder, dir));
    // An editor can start and end its reservation while the process scan runs, and the
    // scan can miss the editor, so a reservation at either moment counts.
    const reservedBefore = reserved();
    // After the removal, no folder of the session leads to its other marked worktrees.
    await this.claimWorktrees(this.get(sessionId));
    const folders = await this.foldersAfterStop(folder);
    const sessionUses = this.store
      .listSessions()
      .some(
        (other) =>
          !archived.includes(other.id) &&
          other.state !== 'archived' &&
          sessionUsesFolder(other, folder),
      );
    const reservedUses = reservedBefore || reserved();
    const processUses =
      (folders?.some((dir) => isWithin(folder, dir)) ?? false) ||
      (!sessionUses && !reservedUses && folders !== null && isHeldOpen(folder));
    const result = await removeUnusedWorktree(
      created,
      sessionUses || reservedUses || processUses || folders === null,
    );
    const what = `worktree ${created.path} and its branch ${created.branch}`;
    const removed = result === 'removed' || result === 'branch-kept';
    if (removed) {
      this.store.updateSession(sessionId, { createdWorktree: null });
      worktreesChanged(this.notifier, this.store, sessionId);
    }
    if (result === 'removed') this.store.addActivity(sessionId, `Removed the unused ${what}`);
    else if (result === 'branch-kept')
      this.store.addActivity(
        sessionId,
        `Removed the unused worktree ${created.path}, but git did not delete its branch ${created.branch}`,
      );
    else if (result === 'holds-worktree')
      this.store.addActivity(sessionId, `Kept the ${what}, because another worktree is inside it`);
    else if (sessionUses)
      this.store.addActivity(sessionId, `Kept the ${what}, because another session works in it`);
    else if (reservedUses)
      this.store.addActivity(sessionId, `Kept the ${what}, because sessionhub was opening it`);
    else if (processUses)
      this.store.addActivity(sessionId, `Kept the ${what}, because a process works in it`);
    else if (folders === null)
      this.store.addActivity(
        sessionId,
        `Kept the ${what}, because sessionhub could not list the folders that processes work in`,
      );
    else
      this.store.addActivity(
        sessionId,
        `Kept the ${what}, because it may hold work since ${created.baseRef}, or git refused a step`,
      );
    overviewChanged(this.notifier, this.store, sessionId);
    if (removed) changesChanged(this.notifier, this.store, sessionId);
  }

  /**
   * Moves each done session from the Done group to Ended. It stops a done session that is
   * still open, unless it started outside sessionhub, and marks the done report of an ended
   * one as cleared. The report stays. Returns how many it moved.
   */
  async clearDone(sessionIds: string[]): Promise<number> {
    const now = Date.now();
    let cleared = 0;
    const stops: Promise<boolean>[] = [];
    for (const id of new Set(sessionIds)) {
      const session = this.store.getSession(id);
      if (!session?.done || session.done.clearedAt !== null) continue;
      if (session.state === 'idle' || (session.state === 'ended' && !session.outside)) {
        // The check runs again in the turn, because work queued before it can make the
        // session work again. sessionhub cannot stop a session that started outside it.
        stops.push(
          this.queueStop(id, () =>
            this.stopNow(
              id,
              'Stopped',
              (current) =>
                !current.outside &&
                (current.state === session.state || current.state === 'ended') &&
                current.done?.clearedAt === null &&
                current.done.at === session.done?.at,
            ),
          ),
        );
        continue;
      }
      if (session.state !== 'ended') continue;
      this.store.updateSession(id, { done: { ...session.done, clearedAt: now } });
      cleared++;
    }
    for (const stopped of await Promise.all(stops)) if (stopped) cleared++;
    if (cleared > 0) this.notifier.changed('sessions');
    return cleared;
  }

  /**
   * Archives each of the sessions that is known and still ended when its turn comes, and
   * returns how many it archived. Unlike archive, it leaves the sessions that they started
   * alone, so a session that still runs stays open. Like archive, it then removes the worktree
   * that sessionhub created for an archived session when nothing was done in it.
   */
  archiveEnded(sessionIds: string[]): Promise<number> {
    return this.trackStop(() => this.archiveEndedNow(sessionIds));
  }

  private async archiveEndedNow(sessionIds: string[]): Promise<number> {
    const ids = [...new Set(sessionIds)].filter((id) => !this.archiving.has(id));
    const finished = Promise.withResolvers<void>();
    for (const id of ids) this.archiving.set(id, finished.promise);
    const archived: string[] = [];
    const projectAnswers: Promise<void>[] = [];
    let results: PromiseSettledResult<void>[];
    try {
      results = await Promise.allSettled(
        ids.map((id) =>
          this.inTurn(id, async () => {
            if (this.store.getSession(id)?.state !== 'ended') return;
            if (!(await this.stopNow(id, 'Stopped', (current) => current.state === 'ended')))
              return;
            this.store.updateSession(id, { state: 'archived', needsReopen: false });
            if (this.projects) projectAnswers.push(this.projects.sessionArchived(id));
            this.forgetMainCheckout?.(id);
            this.removeInstructions(id);
            archived.push(id);
          }),
        ),
      );
    } finally {
      for (const id of ids)
        if (this.archiving.get(id) === finished.promise) this.archiving.delete(id);
      finished.resolve();
    }
    await this.finishArchive(archived, projectAnswers, results);
    return archived.length;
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
   * An agent terminal whose agent no longer runs is replaced. Throws for a session that
   * is archived or being archived, and, when its agent must start again, for a session
   * with a model that the configuration of its agent can no longer pass.
   */
  async reopen(sessionId: string, interrupted?: string): Promise<Session> {
    if (this.archiving.has(sessionId))
      throw new RpcError('the session is being archived', 'invalid');
    const starting = this.starts.get(sessionId);
    // The start launches the agent, and the reopen then finds it running.
    if (starting) await starting;
    return this.inTurn(sessionId, () => this.reopenNow(sessionId, interrupted));
  }

  private async reopenNow(sessionId: string, interrupted?: string): Promise<Session> {
    await this.waitForCleanup(this.get(sessionId).cwd);
    const session = this.get(sessionId);
    if (session.state === 'archived') throw new RpcError('the session is archived', 'invalid');
    const agentConfig = this.agentConfig(session.agent);
    const agentSessionId = session.agentSessionId;
    const resume =
      agentSessionId && agentConfig?.resume
        ? // Quotes that the owner put around {id} would quote the quoted id a second time.
          agentConfig.resume.replaceAll(/(["']?)\{id\}\1/g, () => shellQuote(agentSessionId))
        : (agentConfig?.command ?? session.agent);
    const codex = this.isCodex(session.agent) || this.isCodexCommand(resume);
    // A resumed agent does not keep the model that it started with.
    const template = agentConfig && modelTemplate(session.agent, agentConfig);
    const model = session.model ?? null;
    if (this.inUntrustedCode(session.cwd))
      this.requireIsolatedLaunch(session.agent, resume, model ? template : undefined);
    const terminals = this.store.terminalsOf(sessionId);
    const agentTerminal = terminals.find((terminal) => terminal.kind === 'agent');
    await this.refreshAgents();
    if (this.stopping) throw new RpcError('sessionhub is stopping', 'unavailable');
    if (!agentTerminal || !this.agentProcessRunning(sessionId)) {
      if (
        session.usesCodex !== undefined &&
        (session.usesCodex !== codex || (codex && !agentConfig && session.agent !== 'codex'))
      )
        throw new RpcError(
          `Restore the original ${session.agent} profile to resume this session.`,
          'invalid',
        );
      if (model !== null && template === undefined)
        throw new RpcError(
          `the session started with the model ${model}, but the configuration of the agent ${session.agent} has no "model" arguments now, such as "--model {model}"`,
          'invalid',
        );
      if (agentTerminal) {
        // The shell of an agent that exited stays open.
        this.host.kill(agentTerminal.id);
        await this.host.waitForExit(agentTerminal.id, TERMINAL_EXIT_MS);
        this.store.deleteTerminal(agentTerminal.id);
      }
      this.store.updateSession(sessionId, {
        outside: false,
        usesCodex: codex,
        hooksSeen: false,
        ...(!agentConfig?.resume ? { agentSessionId: null, transcriptPath: null } : {}),
        ...(session.needsReopen ? {} : { state: 'starting' as const }),
        endedAt: null,
      });
      await this.startAgentTerminal(
        this.get(sessionId),
        this.launchCommand(
          sessionId,
          resume,
          model !== null && template !== undefined ? modelArgs(template) : '',
        ),
        {
          ...(model !== null ? { SESSIONHUB_MODEL: model } : {}),
          ...(codex && session.configDir ? { CODEX_HOME: session.configDir } : {}),
        },
        'reopen',
      );
    }
    for (const terminal of terminals) {
      if (terminal.kind === 'shell' && !this.host.isAlive(terminal.id)) this.spawnShell(terminal);
    }
    this.store.updateSession(sessionId, { needsReopen: false });
    if (
      session.needsReopen &&
      interrupted &&
      interrupted === agentSessionId &&
      agentConfig?.resume
    ) {
      const terminal = this.agentTerminal(sessionId);
      if (terminal && terminal.id !== agentTerminal?.id)
        this.continuations.set(terminal.id, { conversation: interrupted, queued: false });
    }
    this.store.addActivity(sessionId, 'Reopened');
    this.notifier.changed('sessions');
    terminalsChanged(this.notifier, this.store, sessionId);
    return publicSession(this.get(sessionId));
  }

  async reopenAll(): Promise<number> {
    const waiting = this.store.listSessions().filter((session) => session.needsReopen);
    for (const session of waiting) await this.reopen(session.id);
    return waiting.length;
  }

  /**
   * Reopens each session that the last stop of the daemon cut off. It does not reject: a
   * session that cannot reopen keeps needsReopen, and the error goes to stderr.
   */
  async resumeAfterStart(interrupted = new Map<string, string>()): Promise<void> {
    const waiting = this.store.listSessions().filter((session) => session.needsReopen);
    for (const session of waiting) {
      if (this.stopping) return;
      try {
        await this.reopen(session.id, interrupted.get(session.id));
      } catch (error) {
        process.stderr.write(
          `could not resume session ${session.id}: ${(error as Error).message}\n`,
        );
      }
    }
  }

  /**
   * From now on, an agent terminal that exits does not end its session, and
   * resumeAfterStart reopens no further session. Call it before the terminals are killed.
   */
  beginStop(): void {
    this.stopping = true;
    this.stopSignal.abort();
    for (const { launch } of this.mcpCallers.values()) launch.remove();
    this.mcpCallers.clear();
  }

  /**
   * Waits up to `limitMs` for the starts that have not launched their agent, such as one
   * that creates its worktree. After beginStop, each of them launches no agent, one that
   * creates its worktree stops the git command that runs, and one that did not store its
   * session yet stores nothing and removes the worktree that it created. Call it after
   * beginStop and before the store closes.
   */
  async settleStarts(limitMs = SETTLE_STARTS_MS): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<void>((resolve) => (timer = setTimeout(resolve, limitMs)));
    await Promise.race([Promise.allSettled([...this.placings]), limit]);
    clearTimeout(timer);
  }

  /**
   * Sessions in a submodule with an external git folder stay in place like those in
   * a linked worktree, even when main checkouts start sessions in new worktrees.
   */
  private async repositoryOf(
    folder: string,
  ): Promise<{ main: string; worktree: string | null } | null> {
    const found = await repository(folder);
    if (found?.worktree && (await isSeparateMainCheckout(found.worktree)))
      return { main: found.worktree, worktree: null };
    return found;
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
    return this.store.terminalsOf(sessionId).map((terminal) => {
      const history = this.histories.get(terminal.id);
      const launch = this.launches.get(terminal.id);
      return {
        ...terminal,
        alive: this.host.isAlive(terminal.id),
        ...(launch && { usesClaude: claudeCommand(launch.command, launch.shell).matches }),
        ...(history && { history }),
      };
    });
  }

  /** Throws for a session that is stopping, archived or being archived. */
  async openShell(sessionId: string): Promise<Terminal> {
    await this.waitToOpen(sessionId);
    if (this.closing.has(sessionId)) throw new RpcError('the session is stopping', 'invalid');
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
    this.spawnShell(record);
    this.store.insertTerminal(record);
    terminalsChanged(this.notifier, this.store, sessionId);
    return { ...record, alive: true };
  }

  closeTerminal(terminalId: string): void {
    const terminal = this.findTerminal(terminalId);
    if (terminal.kind === 'agent')
      throw new RpcError('stop the session to close its agent terminal', 'invalid');
    // A server can replace the shell and ignore SIGHUP after the tab disappears.
    const shell = this.host.shellIdentity(terminalId);
    if (shell) this.family(terminal.sessionId).closedShells.set(shell.pid, shell.started);
    this.host.kill(terminalId);
    this.store.deleteTerminal(terminalId);
    terminalsChanged(this.notifier, this.store, terminal.sessionId);
  }

  /** Throws for a session that is archived or being archived. */
  async openExternal(sessionId: string): Promise<void> {
    await this.waitToOpen(sessionId);
    const session = this.folderSession(sessionId);
    const [command, ...args] = fillTemplate(this.config().externalTerminal, { dir: session.cwd });
    if (!command) throw new RpcError('the external terminal command is empty', 'invalid');
    await spawnDetached(command, args, session.cwd, this.env);
  }

  /** Throws for a session that is archived or being archived. */
  async openInEditor(sessionId: string): Promise<void> {
    await this.waitToOpen(sessionId);
    const session = this.folderSession(sessionId);
    const [command, ...args] = fillTemplate(this.config().editor, {
      file: session.cwd,
      line: '1',
      dir: session.cwd,
    });
    if (!command) throw new RpcError('the editor command is empty', 'invalid');
    await spawnDetached(command, args, session.cwd, this.env);
  }

  /** The session, after a check that its folder still exists, so a program can start in it. */
  private folderSession(sessionId: string): SessionRecord {
    const session = this.get(sessionId);
    if (!existsSync(session.cwd) || !statSync(session.cwd).isDirectory())
      throw new RpcError(`${session.cwd} is not a folder`, 'invalid');
    return session;
  }

  agentTerminal(sessionId: string): TerminalRecord | null {
    return this.store.terminalsOf(sessionId).find((terminal) => terminal.kind === 'agent') ?? null;
  }

  /**
   * True when the session is known and not ended or archived, and the shell of its agent
   * terminal runs a job in the foreground, so that typed text reaches that job. False when
   * the process groups cannot be read. Off Linux the answer can be old; await refreshAgents
   * first for a fresh one.
   */
  agentRunning(sessionId: string): boolean {
    const session = this.store.getSession(sessionId);
    if (
      !session ||
      this.isStopping(sessionId) ||
      session.state === 'ended' ||
      session.state === 'archived'
    )
      return false;
    const terminal = this.agentTerminal(sessionId);
    if (!terminal || !this.host.isAlive(terminal.id)) return false;
    return this.host.runsJob(terminal.id) === true;
  }

  /** A credential expires when its terminal or session ends, even if the session reopens. */
  async mcpSession(token: string): Promise<string | null> {
    const caller = this.mcpCallers.get(token);
    if (!caller) return null;
    const { record, launch } = caller;
    await this.refreshAgents();
    const id = record.sessionId;
    if (this.mcpCallers.get(token) !== caller || this.stopping || this.archiving.has(id))
      return null;
    const session = this.store.getSession(id);
    const sameJob = launch.matches(this.host.foregroundGroup(record.id));
    if (
      !session ||
      session.outside ||
      session.state === 'ended' ||
      session.state === 'archived' ||
      this.agentTerminal(id)?.id !== record.id ||
      !this.host.isAlive(record.id) ||
      sameJob === false
    ) {
      launch.remove();
      this.mcpCallers.delete(token);
      return null;
    }
    return sameJob ? id : null;
  }

  revokeMcp(sessionId: string): void {
    for (const [token, { record, launch }] of this.mcpCallers)
      if (record.sessionId === sessionId) {
        launch.remove();
        this.mcpCallers.delete(token);
      }
  }

  /** How the agent in the terminal of the session was started, or undefined without one. */
  launchOf(sessionId: string): AgentLaunch | undefined {
    return this.launches.get(this.agentTerminal(sessionId)?.id ?? '');
  }

  isCodexSession(session: Session): boolean {
    return session.usesCodex ?? this.isCodex(session.agent);
  }

  isCodex(agent: string): boolean {
    return agent === 'codex' || this.isCodexCommand(this.agentConfig(agent)?.command ?? '');
  }

  /** A dynamic shell expression cannot safely name a trust record. */
  codexHome(agent: string): string | null {
    if (!this.isCodex(agent)) return null;
    const { home } = codexCommand(this.agentConfig(agent)?.command ?? '', this.shellName());
    if (home === null) return null;
    return literalFolder(home ?? (this.env.CODEX_HOME || '~/.codex'), this.env.HOME);
  }

  /** True when the agent of the session reports the start and end of each turn. */
  tracksTurns(sessionId: string): boolean {
    const session = this.store.getSession(sessionId);
    const command = session && this.agentConfig(session.agent)?.command;
    if (session && this.isCodexSession(session)) return session.hooksSeen;
    return !!command && (instructionsFor(command, this.shellName())?.tracksTurns ?? false);
  }

  /** True when the hooks of the session's agent can hand it a note while it works. */
  hookNotes(sessionId: string): boolean {
    const session = this.store.getSession(sessionId);
    const command = session && this.agentConfig(session.agent)?.command;
    if (session && this.isCodexSession(session)) return session.hooksSeen;
    return !!command && (instructionsFor(command, this.shellName())?.hookNotes ?? false);
  }

  /** Logs once that typed text was refused because the process groups cannot be read. */
  private noteUnreadableGroups(sessionId: string): void {
    const terminal = this.agentTerminal(sessionId);
    if (this.loggedUnreadableGroups || !terminal || this.host.runsJob(terminal.id) !== null) return;
    if (!this.host.isAlive(terminal.id)) return;
    this.loggedUnreadableGroups = true;
    process.stderr.write(
      'cannot read the foreground process group of an agent terminal, so comments and answers to its prompts are refused\n',
    );
  }

  /** Resolves once agentRunning answers from a fresh read. */
  refreshAgents(): Promise<void> {
    return this.host.refreshForeground();
  }

  /**
   * True when the shell of the agent terminal runs a job in the foreground, whatever the
   * state of the session. When the process groups cannot be read, a job whose program has
   * the shell's name counts as none.
   */
  agentProcessRunning(sessionId: string): boolean {
    const terminal = this.agentTerminal(sessionId);
    if (!terminal || !this.host.isAlive(terminal.id)) return false;
    const job = this.host.runsJob(terminal.id);
    if (job !== null) return job;
    // Windows does not name the foreground program. The shell writes its state at its first
    // prompt, so a shell without one still starts, and can have the agent's command waiting.
    if (process.platform === 'win32') return true;
    // On macOS /bin/sh runs bash, so there the bare shell of /bin/sh counts as a job.
    const foreground = this.host.foreground(terminal.id);
    return foreground !== null && programName(foreground) !== programName(this.ownShell());
  }

  /** The pid of the shell of the agent terminal, or null when it does not run. */
  agentShellPid(sessionId: string): number | null {
    const terminal = this.agentTerminal(sessionId);
    return terminal ? this.host.pid(terminal.id) : null;
  }

  /** Sets where the agent of the session takes messages without typed input, or null for nowhere. */
  setInbox(sessionId: string, inbox: AgentInbox | null): void {
    const terminal = this.agentTerminal(sessionId);
    if (!terminal) return;
    if (inbox) this.inboxes.set(terminal.id, inbox);
    else this.inboxes.delete(terminal.id);
    if (inbox) this.draftGone(sessionId, terminal.id);
  }

  /** Writes what the owner types in the app into a terminal. */
  ownerTypes(terminalId: string, data: string): void {
    const terminal = this.store.getTerminal(terminalId);
    const session = terminal?.kind === 'agent' ? this.store.getSession(terminal.sessionId) : null;
    const held = this.heldKeys.get(terminalId);
    if (held && !(session && this.dialogOpen(session.id))) {
      held.push(data);
      return;
    }
    // The keys that answer a dialog of the agent do not go into its input box.
    if (session && (takesInput(session, 'now') || session.state === 'starting')) {
      if (this.drafts.typed(terminalId, data)) this.continuations.delete(terminalId);
      if (!this.drafts.has(terminalId)) this.draftGone(session.id, terminalId);
    }
    this.host.write(terminalId, data);
  }

  /**
   * Writes the keys that the owner pressed while text was submitted. They are for the input box
   * of the agent, so they wait while a dialog is open, and are dropped when the agent exited.
   */
  private async releaseKeys(sessionId: string, terminalId: string): Promise<void> {
    while (this.heldKeys.get(terminalId)?.length) {
      if (!(await this.stillRuns(sessionId, terminalId))) break;
      if (!this.dialogOpen(sessionId)) {
        const held = this.heldKeys.get(terminalId) ?? [];
        this.heldKeys.delete(terminalId);
        for (const data of held) this.ownerTypes(terminalId, data);
        return;
      }
      await this.nextChange();
    }
    this.heldKeys.delete(terminalId);
  }

  /** Tells those that wait for the draft in the terminal to look again. */
  private draftGone(sessionId: string, terminalId: string): void {
    if (this.waitsForDraft.delete(terminalId)) this.notifier.changed('sessions', sessionId);
  }

  /**
   * True when a message does not have to wait for a draft of the owner. Otherwise the activity
   * log names `purpose` as what waits, and the sessions count as changed once the draft is gone.
   * A sender that looks again at each change keeps its message until then.
   */
  takesMessage(sessionId: string, purpose: string): boolean {
    const id = this.agentTerminal(sessionId)?.id;
    if (id === undefined || this.inboxes.has(id)) return true;
    // Keys that wait for the Enter of another message can become a draft.
    if (!this.drafts.has(id) && !this.heldKeys.get(id)?.length) return true;
    this.noteWait(sessionId, id, purpose);
    return false;
  }

  private noteWait(sessionId: string, terminalId: string, purpose: string): void {
    const waits = this.waitsForDraft.get(terminalId) ?? new Set();
    this.waitsForDraft.set(terminalId, waits);
    if (waits.has(purpose)) return;
    waits.add(purpose);
    this.store.addActivity(
      sessionId,
      `A message waits until you send or clear your draft: ${purpose}`,
    );
    this.statusChanged(sessionId);
  }

  /** True while a dialog of the agent takes each key as its answer. */
  private dialogOpen(sessionId: string): boolean {
    const session = this.store.getSession(sessionId);
    return session?.state === 'needs_you' && !takesInput(session, 'now');
  }

  /** Resolves at the next change of a session. */
  private nextChange(): Promise<void> {
    return new Promise((resolve) => this.wakes.push(resolve));
  }

  /**
   * Sends a message to the agent: through its inbox, or else as typed input, which waits
   * while the input box holds a draft of the owner or a dialog is open. The message can also
   * wait behind others: `ready`, when given, runs just before the message goes out, and again
   * before the typing when the inbox did not take it. When it returns false, nothing is sent.
   * Returns false when the agent does not run. Await refreshAgents first, so that no text
   * reaches a shell whose agent just exited.
   */
  sendToAgent(sessionId: string, text: string, options: SendOptions): boolean {
    return this.queueMessage(sessionId, text, options) !== null;
  }

  /**
   * Sends a message as `sendToAgent` does, and resolves when it is out: true when the agent
   * got it, false when it did not. Await refreshAgents first.
   */
  deliverToAgent(sessionId: string, text: string, options: SendOptions): Promise<boolean> {
    return this.queueMessage(sessionId, text, options) ?? Promise.resolve(false);
  }

  /** Queues a message behind those that wait, or gives null when the agent does not run. */
  private queueMessage(
    sessionId: string,
    text: string,
    options: SendOptions,
  ): Promise<boolean> | null {
    if (!this.agentRunning(sessionId)) {
      this.noteUnreadableGroups(sessionId);
      return null;
    }
    const id = this.agentTerminal(sessionId)!.id;
    const before = this.messages.get(id);
    const mustWait =
      before || this.typing.has(id) || this.drafts.has(id) || this.dialogOpen(sessionId);
    const atOnce =
      !mustWait && !this.inboxes.has(id)
        ? this.queueTyping(sessionId, text, true, options.ready ?? (() => true), options.canSubmit)
        : null;
    const sent = (
      atOnce ?? (before ?? Promise.resolve()).then(() => this.deliver(sessionId, id, text, options))
    ).catch((error: Error) => {
      process.stderr.write(`a message to session ${sessionId} failed: ${error.message}\n`);
      return false;
    });
    this.messages.set(id, sent);
    void sent.then(() => {
      if (this.messages.get(id) === sent) this.messages.delete(id);
    });
    return sent;
  }

  private async deliver(
    sessionId: string,
    terminalId: string,
    text: string,
    { label, ready, canSubmit }: SendOptions,
  ): Promise<boolean> {
    const due = ready ?? (() => true);
    let failed: AgentInbox | undefined;
    for (;;) {
      const inbox = this.inboxes.get(terminalId);
      const open = inbox && inbox !== failed ? await inbox.open() : null;
      if (!(await this.stillRuns(sessionId, terminalId))) {
        open?.close();
        return false;
      }
      // A hook can change where the agent takes messages during the waits.
      if (this.inboxes.get(terminalId) !== inbox) {
        open?.close();
        continue;
      }
      if (open) {
        if (!due()) {
          open.close();
          return false;
        }
        if (await open.send(labelled(text, label, this.messageCodes.get(sessionId) ?? null)))
          return true;
      }
      failed = inbox;
      const waits = () => this.drafts.has(terminalId) || this.dialogOpen(sessionId);
      if (waits()) {
        if (this.drafts.has(terminalId)) this.noteWait(sessionId, terminalId, label.purpose);
        await this.nextChange();
        continue;
      }
      let held = false;
      const typed = await this.queueTyping(
        sessionId,
        text,
        true,
        () => {
          held = waits();
          return !held && due();
        },
        canSubmit,
      );
      if (!held) return typed === true;
    }
  }

  /** True when the agent still runs in the same terminal, from a fresh read. */
  private async stillRuns(sessionId: string, terminalId: string): Promise<boolean> {
    await this.refreshAgents();
    return this.agentRunning(sessionId) && this.agentTerminal(sessionId)?.id === terminalId;
  }

  /**
   * Queues the typing of `text`, and gives its result, or null when the agent does not run.
   * Only a message has `ready`. Its Enter waits while a dialog of the agent is open.
   */
  private queueTyping(
    sessionId: string,
    text: string,
    submit: boolean,
    ready?: () => boolean,
    canSubmit?: () => boolean,
  ): Promise<boolean> | null {
    if (!this.agentRunning(sessionId)) {
      this.noteUnreadableGroups(sessionId);
      return null;
    }
    const id = this.agentTerminal(sessionId)!.id;
    // Claude Code takes text and an Enter that arrive in one write as a paste, and does not
    // submit it. A separate write a moment later is a key press. A message waits for the one
    // before it, so that two messages do not run together. The agent can exit during a wait,
    // and the shell that stays must not get the text, so a write after a wait checks it again.
    const type = async (waited: boolean): Promise<boolean> => {
      if (waited && !(await this.stillRuns(sessionId, id))) return false;
      if (ready && !ready()) return false;
      const input = toInputText(text);
      this.host.write(id, input);
      if (!submit) {
        this.drafts.typed(id, input);
        return true;
      }
      // Keys of the owner between the text and the Enter would go out with the message.
      this.heldKeys.set(id, []);
      await pause(SUBMIT_DELAY_MS);
      for (;;) {
        if (!(await this.stillRuns(sessionId, id))) return false;
        // No wait can come between this look and the Enter, which would answer a dialog.
        if (!ready || !this.dialogOpen(sessionId)) break;
        await this.nextChange();
      }
      if (canSubmit && !canSubmit()) {
        this.host.write(id, '\x15');
        return false;
      }
      this.host.write(id, SUBMIT);
      this.drafts.typed(id, SUBMIT);
      this.draftGone(sessionId, id);
      await pause(SUBMIT_DELAY_MS);
      return true;
    };
    const before = this.typing.get(id);
    const afterWait = () => type(true);
    const typed = before ? before.then(afterWait, afterWait) : type(false);
    // The next text waits for the held keys too, but the sender of this one does not.
    const release = () => this.releaseKeys(sessionId, id);
    const released = typed.then(release, release);
    this.typing.set(id, released);
    const done = () => {
      if (this.typing.get(id) === released) this.typing.delete(id);
    };
    void released.then(done, done);
    return typed.catch(() => false);
  }

  /**
   * Types a saved prompt into the agent, and submits it when `submit` is true. Returns false
   * when the agent does not run. It returns after the prompt and each message queued before it
   * are typed, so that a key that the owner presses next comes after the prompt. A submitted
   * prompt makes the session count as working, as an answer option does.
   */
  async sendPrompt(sessionId: string, text: string, submit: boolean): Promise<boolean> {
    await this.refreshAgents();
    const typed = this.queueTyping(sessionId, text, submit);
    if (!typed) return false;
    if (submit) {
      this.store.updateSession(sessionId, { state: 'working', attention: null });
      this.notifier.changed('sessions');
    }
    return typed;
  }

  /**
   * Types the answer option at index `option` into the agent as its reply, but only while the
   * session waits on a question of the agent (attentionKind 'question') that has that option.
   * Returns false when it typed nothing. The session counts as working afterwards, so a
   * second answer to the same question is refused.
   */
  async chooseOption(sessionId: string, option: number): Promise<boolean> {
    await this.refreshAgents();
    const session = this.get(sessionId);
    if (session.state !== 'needs_you' || session.attentionKind !== 'question') return false;
    const text = session.attentionOptions?.[option];
    if (text === undefined || !this.queueTyping(sessionId, text, true)) return false;
    this.store.updateSession(sessionId, { state: 'working', attention: null });
    this.notifier.changed('sessions');
    return true;
  }

  /**
   * Answers a pending permission only while recent output shows its prompt. Otherwise
   * the keystrokes could land in the input box. Returns false for a known session
   * when it typed nothing, including a second answer. Other requests keep the session
   * in needs_you. Allow resumes an open turn. Deny leaves the session idle.
   */
  async answerPermission(sessionId: string, allow: boolean): Promise<boolean> {
    await this.refreshAgents();
    const session = this.get(sessionId);
    if (session.attentionKind !== 'permission' || this.isCodexSession(session)) return false;
    if (!this.agentRunning(sessionId)) {
      this.noteUnreadableGroups(sessionId);
      return false;
    }
    const terminal = this.agentTerminal(sessionId)!;
    const screen = this.host.screenTail(terminal.id, 25);
    if (!/Do you want to|Would you like to/i.test(screen)) return false;
    if (!/^[\s│]*(?:❯\s*)?1\.\s+Yes/m.test(screen)) return false;
    this.host.write(terminal.id, allow ? '1' : '\x1b');
    // The erased dialog stays in the scrollback, so the screen check alone would
    // answer it again.
    const answer = this.recordPermissionAnswer(session, allow);
    this.store.updateSession(sessionId, { ...answer, attentionKind: null });
    this.notifier.changed('sessions');
    return true;
  }

  /**
   * Whether a restart now cuts work off: a session in the middle of a turn, or an idle
   * Claude Code session that still runs commands that it started, such as a background
   * job. Other agents are not checked for commands: their helpers can run in process
   * groups of their own.
   */
  async restartStatus(): Promise<RestartStatus> {
    const records = this.store.listSessions().filter((session) => !session.outside);
    const sessions = records.map(publicSession);
    const live = sessions.filter((session) =>
      ['starting', 'working', 'needs_you', 'idle', 'waiting'].includes(session.state),
    );
    // A session that waits on a question that it asked with end_turn, or whose wait on
    // outside work ran out, ended its turn.
    const betweenTurns = (session: Session) =>
      session.state === 'idle' ||
      (session.state === 'needs_you' &&
        (session.attentionKind === 'question' || session.attentionKind === 'overdue'));
    // A restart kills the watcher of a waiting session, so it counts as busy.
    const midTurn = live.filter(
      (session) =>
        (session.state === 'working' ||
          session.state === 'needs_you' ||
          session.state === 'waiting') &&
        !betweenTurns(session),
    );
    const shells = live.flatMap((session) => {
      if (!betweenTurns(session) || !this.isClaudeCode(session.agent)) return [];
      const pid = this.agentShellPid(session.id);
      return pid === null ? [] : [{ session, pid }];
    });
    const rows = shells.length > 0 ? await this.processes() : [];
    const background = shells
      .filter(({ pid }) => runsBackgroundCommands(rows, pid))
      .map(({ session }) => session);
    return {
      safe: midTurn.length === 0 && background.length === 0,
      midTurn,
      background,
      live,
      needsReopen: sessions.filter((session) => session.needsReopen),
    };
  }
  private isClaudeCode(agent: string): boolean {
    const command = this.agentConfig(agent)?.command;
    return command !== undefined && basename(command).replace(/\.(exe|cmd)$/i, '') === 'claude';
  }

  /** The processes of the machine, read at most once every PROCESSES_FRESH_MS for all callers. */
  private processes(): Promise<ProcessRow[]> {
    const now = Date.now();
    if (this.processRead && now - this.processRead.at < PROCESSES_FRESH_MS)
      return this.processRead.rows;
    const rows = this.readProcesses().then((list) => {
      if (list.length === 0 && !this.loggedUnreadableProcesses) {
        this.loggedUnreadableProcesses = true;
        process.stderr.write('cannot list processes, so commands of idle agents are not counted\n');
      }
      return list;
    });
    this.processRead = { at: now, rows };
    return rows;
  }

  /**
   * Shows each session whose wait on outside work started WAIT_MS or more before `now` as
   * needing the owner, because its agent did not set the wait again. A session keeps waiting
   * while one of its child sessions is busy, or while `keep` returns true for it. Returns how
   * many.
   */
  expireWaits(now: number, keep?: (sessionId: string) => boolean): number {
    let expired = 0;
    for (const session of this.store.listSessions()) {
      if (session.state !== 'waiting' || session.waitingSince == null) continue;
      if (now - session.waitingSince < WAIT_MS || keep?.(session.id)) continue;
      if (this.hasBusyChild(session.id)) continue;
      const text = `Waited an hour on ${session.attention ?? 'outside work'} without news`;
      this.store.updateSession(session.id, {
        state: 'needs_you',
        attention: text,
        attentionKind: 'overdue',
      });
      this.store.addActivity(session.id, text, 'attention', now);
      expired++;
    }
    if (expired > 0) this.notifier.changed('sessions');
    return expired;
  }

  /**
   * Whether a child session of `sessionId` starts, works, waits, or waits for the owner. The
   * parent then waits on its child, and the child's own state tells the owner what happens.
   */
  private hasBusyChild(sessionId: string): boolean {
    return this.store
      .childrenOf(sessionId)
      .some((child) => ['starting', 'working', 'waiting', 'needs_you'].includes(child.state));
  }

  /**
   * Marks unfinished hosted sessions for reopening and returns the interrupted conversations.
   * A completed session keeps its report until the owner starts another turn.
   */
  recoverAfterStart(): Map<string, string> {
    removeOldMcpLaunches(this.shellStateDir);
    const interrupted = new Map<string, string>();
    for (const session of this.store.listSessions()) {
      if (session.outside || session.state === 'ended' || session.state === 'archived') {
        if (session.needsReopen) this.store.updateSession(session.id, { needsReopen: false });
        continue;
      }
      if (session.done || this.projects?.discussions.of(session.id)) {
        this.store.updateSession(session.id, {
          state: 'ended',
          endedAt: session.done?.at ?? Date.now(),
          needsReopen: false,
          attention: null,
        });
        continue;
      }
      if (session.state === 'working' && session.agentSessionId)
        interrupted.set(session.id, session.agentSessionId);
      // A passing CI result only wakes a session that still waits for it.
      if (
        (session.state === 'waiting' ||
          (session.state === 'needs_you' && session.attentionKind === 'overdue')) &&
        session.agentSessionId &&
        this.agentConfig(session.agent)?.resume
      ) {
        this.store.updateSession(session.id, { needsReopen: true });
        continue;
      }
      this.store.updateSession(session.id, { needsReopen: true, state: 'idle', attention: null });
    }
    return interrupted;
  }

  /** Queues one message when a live hook confirms that the interrupted conversation resumed. */
  async continueAfterRestart(session: SessionRecord, event: HookEventParams): Promise<void> {
    if (!this.continuations.size || session.outside) return;
    const terminal = this.agentTerminal(session.id);
    if (!terminal) return;
    const pending = this.continuations.get(terminal.id);
    if (!pending) return;
    if (
      event.event === 'Notification' &&
      (session.state === 'idle' || session.state === 'starting')
    )
      return;
    if (
      session.state !== 'idle' ||
      event.event !== 'SessionStart' ||
      event.payload.session_id !== pending.conversation
    ) {
      this.continuations.delete(terminal.id);
      return;
    }
    if (pending.queued) return;
    pending.queued = true;
    const ready = () => {
      const current = this.store.getSession(session.id);
      return (
        !this.stopping &&
        this.continuations.get(terminal.id) === pending &&
        current?.state === 'idle' &&
        current.agentSessionId === pending.conversation &&
        this.agentTerminal(session.id)?.id === terminal.id
      );
    };
    try {
      await this.refreshAgents();
      if (ready())
        await this.deliverToAgent(
          session.id,
          '[sessionhub restart] Sessionhub restarted and interrupted your turn. Check what already finished, then continue where you left off. Ask the owner if you need approval.',
          {
            label: { from: 'sessionhub', purpose: 'resume interrupted work' },
            ready,
            canSubmit: ready,
          },
        );
    } finally {
      this.continuations.delete(terminal.id);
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
    return realPath(folder);
  }

  /**
   * The folder that a new session starts in, for the real path `folder` that it was started
   * in, and the lines for its activity log. In a main checkout whose repository starts
   * sessions in a session worktree, it creates one, unless `params.inMainCheckout` is set.
   * In a linked worktree, it marks the worktree as the session's when no live session holds
   * it. Throws `worktree_failed` when the creation fails, and `worktree_in_use` when
   * `params.warnIfWorktreeInUse` is set and a live session works in the linked worktree.
   * Also throws `worktree_failed`, unless `params.inMainCheckout` is set, when git cannot
   * read the repository that holds `folder` and that repository starts sessions in a
   * session worktree.
   */
  private async placeSession(
    sessionId: string,
    folder: string,
    repo: { main: string; worktree: string | null } | null,
    agent: string,
    params: CreateSessionParams,
    internal: InternalCreateOptions = {},
  ): Promise<{ cwd: string; createdWorktree: CreatedWorktree | null; notes: string[] }> {
    const inPlace = { cwd: folder, createdWorktree: null, notes: [] };
    if (internal.alwaysWorktree && (!repo || repo.worktree))
      throw new RpcError(
        `could not create a worktree for the session: ${folder} is not in a main checkout`,
        'worktree_failed',
      );
    if (!repo) {
      if (params.inMainCheckout === true) return inPlace;
      // Git fails, for example on a broken configuration, in a folder of a repository.
      const unread = gitEntryAbove(folder);
      if (unread && resolveWorktreeSettings(this.config(), unread).startSessionsInWorktree)
        throw new RpcError(
          `could not create a worktree for the session: git cannot read the repository at ${unread}`,
          'worktree_failed',
        );
      return inPlace;
    }
    if (repo.worktree) {
      const worktree = realPath(repo.worktree);
      const holders = await this.liveHolders(worktree);
      if (params.warnIfWorktreeInUse === true && holders.length > 0)
        throw new RpcError(
          `${holders.map((holder) => `"${holder.title}"`).join(', ')} already works in ${worktree}`,
          'worktree_in_use',
        );
      if (holders.length === 0) await writeSessionMarker(worktree, sessionId).catch(() => false);
      return inPlace;
    }
    if (params.inMainCheckout === true && !internal.alwaysWorktree) return inPlace;
    const mainCheckout = realPath(repo.main);
    const settings = resolveWorktreeSettings(this.config(), mainCheckout);
    if (!settings.startSessionsInWorktree && !internal.alwaysWorktree) return inPlace;
    const configDir = this.codexHome(agent);
    const made = await createSessionWorktree({
      ...(internal.worktreeAt ? { startAt: internal.worktreeAt } : {}),
      ...(internal.untrustedCode ? { untrustedCode: true } : {}),
      sessionId,
      startFolder: folder,
      mainCheckout,
      settings,
      agent: this.isCodex(agent) ? 'codex' : agent,
      configDir,
      ...(this.isCodex(agent) && !configDir ? { preparerFor: () => null } : {}),
      signal: this.stopSignal.signal,
    });
    const { path, branch } = made.created;
    const notes = [`Created the worktree ${path} on the branch ${branch} from ${made.baseNote}`];
    if (made.copied.length > 0)
      notes.push(`Copied from the main checkout: ${made.copied.join(', ')}`);
    if (made.notIgnored.length > 0)
      notes.push(
        `Did not copy, because the session worktree does not ignore them: ${made.notIgnored.join(', ')}`,
      );
    if (made.trustError)
      notes.push(`Could not mark the worktree as trusted for ${agent}: ${made.trustError}`);
    if (made.cwd === path && folder !== mainCheckout)
      notes.push(
        `The folder ${relative(mainCheckout, folder)} does not exist on the base, so the session starts at the root of the worktree`,
      );
    return { cwd: made.cwd, createdWorktree: made.created, notes };
  }

  /**
   * The live sessions that work in the linked worktree `worktree`, a real path: those whose
   * folder or a declared workspace is in it, and the session that its marker names.
   */
  private async liveHolders(worktree: string): Promise<SessionRecord[]> {
    const marked = await sessionMarker(worktree);
    const inside = (path: string) => path === worktree || path.startsWith(worktree + sep);
    return this.store
      .listSessions()
      .filter((session) => session.state !== 'ended' && session.state !== 'archived')
      .filter(
        (session) =>
          session.id === marked ||
          inside(session.cwd) ||
          session.workspaces.some((workspace) => inside(realPathOrSame(workspace))),
      );
  }

  /** Throws when a session cannot start a child session now. */
  private checkParent(parentId: string): void {
    const parent = this.get(parentId);
    if (parent.state === 'archived' || this.archiving.has(parentId))
      throw new RpcError('the parent session is archived', 'invalid');
    let depth = 0;
    for (let up = parent.parentId; up && depth < MAX_NESTING; depth++)
      up = this.store.getSession(up)?.parentId ?? null;
    if (depth >= MAX_NESTING)
      throw new RpcError(
        `sessions can nest at most ${MAX_NESTING} levels below a session that you started`,
        'invalid',
      );
    const live = this.store
      .childrenOf(parentId)
      .filter((child) => child.state !== 'ended' && child.state !== 'archived');
    if (live.length + this.startingCount(parentId) >= MAX_LIVE_CHILDREN)
      throw new RpcError(
        `a session can run at most ${MAX_LIVE_CHILDREN} child sessions at a time: wait for one to end, or stop one`,
        'invalid',
      );
  }

  private agentConfig(agent: string): Config['agents'][string] | undefined {
    const agents = this.config().agents;
    return Object.hasOwn(agents, agent) ? agents[agent] : undefined;
  }

  /** The current instructions for a launch, resume or context compaction. */
  launchInstructions(inProject: boolean, tracksTurns: boolean): string {
    return [
      agentInstructionsText(this.config(), { tracksTurns }),
      inProject ? PROJECT_LAUNCH_RULE : '',
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  /**
   * Writes the instructions of the settings for the session that `command` starts, with the
   * project launch rule last for a project session, and gives the shell-quoted words, with a space
   * before them, that hand them to its agent. Empty when the agent takes no instructions, when
   * they are empty, or when the file cannot be written: the agent then starts without them.
   */
  private instructionArgs(sessionId: string, command: string): string {
    this.messageCodes.delete(sessionId);
    const instructions = instructionsFor(command, this.shellName());
    if (!this.instructionsDir || !instructions) return '';
    const file = join(this.instructionsDir, `${sessionId}.md`);
    try {
      const text = [
        instructions.labelsMessages ? messageRule(this.newMessageCode(sessionId)) : '',
        this.launchInstructions(!!this.projects?.projectOf(sessionId), instructions.tracksTurns),
      ]
        .filter(Boolean)
        .join('\n\n');
      if (!text) {
        rmSync(file, { force: true });
        return '';
      }
      makePrivateDir(this.instructionsDir);
      writeFileSync(file, `${text}\n`, { mode: 0o600 });
    } catch (error) {
      this.messageCodes.delete(sessionId);
      process.stderr.write(`cannot write the instructions of session ${sessionId}: ${error}\n`);
      return '';
    }
    return ` ${instructions.args(file).map(shellQuote).join(' ')}`;
  }

  private launchCommand(sessionId: string, command: string, model: string, prompt = '') {
    const instructions = this.instructionArgs(sessionId, command);
    const shell = this.shellName();
    const session = this.get(sessionId);
    const isolated = this.inUntrustedCode(session.cwd);
    const untrusted = isolated
      ? (instructionsFor(command, shell)?.untrustedCodeArgs(this.cliCommand) ?? [])
      : [];
    const url = isolated ? undefined : this.mcpUrl?.();
    const hosted = url
      ? {
          command,
          shell,
          env: this.env,
          cli: this.cliCommand,
          url,
          configDir: session.configDir,
          model,
          prompt,
          instructions,
        }
      : undefined;
    const words = (args: string[]) => args.map((word) => ` ${shellQuote(word)}`).join('');
    const assembled = addAgentArguments(
      command,
      model + instructions + words(untrusted) + prompt,
      shell,
    );
    const flags = codexLaunchArgs(assembled, shell);
    return {
      command: addAgentArguments(assembled, words(flags), shell),
      hosted,
    };
  }

  private requireIsolatedLaunch(
    agent: string,
    command: string,
    model?: string,
    prompt?: string,
  ): void {
    // Even a direct Claude command can load repository settings with extra flags.
    const words = command.match(/("[^"]*"|'[^']*')(?= |$)|[^ ]+/g) ?? [];
    const [program, ...args] = words;
    const resume = args.length === 2 && args[0] === '--resume' && /^\w[\w-]*$/.test(args[1]!);
    if (
      this.isCodex(agent) ||
      !instructionsFor(command, this.shellName()) ||
      !program ||
      !isDirectClaude(program) ||
      (args.length > 0 && !resume) ||
      (model !== undefined && model !== '--model {model}') ||
      (prompt !== undefined && !['{prompt}', '-- {prompt}'].includes(prompt))
    )
      throw new RpcError(
        'Use a direct Claude command to isolate project settings in an untrusted review.',
        'invalid',
      );
  }

  /**
   * True when the folder of the session is in a worktree that a session created for code
   * that the owner does not trust, also when another session created it.
   */
  private inUntrustedCode(folder: string): boolean {
    const cwd = realPathOrSame(folder);
    return this.store
      .listSessions()
      .some(
        (session) =>
          session.createdWorktree?.untrustedCode &&
          isWithin(realPathOrSame(session.createdWorktree.path), cwd),
      );
  }

  private newMessageCode(sessionId: string): string {
    const code = randomUUID().slice(0, 8);
    this.messageCodes.set(sessionId, code);
    return code;
  }

  private removeInstructions(sessionId: string): void {
    if (!this.instructionsDir) return;
    try {
      rmSync(join(this.instructionsDir, `${sessionId}.md`), { force: true });
    } catch {
      // A file that stays holds only the owner's own settings, and the next start replaces it.
    }
  }

  /** How to start the owner's shell in the terminal `terminalId`: on Windows, Git Bash. */
  private shellCommand(terminalId: string): Pick<SpawnOptions, 'shell' | 'args' | 'stateFile'> {
    if (process.platform !== 'win32') return { shell: this.ownShell(), args: ['-i'] };
    const shell = findGitBash(this.env);
    const { rcFile, stateFile } = shellStateFiles(this.shellStateDir, terminalId, true);
    return { shell, args: ['--rcfile', rcFile.replaceAll('\\', '/'), '-i'], stateFile };
  }

  shellName(): string {
    return process.platform === 'win32' ? 'bash' : basename(this.ownShell());
  }

  private isCodexCommand(command: string): boolean {
    return codexCommand(command, this.shellName()).matches;
  }

  private ownShell(): string {
    return this.env.SHELL || '/bin/bash';
  }

  /**
   * Both kinds of terminal pass their owner to background programs. Only the agent gets
   * SESSIONHUB_SESSION, so a Claude in a shell tab can report a session of its own.
   */
  private terminalEnv({ sessionId, kind }: TerminalRecord): Record<string, string> {
    const env = {
      ...childEnv(this.env),
      SESSIONHUB_PROCESS_OWNER: sessionId,
      ...(kind === 'agent' ? { SESSIONHUB_SESSION: sessionId } : {}),
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
    };
    return kind === 'agent' && this.gitHooksDir ? hookEnv(env, this.gitHooksDir) : env;
  }

  /** The variables that bring the first prompt to the agent. */
  private promptEnv(prompt: string): Record<string, string> {
    const exclusion = process.platform === 'win32' ? excludePrompt(childEnv(this.env), prompt) : {};
    return { SESSIONHUB_PROMPT: prompt, ...exclusion };
  }

  /** Reopen shares a queue with archive. Only the initial launch can wait here. */
  private pendingStop(sessionId: string) {
    return this.stopScan(sessionId) ?? this.archiving.get(sessionId);
  }

  private mayLaunch(sessionId: string): boolean {
    if (this.stopping || this.closing.has(sessionId)) return false;
    const session = this.store.getSession(sessionId);
    return !!session && session.state !== 'archived' && session.state !== 'ended';
  }

  private async startAgentTerminal(
    session: SessionRecord,
    { command, hosted }: { command: string; hosted: HostedLaunch | undefined },
    extraEnv: Record<string, string> = {},
    action: 'start' | 'reopen' = 'start',
  ): Promise<void> {
    const record: TerminalRecord = {
      id: randomUUID(),
      sessionId: session.id,
      kind: 'agent',
      title: session.agent,
      cwd: session.cwd,
    };
    const shell = this.shellCommand(record.id);
    this.store.insertTerminal(record);
    this.launches.set(record.id, {
      command,
      shell: this.shellName(),
      hasMessageRule: this.messageCodes.has(session.id),
    });
    const history = terminalHistoryOf(command);
    if (history) this.histories.set(record.id, history);
    this.host.spawn({
      family: this.family(record.sessionId),
      id: record.id,
      ...shell,
      cwd: session.cwd,
      env: { ...this.terminalEnv(record), ...extraEnv },
    });
    // Typing the command into the user's own shell applies the shell profile,
    // direnv and shell functions that choose the agent's configuration.
    await this.host.waitForOutput(record.id, 3000);
    if (action === 'start') {
      let pending;
      while ((pending = this.pendingStop(session.id))) await pending;
    }
    // Keep exec in a foreground job so that the terminal can still tell it from an idle shell.
    const { foreground } = codexCommand(command, basename(shell.shell));
    if (foreground) {
      // Evaluate the quoted profile inside the existing shell, including its local variables.
      command = basename(shell.shell) === 'fish' ? foreground : `( eval ${shellQuote(command)} )`;
    }
    // The normal stop or archive closes the shell.
    if (this.mayLaunch(session.id) && this.host.isAlive(record.id)) {
      const launch =
        hosted && prepareMcpLaunch(hosted, command, this.shellStateDir, record.id, shell.stateFile);
      if (launch) this.mcpCallers.set(launch.token, { record, launch });
      this.host.write(record.id, (launch?.command ?? command) + '\r');
    }
    terminalsChanged(this.notifier, this.store, session.id);
    // A running agent takes replies to review threads, which changes their firstReply.
    changesChanged(this.notifier, this.store, session.id);
  }

  private spawnShell(record: TerminalRecord): void {
    this.host.spawn({
      family: this.family(record.sessionId),
      id: record.id,
      ...this.shellCommand(record.id),
      cwd: record.cwd,
      env: this.terminalEnv(record),
    });
  }

  private onTerminalExit(terminalId: string): void {
    for (const [token, { record, launch }] of this.mcpCallers)
      if (record.id === terminalId) {
        launch.remove();
        this.mcpCallers.delete(token);
      }
    this.histories.delete(terminalId);
    this.launches.delete(terminalId);
    this.continuations.delete(terminalId);
    this.inboxes.delete(terminalId);
    this.drafts.forget(terminalId);
    this.heldKeys.delete(terminalId);
    this.waitsForDraft.delete(terminalId);
    let terminal: TerminalRecord;
    try {
      terminal = this.findTerminal(terminalId);
    } catch {
      return;
    }
    if (terminal.kind === 'agent') {
      const session = this.store.getSession(terminal.sessionId);
      const scan = this.closing.get(terminal.sessionId);
      if (!this.stopping && session && typeof scan !== 'string' && session.state !== 'archived') {
        void this.queueStop(session.id, async () => {
          if (scan && (await scan) === 'closing') return;
          // A reopen can replace the agent while its old terminal closes.
          if (this.agentTerminal(session.id)?.id !== terminalId) return;
          await this.stopNow(session.id, 'Ended');
        }).catch((error: Error) => {
          process.stderr.write(`could not end session ${session.id}: ${error.message}\n`);
        });
      }
      this.notifier.changed('sessions');
      changesChanged(this.notifier, this.store, terminal.sessionId);
    }
    terminalsChanged(this.notifier, this.store, terminal.sessionId);
  }
}
