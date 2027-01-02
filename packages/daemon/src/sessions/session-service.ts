import { hookEnv } from '../worktrees/hooks.ts';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type {
  Config,
  CreatedWorktree,
  CreateSessionParams,
  HookEventParams,
  RestartStatus,
  ServerRestart,
  Session,
  Terminal,
  TerminalHistory,
  SessionState,
} from '@sessionhub/protocol';
import {
  agentArguments,
  agentInstructionsText,
  agentPrompt,
  addAgentArguments,
  claudeCommand,
  codexCommand,
  DEFAULT_AGENTS,
  hasCompletedDependencies,
  isAgyCheck,
  isAgyCommand,
  isAgyExecutableName,
  isOneShotAgent,
  modelTemplate,
  profileCommands,
  RpcError,
  resolveWorktreeSettings,
} from '@sessionhub/protocol';
import { shellQuote, type CliCommand } from '@sessionhub/protocol/node';
import { windowsProcessExit, type WindowsProcess } from '@sessionhub/protocol/windows';
import {
  watchStoppedGemini,
  geminiIdle,
  geminiServerRunning,
  stopGemini,
} from '../agents/gemini-stop.ts';
import { supportsGeminiMessages } from '../agents/gemini-inbox.ts';
import { GeminiQueue, type GeminiNews } from '../agents/gemini-queue.ts';
import { GeminiAdapter } from '../agents/gemini-adapter.ts';
import { geminiSettings } from '../agents/gemini-status.ts';
import {
  hasCheckOption,
  interpreterIdentity,
  isGeminiCheck,
  isGitBatch,
  isHeadlessClient,
  isInterpreter,
  isProfileCheck,
  mayRunMcpLauncher,
} from '../agents/gemini-process.ts';
import { codexLaunchPrompt } from '../agents/codex-events.ts';
import { terminalHistoryOf } from '../agents/terminal-history.ts';
import { preparerFor } from '../agents/worktree-preparers.ts';
import { codexInbox, type AgentLaunch } from '../agents/inbox-of.ts';
import { instructionsFor, isDirectClaude } from '../agents/launch-instructions.ts';
import { PROJECT_LAUNCH_RULE } from '../agents/project-skill.ts';
import { GeminiServer } from '../agents/gemini-server.ts';
import { watchGeminiExit } from '../agents/gemini-exit.ts';
import { checkedModel, modelArgs } from '../agents/model-args.ts';
import { removeAllCiLogs } from '../review/ci-logs.ts';
import { expandHome, fillTemplate, literalFolder } from '../config.ts';
import {
  gitEntryAbove,
  isSeparateMainCheckout,
  repository,
  unpinCommits,
  withGitSignal,
} from '../git/git.ts';
import { reviewRefs } from '../review-sessions/pinned-diff.ts';
import {
  changesChanged,
  gitChanged,
  overviewChanged,
  terminalsChanged,
  worktreesChanged,
  type Notifier,
} from '../notifier.ts';
import { makePrivateDir } from '../private-dir.ts';
import {
  AGY_READ_ATTEMPTS,
  readProcesses,
  linuxProcess,
  antigravityProcesses,
  runsBackgroundCommands,
  type ProcessRow,
} from '../pty/background-commands.ts';
import type { Autopilot } from '../projects/autopilot.ts';
import type { ProjectService, StepReservation } from '../projects/project-service.ts';
import { findGitBash } from '../pty/git-bash.ts';
import { isCodexOrClaude, ProcessFamily, trackSessionPrograms } from '../pty/session-programs.ts';
import {
  excludePrompt,
  readShellJob,
  readShellState,
  shellStateFiles,
} from '../pty/shell-state.ts';
import type { SpawnOptions, TerminalHost } from '../pty/terminal-host.ts';
import type { PendingComment, SessionRecord, Store, TerminalRecord } from '../store/store.ts';
import { childEnv, spawnDetached } from './child-process.ts';
import { RepositoryNames } from './repository-names.ts';
import { ANY_CONTROL_CHARACTER, SOFT_NEWLINE, SUBMIT, toInputText } from './terminal-input.ts';
import { DraftTracker, KITTY_ENTER } from './draft-tracker.ts';
import type { PullRequestNews } from '../review/review-service.ts';
import { takesInput } from '../review/takes-input.ts';
import type { AgentInbox } from '../agents/agent-inbox.ts';
import {
  prepareMcpLaunch,
  removeOldMcpLaunches,
  type HostedLaunch,
  type McpLaunch,
} from '../agents/mcp-launch.ts';
import { CodexInbox } from '../agents/codex-inbox.ts';
import { codexLaunchArgs } from '../agents/codex-launch.ts';
import { labelled, messageRule, type MessageLabel } from '../agents/message-label.ts';
import {
  captureCheckoutForRemoval,
  captureFolder,
  captureLinkedCheckout,
  createSessionWorktree,
  recoverRegistration,
  registrationLockFolder,
  type SessionWorktree,
  type WorktreeRegistration,
  sessionMarkerFile,
  siblingCheckoutIdentity,
  trustIdentity,
  worktreeTrust,
} from '../worktrees/session-worktree.ts';
import { isHeldOpen, processFolders, sessionUsesFolder } from '../worktrees/folders-in-use.ts';
import { removeUnusedWorktree } from '../worktrees/remove-unused.ts';
import type { IgnoredFileSelection } from '../worktrees/copy-ignored-files.ts';
import { isWithin, realPath, realPathOrSame } from '../fs/folders.ts';

export interface SessionServiceOptions {
  codexReconnected?: (sessionId: string, threadId: string) => void;
  confirmComment?: (id: number, pending: PendingComment) => void;
  geminiCommentAccepted?: (sessionId: string) => void;
  hasReadItem?: (key: string) => boolean;
  geminiNews?: GeminiNews;
  canRetryFeedback?: (sessionId: string, requests: PendingComment[]) => boolean | 'wait';
  projectWakes?: () => Pick<
    Autopilot,
    'canWake' | 'reserveWake' | 'reservedWake' | 'canReopenPrompt'
  >;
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
  geminiCallback?: CliCommand;
  mcpUrl?: () => string | undefined;
  /**
   * Takes the first snapshot of the main checkout of a session that starts in a new
   * session worktree. The agent starts when the promise settles.
   */
  seeMainCheckout?: (session: SessionRecord) => Promise<void>;
  /** Drops the watch of the main checkout of an archived session. */
  forgetMainCheckout?: (sessionId: string) => void;
  /** Runs after a session is archived in the store. */
  forgetFeedback?: () => void;
  /** Lists the current folder of each process, or rejects. Tests replace it. */
  processFolders?: () => Promise<string[]>;
  /** Adds the worktrees that a marker gives to the session to its declared folders. */
  claimWorktrees?: (session: SessionRecord) => Promise<void>;
  /**
   * Deletes the refs that pin the commits of the review of an archived review session, in
   * order with the other changes of the review. Without it, the archive deletes them at once.
   */
  unpinReview?: (sessionId: string) => Promise<void>;
  /** Whether what the agent of a review session waits for is over, so that the apps show it idle. */
  isReviewWaitOver?: (session: SessionRecord) => boolean;
}

/** A slow start with many MCP servers takes seconds, and a prompt can wait forever. */
export const START_REPORT_MS = 60_000;
const START_NOTICE = 'The agent has not checked in. Its terminal can show a login or trust prompt.';
const SHELL_PROMPT_NOTICE =
  'The shell may have split an argument into a task. This session holds a project slot. Check the terminal. If the agent is idle with no queued work, stop the session. Quote variables such as "$MODEL" to pass a single value.';
const resumeNotice = (agent: 'Claude' | 'Codex') =>
  `${agent} has not confirmed a turn since restart. This session holds a project slot. Check ${agent} in this terminal. Send a prompt only if ${agent} is running, idle and has no queued work.`;

/**
 * Whether no hook of the agent arrived since its start. A session that the daemon reopens after
 * a restart is idle or waits until then.
 */
const awaitsReport = ({ hooksSeen, state, attentionKind }: Session): boolean =>
  !hooksSeen &&
  (state === 'starting' ||
    state === 'idle' ||
    state === 'waiting' ||
    // A review can ask for the owner before the agent reports.
    (state === 'needs_you' && attentionKind === 'review'));

/** An agent that must report after its start. */
interface UnreportedStart {
  terminalId: string;
  restoredPrompt: string | undefined;
  uncertainPrompt: boolean;
  onFailure: ((message: string) => void) | undefined;
  at: number;
  overdue: boolean;
  /** The command starts the agent with `exec`, which can replace the shell. */
  execs: boolean;
  /** Whether the terminal ran a job since the start. */
  ran: boolean;
  /** The process group of the first such job, or null while it is unknown. */
  group: number | null;
}

const withStartNotice = <T extends Session>(session: T, notice: string): T => ({
  ...session,
  state: 'needs_you',
  attention: notice,
  attentionKind: 'startup',
  attentionOptions: null,
  waitingSince: null,
});

/** Leave time for terminal teardown before the CLI's ten-second stop timeout. */
const SETTLE_STARTS_MS = 4000;

/** How long one list of processes answers restart checks. Reading /proc costs milliseconds. */
const PROCESSES_FRESH_MS = 2000;

const geminiKey = (id: string) => 'gemini-conversation:' + id;
const pendingLaunchKey = (id: string) => `pendingSiblingLaunch:${id}`;
const initialPromptKey = (id: string) => `projectInitialPrompt:${id}`;
/** The PATH that the hooks of the last Codex in the session gave. */
const codexPathKey = (id: string) => `codexPath:${id}`;
const siblingCheckoutKey = (id: string) => `pendingSiblingCheckout:${id}`;
const pendingTrustKey = (id: string) => `pendingWorktreeTrust:${id}`;
const untrustedWorktreeKey = (path: string) => `untrustedWorktree:${path}`;

function promptArgs(template = '{prompt}'): string {
  // Keep the prompt out of the shell's line editor and history.
  return ' ' + template.replaceAll(/(["']?)\{prompt\}\1/g, '"$SESSIONHUB_PROMPT"');
}

/** The largest start prompt, in bytes. Linux refuses a larger variable at exec. */
export const PROMPT_LIMIT_BYTES = 100 * 1024;

function copyFailure(error: unknown): never {
  const message = error instanceof Error ? error.message : String(error);
  throw new RpcError(`Could not copy ignored files: ${message}`, 'worktree_failed');
}

function noteCopies(notes: string[], copied: string[], notIgnored: string[]): void {
  if (copied.length) notes.push(`Copied from the main checkout: ${copied.join(', ')}`);
  if (notIgnored.length)
    notes.push(
      `Did not copy, because the session worktree does not ignore them: ${notIgnored.join(', ')}`,
    );
}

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

/** The most levels of sessions that agents can start below a top-level session. */
export const MAX_NESTING = 3;
/** The most child sessions of one session that run at the same time. */
export const MAX_LIVE_CHILDREN = 10;

/** The name of a program without its folder, and without the `-` of a login shell. */
function programName(path: string): string {
  return basename(path).replace(/^-/, '');
}

const shellProgram = /^(?:sh|bash|dash|zsh|ksh|fish|t?csh)$/;

function profileAgent(program: string, args: string[]) {
  if (program === 'claude' || program === 'codex') return { agent: program, args } as const;
  for (const [index, arg] of args.entries()) {
    const match = /(?:^|\/)(claude(?:-code)?|codex)(?:@[^/]*)?$/.exec(arg);
    if (match)
      return {
        agent: match[1] === 'codex' ? 'codex' : 'claude',
        args: args.slice(index + 1),
      } as const;
  }
}

function mayReuseConversation(command: string) {
  const commands = profileCommands(command);
  if (!commands?.length) return true;
  return commands.some(({ program, args }) => {
    if (args.some((arg) => /\$\{?[@*0-9]/.test(arg))) return true;
    const launch = profileAgent(program, args);
    const options = launch ? agentArguments(launch.agent, launch.args) : args;
    for (const arg of options) {
      if (
        arg === 'resume' ||
        arg === 'fork' ||
        /^(?:--continue|--resume|--fork-session|--session-id|--from-pr|--conversation)(?:=|$)/.test(
          arg,
        ) ||
        (launch?.agent === 'claude' && /^-p*[cr]/.test(arg))
      )
        return true;
    }
    return false;
  });
}

function otherProfileCommand(
  command: string,
  names: (string | null | undefined)[],
  agent: string,
  job?: ForegroundJob,
) {
  const commands = profileCommands(command);
  if (!commands) return undefined;
  if (commands.length < 2) return false;
  const checks = new Set<string>();
  const programs = commands.filter(({ program, args }) => {
    if (hasCheckOption(program, args)) {
      checks.add(program);
      return false;
    }
    if (
      !program ||
      (program === 'nvm' && args[0] === 'use') ||
      (isAgyExecutableName(program) && (isAgyCheck(args, 0) || !isAgyCommand(command)))
    )
      return false;
    return true;
  });
  const setup = [
    'cd',
    'pwd',
    'which',
    'type',
    'hash',
    'true',
    'false',
    'test',
    '[',
    '[[',
    'echo',
    'printf',
    'read',
    'export',
    'set',
    'shopt',
    'unset',
    '.',
    'source',
    'git',
    'mkdir',
    'sleep',
  ];
  const targets = programs.filter(({ program }) => program === agent || !setup.includes(program));
  const live = names.flatMap((name) => (name ? [programName(name)] : []));
  const first = targets[0];
  const target = first && live.includes(first.program) ? first : undefined;
  for (const { program, pipeline } of targets) {
    if (program === target?.program || !live.includes(program)) continue;
    if (!pipeline || pipeline !== target?.pipeline) return true;
  }
  if (
    (!target || checks.has(target.program)) &&
    live.some((name) => checks.has(name)) &&
    (!job ||
      [...job.members.values()].some(
        (row) => row.name && checks.has(row.name) && isProfileCheck(row.pid, row.name) !== false,
      ))
  )
    return true;
  if (target)
    return targets.some((other) => other !== target && other.program === target.program)
      ? undefined
      : false;
  if (programs.some(({ program }) => live.includes(program))) return true;
  if (live.length === 1 && shellProgram.test(live[0]!)) return true;
  return targets.length > 1 ? undefined : false;
}

function pinWindowsClients(handles: DisposableStack) {
  const pinned = new Set<number>();
  const pin = (row: WindowsProcess) => {
    if (!isAgyExecutableName(row.name) && !isCodexOrClaude(row)) return;
    try {
      handles.use(windowsProcessExit(row.pid));
      pinned.add(row.pid);
    } catch {
      // Without a handle spanning both scans, the retry may see a replacement.
    }
  };
  return { pin, pinned };
}

interface JobCheck {
  blocked: boolean | null;
  jobUnchanged?: () => boolean;
  group?: number;
  clients?: Map<number, string | undefined>;
  recipients?: Map<number, ProcessRow>;
  shellControl?: ProcessRow;
}

type Recipient = ProcessRow & { invocation?: string | null };

interface ForegroundJob {
  pid: number;
  members: Map<number, Recipient>;
  hasHelper: boolean;
}

function sameLinuxProcess({ pid, started }: ProcessRow) {
  return process.platform === 'linux' && started && linuxProcess(pid)?.started === started;
}

function standardInput(row: ProcessRow) {
  if (!sameLinuxProcess(row)) return;
  try {
    const input = readlinkSync(`/proc/${row.pid}/fd/0`);
    if (input === '/dev/null') return 'disconnected';
    return /^\/dev\/(?:pts\/\d+|tty\w*|console)$/.test(input) ? 'terminal' : 'redirected';
  } catch {
    return;
  }
}

function shellChildren(rows: ProcessRow[], interactive: number | null, shellStart?: string) {
  // Windows keeps the original parent ID after exit. Git Bash can reuse that ID.
  return rows.filter(
    (row) =>
      row.ppid === interactive &&
      !row.zombie &&
      (!shellStart || !row.started || BigInt(row.started) >= BigInt(shellStart)),
  );
}

function foregroundMembers(
  rows: ProcessRow[],
  roots: ProcessRow[],
  throughUnreadableHelper?: Set<number>,
) {
  return new Map(
    roots.flatMap((root) => [...foregroundJob(rows, root, throughUnreadableHelper).members]),
  );
}

function foregroundJob(
  rows: ProcessRow[],
  job: ProcessRow,
  throughUnreadableHelper?: Set<number>,
): ForegroundJob {
  const children = Map.groupBy(rows, (row) => row.ppid);
  const members = new Map<number, Recipient>();
  let hasHelper = false;
  const roots = new Set([job]);
  if (job.pgid > 0) {
    // Pipeline stages can be siblings of the group leader.
    const group = rows.filter((row) => row.pgid === job.pgid && !row.zombie);
    const pids = new Set(group.map((row) => row.pid));
    for (const row of group) if (!pids.has(row.ppid)) roots.add(row);
  }
  const pending = [...roots].map((row) => ({
    row,
    started: row.started,
    needsTerminalCheck: false,
  }));
  while (pending.length) {
    const { row, started, needsTerminalCheck } = pending.pop()!;
    if (row.zombie || row.pgid !== job.pgid || members.has(row.pid)) continue;
    const script = runsScript(row);
    const client = row.name === 'claude' || row.name === 'codex' ? row.name : undefined;
    if (!client || script) {
      for (const child of children.get(row.pid) ?? []) {
        if (
          process.platform === 'win32' &&
          started &&
          child.started &&
          BigInt(child.started) < BigInt(started)
        )
          continue;
        pending.push({
          row: child,
          started: child.started ?? started,
          needsTerminalCheck:
            needsTerminalCheck ||
            (process.platform === 'win32' && !row.started && isHelper(row.name)),
        });
      }
      children.delete(row.pid);
    }
    if (!roots.has(row)) {
      if (isHelper(row.name)) {
        if (row.name !== 'git' || !isGitBatch(row.pid)) hasHelper = true;
        continue;
      }
      const input = standardInput(row);
      if (!client && input === 'disconnected') continue;
      if (client && input && input !== 'terminal' && isHeadlessClient(row.pid, client)) continue;
    }
    if (needsTerminalCheck) throughUnreadableHelper?.add(row.pid);
    members.set(
      row.pid,
      script && row.started && process.platform !== 'win32'
        ? { ...row, invocation: interpreterIdentity(row.pid) }
        : row,
    );
  }
  return { pid: job.pid, members, hasHelper };
}

function runsScript(job: ProcessRow) {
  if (isInterpreter(job.name ?? '')) return true;
  if (!sameLinuxProcess(job)) return false;
  try {
    // Linux can report the script name in stat and its interpreter in exe.
    return isInterpreter(basename(readlinkSync(`/proc/${job.pid}/exe`)));
  } catch {
    return false;
  }
}

function isHelper(name: ProcessRow['name']) {
  return name === 'git' || name === 'rg' || name === 'sleep';
}

function replacedClient(previous: ForegroundJob, current: ForegroundJob) {
  if (previous.pid !== current.pid) return true;
  for (const [pid, before] of previous.members) {
    const after = current.members.get(pid);
    if (
      !after ||
      before.started !== after.started ||
      before.name !== after.name ||
      before.stackStart !== after.stackStart ||
      before.invocation !== after.invocation
    )
      return true;
  }
  return false;
}

/** Shows only the fields of a session record that clients use. */
export function publicSession(record: SessionRecord): Session {
  const {
    ancestors: _ancestors,
    independentOrigin: _independentOrigin,
    titleBy: _titleBy,
    titleSettled: _titleSettled,
    createdWorktree: _createdWorktree,
    ...session
  } = record;
  return session;
}

/** Options of a session start that only the daemon gives, not a client. */
export interface InternalCreateOptions {
  /**
   * Caller of spawn_independent_session. The new session has no parent, so do not set
   * `parentId` with it. The start counts against the original tree of the caller.
   */
  siblingOf?: string;
  copyWarnings?: string[];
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
  decisionReview?: { current: () => boolean; onFailure: () => void };
  /** The project steps that the session takes when it joins `projectId`. */
  steps?: StepReservation;
  /** Check again just before placement and launch. Only the daemon can authorize an automatic start. */
  autopilot?: {
    prompt: string;
    current: (sessionId?: string) => boolean;
    onFailure: (message: string) => void;
  };
}

export interface SendOptions {
  label: MessageLabel;
  signal?: AbortSignal;
  commentId?: number;
  localComment?: string;
  questionId?: string;
  pendingPrompt?: () => Promise<void> | undefined;
  manualFixBody?: string;
  autoFixRequests?: () => Array<{ id: number; pending: PendingComment }>;
  feedbackBatch?: string;
  discussion?: { key: string; ref: string };
  expireOnRestart?: boolean;
  ciResult?: { key: string; version: string; foundAt: number };
  prNews?: PullRequestNews[];
  projectNote?: () =>
    { projectId: string; changeId?: string; decisionAnswer?: boolean } | undefined;
  /** Runs before returning false for a lost inbox reply or a Gemini send still pending at Stop. */
  onUnconfirmed?: () => void;
  /** Tells, just before each try to send the message, if it still has to go out. */
  ready?: () => boolean;
  canSubmit?: () => boolean;
  /** Stages private Gemini replies at enqueue and other requests just before submission. */
  beforeSubmit?: (viaInbox?: boolean) => void;
  /** Rolls back staging when the inbox refuses a send or the terminal withholds Enter. */
  onInboxRejected?: () => void;
  /** Let the caller try other work instead of waiting for terminal input. */
  returnOnInboxRejection?: boolean;
  inboxOnly?: boolean;
  /** Runs when the inbox accepts the message or the terminal writes Enter, before the next message can start. */
  onSubmitted?: () => void;
}

interface StartingSibling {
  createdWorktree: CreatedWorktree | null;
  worktrees: { path: string; marked: string | null }[];
  unchanged: () => boolean;
  claim: (() => false | (() => void)) | undefined;
}

function claimAtLaunch(
  path: string,
  marker: NonNullable<Awaited<ReturnType<typeof sessionMarkerFile>>>,
  marked: string | null,
  id: string,
): StartingSibling['claim'] {
  return () => {
    const checkout = captureLinkedCheckout(path);
    if (!marker.replace(marked, id)) return false;
    return () => {
      if (checkout.unchanged()) marker.replace(id, marked);
    };
  };
}

function gitLayout(folder: string) {
  const entries = [];
  try {
    for (let root = folder; ; root = dirname(root)) {
      const entry = lstatSync(join(root, '.git'), { bigint: true, throwIfNoEntry: false });
      if (entry) {
        const { dev, ino, birthtimeNs } = entry;
        const fileChangedAt = entry.isDirectory() ? null : entry.ctimeNs.toString();
        entries.push({ root, identity: [dev, ino, birthtimeNs].join(':'), fileChangedAt });
      }
      if (dirname(root) === root) return entries;
    }
  } catch {
    return null;
  }
}

function siblingIdentity(cwd: string, worktrees: string[]) {
  const layout = gitLayout(cwd);
  if (!layout) return null;
  const roots = layout.filter((entry) => entry.fileChangedAt !== null).map((entry) => entry.root);
  const checkout = siblingCheckoutIdentity(cwd, roots);
  return checkout && { ...checkout, layout, worktrees };
}

/** How long sendToAgent waits after the text before it presses Enter, and after the Enter. */
export const SUBMIT_DELAY_MS = 300;

/** How often, and how many times, a reopen looks whether the resumed Codex runs. */
const RESUME_CHECK_MS = 200;
const RESUME_CHECKS = 100;

/**
 * Whether Clear in the Done group applies to a session that is idle or ended: its report is not
 * cleared, or it is an open review whose pull request ended.
 */
function awaitsClear({ done, review, state }: Pick<SessionRecord, 'done' | 'review' | 'state'>) {
  return done?.clearedAt === null || (!!review?.ended && state !== 'ended');
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref());

interface SavedProjectPrompt {
  projectId: string;
  stepIds: string[];
  instructions?: string | null;
  conversation: string | null;
  automatic?: true;
  submitted?: true;
  refused?: true;
}

type Interrupted = string | SavedProjectPrompt;

const awaitingPrompt = ({ state, attentionKind }: Session) =>
  state === 'idle' || (state === 'needs_you' && attentionKind === 'review');

interface ShellLaunch {
  command: string;
  hosted: HostedLaunch | undefined;
  gemini: boolean;
  beforeSubmit?: () => void;
}

interface Continuation {
  conversation: string;
  queued: boolean;
  initial?: SavedProjectPrompt;
  retry?: { delay: number };
  geminiReady?: () => boolean | 'wait';
}

type StopScan = 'closing' | 'skipped' | 'failed';

interface GeminiWatch {
  connected: (() => Promise<boolean>) | undefined;
  inUse(): boolean;
}

const isLive = ({ state }: { state: SessionState }) =>
  ['starting', 'working', 'needs_you', 'idle', 'waiting'].includes(state);

/** Starts, stops and reopens sessions, and runs their terminals. */
export class SessionService {
  private loggedUnreadableGroups = false;
  /** The message that each agent terminal types now, by terminal id. */
  private readonly typing = new Map<string, Promise<void>>();
  /** The last message that waits to go out to each agent terminal, by terminal id. */
  private readonly messages = new Map<string, Promise<boolean>>();
  /** Where the agent in each agent terminal takes messages, by terminal id. */
  private readonly inboxes = new Map<string, AgentInbox>();
  private readonly inboxSubmissions = new Set<Promise<boolean>>();
  private readonly drafts = new DraftTracker();
  /** The keys of the owner that wait until a message is submitted, by terminal id. */
  private readonly heldKeys = new Map<string, string[]>();
  /** What waits for the draft in each agent terminal, as the activity log names it. */
  private readonly waitsForDraft = new Map<string, Set<string>>();
  /** Wakes each message that waits, when a session changes. */
  private readonly wakes = new Set<() => void>();
  /** The code that the agent of each session knows the messages of sessionhub by. */
  private readonly messageCodes = new Map<string, string>();
  private readonly recovering = new Set<string>();
  private readonly deferredReopens = new Map<string, SavedProjectPrompt>();
  private readonly continuations = new Map<string, Continuation>();
  private readonly codexReconnected: SessionServiceOptions['codexReconnected'];
  readonly gemini: GeminiAdapter;
  readonly geminiMessages: GeminiQueue;
  readonly projectWakes: SessionServiceOptions['projectWakes'];
  /** How the agent of each agent terminal was started, by terminal id. */
  private readonly launches = new Map<
    string,
    AgentLaunch & {
      group?: number | null;
      stateFile?: string | undefined;
      job?: ForegroundJob;
      clientChanged?: boolean;
      message?: { recipient?: ForegroundJob; changed?: boolean };
      checkedKeys?: boolean;
      firstKeys?: {
        keys: string[];
        initial?: Omit<JobCheck, 'blocked' | 'jobUnchanged'>;
        changed: boolean;
      };
    }
  >();
  private readonly blockedAutoFix = new WeakSet<AgentLaunch>();
  private readonly geminiObservations = new WeakMap<AgentLaunch, symbol>();
  private readonly uncheckedLaunches = new Set<string>();
  private readonly geminiScans = new Map<Promise<unknown>, Set<string>>();
  /** The agents that did not report after their start, by session id. */
  private readonly unreported = new Map<string, UnreportedStart>();
  /** How to move through the history of the agent in each agent terminal, by terminal id. */
  private readonly histories = new Map<string, TerminalHistory>();
  private readonly repositories: RepositoryNames;
  private readonly geminiServer = new GeminiServer();
  private readonly geminiExits = new Map<string, ReturnType<typeof watchGeminiExit>>();
  private readonly recordPermissionAnswer: NonNullable<
    SessionServiceOptions['recordPermissionAnswer']
  >;
  private readonly store: Store;
  private readonly host: TerminalHost;
  private readonly notifier: Notifier;
  private readonly config: () => Config;
  private readonly env: NodeJS.ProcessEnv;
  private readonly readProcesses: typeof readProcesses;
  private readonly gitHooksDir: string | null;
  private readonly seeMainCheckout: ((session: SessionRecord) => Promise<void>) | null;
  private readonly forgetMainCheckout: ((sessionId: string) => void) | null;
  private readonly forgetFeedback: (() => void) | null;
  private readonly instructionsDir: string | null;
  private readonly shellStateDir: string;
  private readonly cliCommand: CliCommand;
  private readonly geminiCallback: CliCommand;
  private readonly mcpUrl: (() => string | undefined) | undefined;
  private readonly mcpCallers = new Map<string, { record: TerminalRecord; launch: McpLaunch }>();
  private processRead: { at: number; rows: Promise<ProcessRow[]> } | null = null;
  private loggedUnreadableProcesses = false;
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly archiving = new Map<
    string,
    { count: number; finished: PromiseWithResolvers<void> }
  >();
  private readonly closing = new Map<string, Promise<StopScan> | 'Stopped' | 'Ended'>();
  private readonly remainingPrograms = new Map<string, ProcessFamily>();
  private readonly stops = new Set<Promise<unknown>>();
  /** Reservations for launches that await placement. Children and independent starts have separate limits. */
  private readonly pendingStarts = new Map<string, number>();
  private readonly reopening = new Map<string, string>();
  /** The starts that have not launched their agent, failed or given up yet. */
  private readonly placings = new Set<Promise<unknown>>();
  /** How many calls of whileOpening run. Their sessions can be missing from the store, or show as ended. */
  private opening = 0;
  /** Reopening a session waits for its first launch, including worktree placement. */
  private readonly starts = new Map<string, Promise<void>>();
  /** The `startId` of each session in `starts` whose request gave one. */
  private readonly startIds = new Map<string, string>();
  private readonly startingSiblings = new Map<string, StartingSibling>();
  /** The last admission to each linked worktree, by its real path. */
  private readonly admissions = new Map<string, Promise<unknown>>();
  private readonly creatingWorktrees = new Map<string, string>();
  private readonly registrations = new Map<string, WorktreeRegistration>();
  /**
   * The worktrees being checked for removal, by real path, each with
   * the end of that work. A new session in one of them waits for that end.
   */
  private readonly cleaning = new Map<string, Promise<void>>();
  /** The folders that withFolderInUse holds now, by real path, with the number of holders. */
  private readonly reserved = new Map<string, number>();
  private readonly processFolders: typeof processFolders;
  private readonly claimWorktrees: (session: SessionRecord) => Promise<void>;
  private readonly unpinReviewOf: ((sessionId: string) => Promise<void>) | null;
  private readonly isReviewWaitOver: (session: SessionRecord) => boolean;
  /** True once the daemon stops. The agents that it kills then do not end their sessions. */
  private stopping = false;
  /** Set by `setProjects`: the daemon builds the projects after the sessions. */
  private projects: ProjectService | null = null;
  /** Aborts at beginStop, to stop the creation of session worktrees. */
  private readonly stopSignal = new AbortController();
  private readonly startDeadline = new AbortController();

  private get startsClosed(): boolean {
    return this.startDeadline.signal.aborted;
  }

  constructor(options: SessionServiceOptions) {
    this.codexReconnected = options.codexReconnected;
    this.recordPermissionAnswer =
      options.recordPermissionAnswer ??
      ((_, allow) => ({ state: allow ? 'working' : 'idle', attention: null }));
    this.store = options.store;
    this.host = options.host;
    this.notifier = options.notifier;
    this.gemini = new GeminiAdapter(this.store, this, this.notifier);
    this.notifier.on('changed', ({ topic }) => {
      if (topic === 'sessions') for (const wake of this.wakes) wake();
    });
    this.config = options.config;
    this.env = options.env ?? process.env;
    this.projectWakes = options.projectWakes;
    this.geminiMessages = new GeminiQueue(
      this.store,
      (id) => this.geminiDeliveryStatus(id),
      (id, threadsChanged) => {
        this.statusChanged(id);
        if (threadsChanged) {
          changesChanged(this.notifier, this.store, id);
          gitChanged(this.notifier, this.store, id);
        }
      },
      this.env,
      (delivery) => this.gemini.deliver(delivery),
      options.confirmComment,
      options.canRetryFeedback,
      options.hasReadItem,
      {
        recovered: (id, deliveryId, at) => this.gemini.recoveredSubmission(id, deliveryId, at),
        reportingPermission: (id) => {
          const claim = this.gemini.current(id)?.claim;
          return !!claim?.pending && claim.toolConfirmationPending;
        },
        questionAnswered: (id) => {
          this.gemini.questionAnswered(id);
          this.notifier.changed('sessions');
        },
      },
      options.geminiCommentAccepted,
      options.geminiNews,
      options.projectWakes,
    );
    this.readProcesses = options.readProcesses ?? readProcesses;
    this.gitHooksDir = options.gitHooksDir ?? null;
    this.seeMainCheckout = options.seeMainCheckout ?? null;
    this.forgetMainCheckout = options.forgetMainCheckout ?? null;
    this.forgetFeedback = options.forgetFeedback ?? null;
    this.processFolders = options.processFolders ?? processFolders;
    this.claimWorktrees = options.claimWorktrees ?? (async () => {});
    this.unpinReviewOf = options.unpinReview ?? null;
    this.isReviewWaitOver = options.isReviewWaitOver ?? (() => false);
    this.instructionsDir = options.instructionsDir ?? null;
    this.shellStateDir =
      options.shellStateDir ?? join(tmpdir(), `sessionhub-shells-${process.pid}`);
    this.mcpUrl = options.mcpUrl;
    this.cliCommand = options.cliCommand ?? { command: 'sessionhub', args: [] };
    this.geminiCallback = options.geminiCallback ?? this.cliCommand;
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
      const session = publicSession(record);
      if (repository !== undefined) session.repository = repository;
      const startId = this.startIds.get(record.id);
      if (startId !== undefined) session.startId = startId;
      if (record.needsReopen && this.unconfirmedGemini(record)) session.geminiUnconfirmed = true;
      return session;
    });
  }

  private projectSubmission(session: SessionRecord | null): string | undefined {
    if (!session?.projectId || !session.agentSessionId) return;
    if (this.hasSubmittedPrompt(session)) return 'continuation';
    return this.projectWakes?.().reservedWake(session);
  }

  private awaitingShellPrompt(session: Session, start: UnreportedStart): boolean {
    return (
      start.uncertainPrompt &&
      session.hooksSeen &&
      session.state === 'idle' &&
      !!this.launches.get(start.terminalId)?.initialPromptPending
    );
  }

  private startNotice(session: Session, start: UnreportedStart): string | undefined {
    if (this.projects?.reviews.isReviewer(session.id)) return;
    if (this.awaitingShellPrompt(session, start) && session.attention === null)
      return SHELL_PROMPT_NOTICE;
    if (!start.restoredPrompt) return awaitsReport(session) ? START_NOTICE : undefined;
    if (
      (session.state === 'waiting' || (session.state === 'idle' && session.attention === null)) &&
      this.projectSubmission(this.store.getSession(session.id)) === start.restoredPrompt
    )
      return resumeNotice(this.isCodexSession(session) ? 'Codex' : 'Claude');
  }

  /**
   * The sessions as the apps show them: one whose agent did not report in time after its start
   * needs the owner, unless it already asks for them. The stored state does not change.
   */
  asShown<T extends Session>(sessions: T[]): T[] {
    return sessions.map((session) => {
      if (session.attentionKind === 'question' && this.gemini.ownsSession(session.id))
        return { ...session, questionId: this.geminiMessages.questionId(session.id) };
      const start = this.unreported.get(session.id);
      const notice = start?.overdue && this.startNotice(session, start);
      if (!notice) return session;
      // The attention of a waiting session is what it waits on.
      if (session.state !== 'waiting' && session.attention !== null) return session;
      return withStartNotice(session, notice);
    });
  }

  /** The sessions whose agent did not report in time after its start, with the notice of it. */
  overdueStarts(): SessionRecord[] {
    return [...this.unreported].flatMap(([sessionId, start]) => {
      const session = start.overdue ? this.store.getSession(sessionId) : null;
      const notice = session && this.startNotice(session, start);
      return session && notice ? [withStartNotice(session, notice)] : [];
    });
  }

  /**
   * Alerts the owner when a live agent has not reported after START_REPORT_MS. Can archive
   * failed automatic starts. Call often to tell the agent from a later job in its terminal.
   */
  async expireStarts(now: number): Promise<void> {
    if (this.stopping) return;
    if (this.uncheckedLaunches.size) {
      const starts = [...this.uncheckedLaunches];
      this.uncheckedLaunches.clear();
      await this.scanGeminiJobs(starts);
    }
    if (this.stopping || !this.unreported.size) return;
    await this.refreshAgents();
    if (this.stopping) return;
    const failures: Promise<void>[] = [];
    for (const [sessionId, start] of this.unreported) {
      const session = this.store.getSession(sessionId);
      const due = now - start.at >= START_REPORT_MS;
      const ended =
        !session ||
        (start.restoredPrompt
          ? this.projectSubmission(session) !== start.restoredPrompt
          : !this.awaitingShellPrompt(session, start) &&
            (session.hooksSeen || this.agentExited(start, due)));
      if (ended) {
        this.unreported.delete(sessionId);
        const failure = session && this.archiveFailedAutomaticStart(session, start);
        if (failure) failures.push(failure);
      } else if (start.overdue || !due || !this.startNotice(session, start)) continue;
      else if (!start.restoredPrompt && !session.hooksSeen)
        this.store.addActivity(sessionId, START_NOTICE, 'attention', now);
      if (ended && !start.overdue) continue;
      start.overdue = true;
      this.notifier.changed('sessions');
      this.statusChanged(sessionId);
    }
    await Promise.all(failures);
  }

  /** Whether the agent of `start` left its terminal. A shell without a job yet can still be starting it. */
  private agentExited(start: UnreportedStart, due: boolean): boolean {
    const runs = this.host.runsJob(start.terminalId);
    if (runs === null) return false;
    if (!runs) return !this.shellReplaced(start) && (due || start.ran);
    start.ran = true;
    // An automatic profile can run several commands before its first hook.
    if (start.onFailure) return false;
    const group = this.host.foregroundGroup(start.terminalId);
    start.group ??= group;
    return group !== null && group !== start.group;
  }

  /** A failed `exec` leaves the shell. Treat an unreadable automatic launch as still running. */
  private shellReplaced({ execs, terminalId, onFailure }: UnreportedStart): boolean {
    // On Windows the shell itself tells that it is idle.
    if ((!execs && !onFailure) || process.platform === 'win32') return false;
    const program = this.observeForeground(terminalId).name;
    if (!program) return !!onFailure;
    const shell = programName(this.ownShell());
    const name = programName(program);
    return name !== shell && !(shell === 'sh' && (name === 'dash' || name === 'bash'));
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
  create(
    params: CreateSessionParams,
    titleBy: 'owner' | 'agent' = 'owner',
    internal: InternalCreateOptions = {},
  ): Promise<Session> {
    return this.whileOpening(() =>
      withGitSignal(this.startDeadline.signal, () =>
        params.stepIds === undefined
          ? this.createNow(params, titleBy, internal)
          : this.createOnSteps(params, params.stepIds, titleBy, internal),
      ),
    );
  }

  /** Reserves the steps before anything else, so that a second start on one of them fails. */
  private async createOnSteps(
    params: CreateSessionParams,
    stepIds: string[],
    titleBy: 'owner' | 'agent',
    internal: InternalCreateOptions,
  ): Promise<Session> {
    if (params.projectId === undefined || !this.projects)
      throw new RpcError('a start on steps needs the project of the steps', 'invalid');
    if (params.prompt !== undefined)
      throw new RpcError('a start on steps writes its own prompt', 'invalid');
    const steps = this.projects.reserveSteps(
      params.projectId,
      stepIds,
      !internal.autopilot && params.ignoreWaits === true,
      internal.autopilot?.prompt,
    );
    try {
      return await this.createNow(
        { ...params, title: params.title ?? steps.title, prompt: steps.prompt },
        // The agent can give the session a better name than the plan.
        params.title === undefined ? 'agent' : titleBy,
        { ...internal, steps },
      );
    } catch (error) {
      // The store can be closed by now. The reservation ends with the daemon.
      if (!this.startsClosed) steps.cancel();
      throw error;
    }
  }

  /** Runs `open`, which starts or reopens a session. Until it settles, the daemon is not idle. */
  async whileOpening<T>(open: () => Promise<T>): Promise<T> {
    this.opening++;
    try {
      return await open();
    } finally {
      this.opening--;
    }
  }

  private async createNow(
    params: CreateSessionParams,
    titleBy: 'owner' | 'agent',
    internal: InternalCreateOptions,
  ): Promise<Session> {
    rejectControlCharacters(params.cwd, 'folder');
    const title = params.title?.trim();
    if (title) rejectControlCharacters(title, 'title');
    const agent = params.agent ?? this.config().defaultAgent;
    const agentConfig = this.agentConfig(agent);
    if (!agentConfig) throw new RpcError(`no agent named ${agent} in the configuration`, 'invalid');
    if (internal.autopilot || internal.decisionReview) {
      const task = agentPrompt(agentConfig.command, this.shellName());
      if (task !== undefined)
        throw new RpcError(
          task === null
            ? 'The shell can change the task in the agent command. Remove the task or quote variables such as "$MODEL", then retry.'
            : 'Autopilot supplies the project assignment. Remove the task from the agent command, then retry.',
          'invalid',
        );
    }
    const model =
      params.model === undefined ? (agentConfig.defaultModel ?? null) : checkedModel(params.model);
    const template = modelTemplate(agent, agentConfig);
    if (model !== null) {
      if (template === undefined)
        throw new RpcError(
          `the agent ${agent} cannot take a model: its configuration has no "model" arguments, such as "--model {model}"`,
          'invalid',
        );
    }
    const usesCodex = agent === 'codex' || this.isCodexCommand(agentConfig.command);
    const prompt = this.launchPrompt(
      params.prompt,
      agentConfig.prompt,
      usesCodex,
      params.projectId !== undefined,
    );
    const modelArguments = model !== null && template !== undefined ? modelArgs(template) : '';
    const promptArguments = prompt ? promptArgs(agentConfig.prompt) : '';
    if (
      internal.decisionReview &&
      mayReuseConversation(
        addAgentArguments(agentConfig.command, modelArguments + promptArguments, this.shellName()),
      )
    )
      throw new RpcError(
        'Decision reviews need a fresh conversation. Use a direct agent command without resume, continue or fork options.',
        'invalid',
      );
    if (this.stopping) throw new RpcError('sessionhub is stopping', 'unavailable');
    const parentId = params.parentId ?? null;
    const { siblingOf } = internal;
    const callerId = siblingOf ?? parentId;
    for (
      let wait = this.cleanupOf(params.cwd, callerId);
      wait;
      wait = this.cleanupOf(params.cwd, callerId)
    ) {
      await wait;
      this.startDeadline.signal.throwIfAborted();
    }
    if (siblingOf) this.requireLiveCaller(siblingOf);
    if (parentId) this.checkParent(parentId);
    const origin = siblingOf ? this.independentOrigin(siblingOf) : null;
    const key = origin ? this.checkIndependentStart(origin) : parentId;
    if (params.projectId !== undefined && !this.store.project(params.projectId))
      throw new RpcError(`no project ${params.projectId}`, 'not_found');
    const folder = this.absoluteFolder(params.cwd, callerId);
    this.rejectReservedWorktree(folder);
    if (internal.untrustedCode || this.inUntrustedCode(folder))
      this.requireIsolatedLaunch(
        agent,
        agentConfig.command,
        model ? template : undefined,
        params.prompt ? agentConfig.prompt : undefined,
      );
    const id = randomUUID();
    const releasePlace = this.reserveStart(key);
    const releaseProject =
      params.projectId && !internal.steps
        ? this.projects?.reserveStart(params.projectId)
        : undefined;
    let insertStarted = false;
    const placing = (async () => {
      const originalFolder = siblingOf ? captureFolder(folder) : undefined;
      const originalLayout = siblingOf ? gitLayout(folder) : null;
      if (agent === 'gemini' && agentConfig.command === DEFAULT_AGENTS.gemini!.command)
        await this.geminiServer.ensure(this.env, { restart: params.restartServer });
      const repo = await this.repositoryOf(folder);
      if (
        internal.autopilot &&
        (folder !== params.cwd || !repo || repo.worktree || realPath(repo.main) !== params.cwd)
      )
        throw new RpcError(
          `The project repository at ${params.cwd} is no longer a main checkout.`,
          'worktree_failed',
        );
      const linked = repo?.worktree ? realPath(repo.worktree) : null;
      // A sibling reserves the checkout at insertion and transfers the marker at launch.
      return this.inAdmission(linked, async () => {
        this.startDeadline.signal.throwIfAborted();
        if (parentId) this.requireUnarchivedParent(parentId);
        // A queued start's Git lookup can hold the folder open during the sibling's Windows launch.
        this.rejectReservedWorktree(folder);
        if (internal.autopilot && !internal.autopilot.current())
          throw new RpcError('Autopilot cancelled this start.', 'cancelled');
        const placed = await this.placeSession(id, folder, repo, agent, params, internal);
        let claim: StartingSibling['claim'];
        let identity: ReturnType<typeof siblingIdentity> = null;
        const checks = placed.checkout ? [placed.checkout.unchanged] : [];
        if (originalFolder && !placed.createdWorktree) checks.push(originalFolder);
        const unchanged = () => checks.every((check) => check());
        const worktrees = linked ? [linked] : [];
        const admitted: StartingSibling['worktrees'] = [];
        try {
          if (siblingOf || placed.createdWorktree) {
            const layout = placed.createdWorktree ? gitLayout(placed.cwd) : originalLayout;
            const root =
              placed.createdWorktree?.path ?? linked ?? (repo && realPathOrSame(repo.main));
            if (!layout || (layout[0]?.root ?? null) !== root)
              throw new RpcError('The worktree changed during setup', 'worktree_in_use');
            checks.push(() => isDeepStrictEqual(gitLayout(placed.cwd), layout));
            if (placed.createdWorktree && placed.cwd !== placed.createdWorktree.path)
              checks.push(captureFolder(placed.cwd));
            if (placed.createdWorktree) worktrees.push(placed.createdWorktree.path);
            if (siblingOf) worktrees.push(...(await this.enclosingWorktrees(layout.slice(1))));
            for (const path of worktrees) {
              if (path !== placed.createdWorktree?.path)
                checks.push(captureLinkedCheckout(path).unchanged);
            }
          }
          const cwd = realPathOrSame(placed.cwd);
          let markers: Awaited<ReturnType<typeof sessionMarkerFile>>[];
          let processes: string[];
          let selection: IgnoredFileSelection | undefined;
          do {
            await this.waitForCleanup(cwd);
            processes = siblingOf && worktrees.length ? await this.processFolders() : [];
            markers = await Promise.all(worktrees.map(sessionMarkerFile));
            if (placed.checkDestination) {
              selection = await placed.checkDestination().catch(copyFailure);
              if (selection.hasFiles) processes = processes.concat(await this.processFolders());
            }
          } while (this.cleanupHolding(cwd));
          // A cleanup can leave the folder in use. Check holders and insert without yielding.
          const refusal = this.stopping
            ? new RpcError('sessionhub is stopping', 'unavailable')
            : parentId && (this.archiving.has(parentId) || this.get(parentId).state === 'archived')
              ? new RpcError('the parent session is archived', 'invalid')
              : params.projectId !== undefined && !this.store.project(params.projectId)
                ? new RpcError(`no project ${params.projectId}`, 'not_found')
                : !existsSync(placed.cwd)
                  ? new RpcError(`${placed.cwd} is not a folder`, 'invalid')
                  : (internal.steps?.problem() ?? null);
          if (internal.autopilot && !internal.autopilot.current())
            throw new RpcError('Autopilot cancelled this start.', 'cancelled');
          if (refusal) throw refusal;
          if (siblingOf) this.requireLiveCaller(siblingOf);
          this.rejectReservedWorktree(realPathOrSame(placed.cwd), id);
          if (siblingOf) identity = siblingIdentity(placed.cwd, worktrees);
          if (!unchanged())
            throw new RpcError('The worktree changed during setup', 'worktree_in_use');
          for (const [index, path] of worktrees.entries()) {
            const marker = markers[index];
            if (siblingOf && marker === undefined)
              throw new RpcError(`Git cannot read the worktree at ${path}`, 'worktree_failed');
            const marked = marker?.read() ?? null;
            if (path === placed.createdWorktree?.path && marked !== id)
              throw new RpcError(`The owner of ${path} changed during setup`, 'worktree_in_use');
            const holders = this.liveHolders(path, marked);
            if ((siblingOf || params.warnIfWorktreeInUse) && holders.length > 0)
              throw new RpcError(
                `${holders.map((holder) => `"${holder.title}"`).join(', ')} already works in ${path}`,
                'worktree_in_use',
              );
            if (marker && (siblingOf || path === placed.createdWorktree?.path))
              checks.push(() => marker.read() === marked);
            if (siblingOf) {
              this.checkSiblingWorktree(path, marked, processes, siblingOf);
              admitted.push({ path, marked });
            }
            if (path === linked && holders.length === 0 && marker)
              claim = claimAtLaunch(path, marker, marked, id);
          }
          if (selection) {
            try {
              noteCopies(placed.notes, selection.copy(), selection.notIgnored);
              placed.notes.push(...selection.skipped);
              internal.copyWarnings?.push(...selection.skipped);
            } catch (error) {
              copyFailure(error);
            }
          }
        } catch (error) {
          if (placed.checkout && error instanceof Error)
            error.message += ` Kept the worktree at ${placed.checkout.path} for manual cleanup.`;
          throw error;
        }
        insertStarted = true;
        const inserted = this.store.transaction(() => {
          if (this.registrations.has(id)) this.saveRegistrations(id);
          if (params.projectId) {
            const instructions =
              params.prompt || agentPrompt(agentConfig.command, this.shellName());
            if (instructions || instructions === null) {
              const task: SavedProjectPrompt = {
                projectId: params.projectId,
                stepIds: params.stepIds ?? [],
                instructions,
                conversation: null,
                ...(internal.autopilot && { automatic: true }),
              };
              this.store.setValue(initialPromptKey(id), JSON.stringify(task));
            }
          }
          if (siblingOf) {
            this.store.setValue(pendingLaunchKey(id), '1');
            this.store.setValue(siblingCheckoutKey(id), identity && JSON.stringify(identity));
          } else if (placed.createdWorktree)
            this.store.setValue(pendingTrustKey(id), trustIdentity(placed.createdWorktree, id));
          return this.insertNewSession(
            id,
            folder,
            title,
            titleBy,
            agent,
            usesCodex,
            model,
            parentId,
            origin,
            placed,
          );
        });
        this.registrations.delete(id);
        if (siblingOf)
          this.startingSiblings.set(id, {
            createdWorktree: placed.createdWorktree,
            worktrees: admitted,
            unchanged,
            claim,
          });
        if (params.projectId !== undefined) this.projects?.addSession(params.projectId, id);
        internal.steps?.take(id);
        releaseProject?.();
        releasePlace();
        const firstSnapshot = placed.createdWorktree ? this.seeMainCheckout?.(inserted) : undefined;
        if (!siblingOf) claim?.();
        return { record: inserted, firstSnapshot, trust: placed.trust, unchanged };
      });
    })().finally(async () => {
      try {
        const registration = this.registrations.get(id);
        if (!insertStarted && registration && !this.startsClosed) {
          if (this.stopping) await this.reconcileRegistration(registration);
          else this.forgetRegistration(id);
        }
      } finally {
        this.creatingWorktrees.delete(id);
      }
    });
    const launch = async ({
      record,
      firstSnapshot,
      trust,
      unchanged,
    }: Awaited<typeof placing>): Promise<Session> => {
      await firstSnapshot;
      this.startDeadline.signal.throwIfAborted();
      const { beforeLaunch } = internal;
      if (beforeLaunch) {
        try {
          await this.inTurn(record.id, async () => {
            this.startDeadline.signal.throwIfAborted();
            if (this.get(record.id).state === 'archived') return;
            await beforeLaunch(this.get(record.id));
          });
        } catch (error) {
          if (!this.startsClosed) await this.archiveNow(record.id, 'failedStart');
          throw error;
        }
      }
      let pending;
      while ((pending = this.pendingStop(record.id))) await pending;
      this.startDeadline.signal.throwIfAborted();
      const now = this.get(record.id);
      const sibling = this.startingSiblings.get(record.id);
      const projectId = params.projectId ?? null;
      const mayStart = () => {
        if (!this.mayLaunch(record.id) || internal.decisionReview?.current() === false)
          return false;
        if (internal.autopilot && !internal.autopilot.current(record.id)) return false;
        if (!sibling) return unchanged();
        return (
          sibling.unchanged() &&
          this.store.projectOfSession(record.id) === projectId &&
          this.noOtherHolders(sibling, record.id)
        );
      };
      const cancelled = async () => {
        if (
          this.mayLaunch(record.id) &&
          (internal.decisionReview?.current() === false ||
            internal.autopilot?.current(record.id) === false)
        ) {
          await this.archiveNow(record.id, 'failedStart');
          throw new RpcError('Autopilot cancelled this start.', 'cancelled');
        }
        if (siblingOf && this.mayLaunch(record.id)) await this.archive(record.id, 'archive');
        if (siblingOf)
          throw new RpcError('The launch of the independent session was cancelled.', 'invalid');
        if (record.createdWorktree && this.mayLaunch(record.id) && !unchanged()) {
          this.endPendingLaunch(record.id);
          await this.archive(record.id, 'archive');
          throw new RpcError(
            'The launch was cancelled because the worktree changed.',
            'worktree_in_use',
          );
        }
        await this.queues.get(record.id);
        this.startDeadline.signal.throwIfAborted();
        // The agent never read the prompt that names the steps.
        if (internal.steps)
          throw new RpcError('The session ended before its agent started.', 'invalid');
        return publicSession(this.get(record.id));
      };
      if (!mayStart()) return cancelled();
      if (firstSnapshot && sibling && (!(await this.noOtherProcesses(sibling)) || !mayStart()))
        return cancelled();
      const command = this.launchCommand(
        record.id,
        agentConfig.command,
        modelArguments,
        promptArguments,
      );
      const { autopilot, steps } = internal;
      const launched = await this.startAgentTerminal(
        now,
        command,
        {
          ...(prompt ? this.promptEnv(prompt) : {}),
          ...(model !== null ? { SESSIONHUB_MODEL: model } : {}),
        },
        mayStart,
        trust,
        command.gemini && autopilot && steps
          ? (message) => {
              steps.cancel();
              autopilot.onFailure(message);
            }
          : (autopilot?.onFailure ?? internal.decisionReview?.onFailure),
      ).catch(async (error: unknown) => {
        // The owner sees the failure where they started the session. The start of an agent has
        // no such place, so its ended session stays in the list.
        if (titleBy === 'agent' && !internal.autopilot) throw error;
        await this.archiveFailedLaunch(record.id);
        throw error instanceof RpcError
          ? error
          : new RpcError(error instanceof Error ? error.message : String(error), 'launch_failed');
      });
      this.notifier.changed('sessions');
      if (!launched) return cancelled();
      return publicSession(this.get(record.id));
    };
    // The start stays tracked until its agent launched, so that a stop waits for it.
    const starting = (async () => {
      let started!: () => void;
      this.starts.set(id, new Promise<void>((resolve) => (started = resolve)));
      if (typeof params.startId === 'string') this.startIds.set(id, params.startId);
      try {
        return await launch(await placing);
      } finally {
        releaseProject?.();
        releasePlace();
        try {
          const sibling = this.startingSiblings.get(id);
          this.startingSiblings.delete(id);
          if (sibling && !this.stopping) {
            this.endPendingLaunch(id);
            if (!this.archiving.has(id) && this.get(id).state !== 'archived')
              await this.removeCreatedWorktree(id, [id], sibling);
          }
        } finally {
          this.starts.delete(id);
          this.startIds.delete(id);
          started();
        }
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
    origin: string | null,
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
      ...(origin ? { independentOrigin: origin } : {}),
      agentSessionId: null,
      configDir: this.codexHome(agent),
      transcriptPath: null,
      attention: null,
      needsReopen: false,
      hooksSeen: false,
      workspaces: [],
      ancestors: [],
      titleBy: title ? titleBy : 'folder',
      titleSettled: false,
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

  private startingCount(key: string): number {
    return this.pendingStarts.get(key) ?? 0;
  }

  private reserveStart(key: string | null): () => void {
    if (key) this.pendingStarts.set(key, this.startingCount(key) + 1);
    let placeHeld = key !== null;
    return () => {
      if (!placeHeld || !key) return;
      placeHeld = false;
      const count = this.startingCount(key) - 1;
      if (count > 0) this.pendingStarts.set(key, count);
      else this.pendingStarts.delete(key);
    };
  }

  hasIndependentSlot(origin: string): boolean {
    let used = this.store.liveIndependentCount(origin) + this.startingCount(`root:${origin}`);
    for (const [id, tree] of this.reopening) {
      if (tree === origin && this.get(id).state === 'ended') used++;
    }
    return used < MAX_LIVE_CHILDREN;
  }

  private checkIndependentStart(origin: string): string {
    if (!this.hasIndependentSlot(origin))
      throw new RpcError(
        `The original session tree can run at most ${MAX_LIVE_CHILDREN} independent sessions at a time. Wait for one to end.`,
        'invalid',
      );
    return `root:${origin}`;
  }

  private independentOrigin(callerId: string): string {
    const root = this.get(this.store.ancestorsOf(callerId).at(-1) ?? callerId);
    return root.independentOrigin ?? root.id;
  }

  // The caller can stop while Git prepares the new worktree.
  private requireLiveCaller(callerId: string): void {
    if (!this.mayLaunch(callerId))
      throw new RpcError('The calling session has stopped.', 'invalid');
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
    this.store.updateSession(sessionId, {
      title: trimmed,
      titleBy: 'agent',
      titleSettled:
        session.titleSettled || (session.titleBy === 'agent' && session.title !== trimmed),
    });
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

  private endPendingLaunch(id: string): void {
    this.store.transaction(() => {
      this.markStopped(id);
      // A later archive cannot prove that the path still holds the interrupted checkout.
      if (!this.get(id).createdWorktree?.untrustedCode)
        this.store.updateSession(id, { createdWorktree: null });
      this.store.setValue(pendingTrustKey(id), null);
      this.store.setValue(pendingLaunchKey(id), 'cancelled');
    });
  }

  private markStopped(
    sessionId: string,
    reason: 'Stopped' | 'Ended' = 'Stopped',
    needsReopen = false,
  ): void {
    const session = this.get(sessionId);
    this.clearInitialPrompt(sessionId);
    if (session.state !== 'ended' && session.state !== 'archived') {
      this.store.updateSession(sessionId, {
        state: 'ended',
        endedAt: Date.now(),
        attention: null,
        needsReopen,
      });
      this.projects?.discussionEnded(sessionId, true);
      this.store.addActivity(sessionId, reason, 'done');
    }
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

  /** After beginStop, clean up once and leave live sessions eligible to resume even on failure. */
  async shutdownTerminals(senders?: Promise<unknown>): Promise<void> {
    await this.settleStops();
    // A sender can be waiting for Gemini to release an attempted delivery.
    await this.geminiMessages.stop();
    await senders;
    await Promise.allSettled(this.inboxSubmissions);
    // Closing a terminal can discard the shell identity needed if the first scan fails.
    const remaining = Array.from(this.remainingPrograms, ([id, family]) => {
      const shells = this.shellIdentities(this.store.terminalsOf(id));
      return { id, family, scan: () => trackSessionPrograms(id, shells, family) };
    });
    const scans = await Promise.allSettled(remaining.map(({ scan }) => scan()));
    await this.detectWrappedGemini(this.remainingPrograms.keys());
    for (const exit of this.geminiExits.values()) exit.close();
    this.geminiExits.clear();
    await this.host.killAll();
    await Promise.all(
      remaining.map(async ({ id, family, scan }, index) => {
        try {
          const initial = scans[index]!;
          const stop = initial.status === 'fulfilled' ? initial.value : await scan();
          await stop();
        } catch (error) {
          process.stderr.write(`could not stop programs for ${id}: ${String(error)}\n`);
        } finally {
          family.close();
        }
      }),
    );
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

  private async detectWrappedGemini(sessionIds: Iterable<string>) {
    const jobs = [];
    let identified = true;
    for (const id of sessionIds) {
      if (this.store.value(geminiKey(id)) === 'active') continue;
      const terminal = this.agentTerminal(id);
      if (!terminal) continue;
      this.observeForeground(terminal.id);
      const pid = this.host.pid(terminal.id);
      if (pid) jobs.push({ terminal, pid });
      else if (this.host.isAlive(terminal.id)) identified = false;
    }
    if (!jobs.length) return identified;
    using handles = new DisposableStack();
    const { pin, pinned } = pinWindowsClients(handles);
    const scan = () => this.readProcesses(true, pin).catch(() => []);
    const snapshot = await scan();
    let retry: ProcessRow[] | undefined;
    for (const { terminal, pid } of jobs) {
      const rows = await this.terminalRows(terminal, pid, snapshot, pinned, true);
      const { blocked } = this.checkGeminiJob(terminal.sessionId, rows, pid);
      if (blocked !== null || !this.host.isAlive(terminal.id)) continue;
      if (this.store.value(geminiKey(terminal.sessionId)) === 'active') continue;
      // The shell can start a job between listing PIDs and reading its foreground group.
      if (rows.some((row) => row.pid === pid && row.tpgid > 0)) {
        retry ??= await scan();
        if (this.checkGeminiJob(terminal.sessionId, retry, pid).blocked !== null) continue;
      }
      identified = false;
    }
    return identified;
  }

  private geminiConversation(session: SessionRecord) {
    const state = this.store.value(geminiKey(session.id));
    if (state === 'custom') return null;
    if (state) return state;
    if (session.agent !== 'gemini') return null;
    if (this.gemini.ownsTranscript(session) || this.gemini.ownsSession(session.id)) return 'active';
    const legacy =
      session.agentSessionId && !session.transcriptPath && !session.outside && !session.usesCodex;
    if (!legacy) return null;
    const claudeTurn = this.store.value(`turnAt:${session.id}`);
    return claudeTurn ? null : 'active';
  }

  private usesSessionWorktree(session: SessionRecord) {
    return (
      !!session.createdWorktree ||
      this.store
        .listSessions()
        .some(
          ({ createdWorktree }) =>
            createdWorktree && sessionUsesFolder(session, realPathOrSame(createdWorktree.path)),
        )
    );
  }

  /** Recheck the connection after setup and call inUse just before removal. */
  checkGeminiUse(folder: string, mainCheckout?: string) {
    return this.watchGeminiUse({ state: 'archived', folder }, mainCheckout);
  }

  private watchEndedGemini(session: SessionRecord) {
    if (this.geminiConversation(session) !== 'stopped' || !this.usesSessionWorktree(session))
      return;
    // Stop closed the visible client. Antigravity can ask for trust outside its original folder.
    return this.watchGeminiUse({ state: 'ended', id: session.id }, session.cwd);
  }

  private requireGeminiIdle(watch: GeminiWatch | undefined, connected = true) {
    if (!connected || watch?.inUse())
      throw new RpcError(
        'Could not confirm that Antigravity is idle. Reopen the session and check its tasks. The worktree is safe.',
        'unavailable',
      );
  }

  private markArchived(id: string, watch: GeminiWatch | undefined) {
    this.requireGeminiIdle(watch);
    this.store.updateSession(id, { state: 'archived', needsReopen: false });
  }

  private async watchGeminiUse(
    target: { state: 'ended'; id: string } | { state: 'archived'; folder: string },
    clientFolder?: string,
  ) {
    const claims = () => {
      const sessions = this.store.listSessions();
      const candidates = target.state === 'ended' ? [this.get(target.id)] : sessions;
      const conversations = [];
      for (const session of candidates) {
        const marker = this.geminiConversation(session);
        if (target.state === 'archived' && (!marker || !sessionUsesFolder(session, target.folder)))
          continue;
        const { id, cwd, agentSessionId: conversationId, transcriptPath } = session;
        if (
          session.state !== target.state ||
          marker !== 'stopped' ||
          session.agent !== 'gemini' ||
          !conversationId ||
          (transcriptPath && !this.gemini.ownsTranscript(session)) ||
          this.gemini.hasClaim(conversationId) ||
          sessions.some(
            (other) =>
              other.id !== id &&
              other.agent === 'gemini' &&
              other.agentSessionId === conversationId,
          )
        )
          return null;
        conversations.push({ id, cwd, conversationId, transcriptPath });
      }
      return conversations;
    };
    const before = claims();
    const unchanged =
      before?.length && clientFolder !== undefined ? captureFolder(clientFolder) : () => true;
    const canStart = () =>
      unchanged() && (clientFolder === undefined || !this.inUntrustedCode(clientFolder));
    const watch = before?.length
      ? await watchStoppedGemini(before, this.env, clientFolder, canStart)
      : undefined;
    return {
      connected: watch?.connected,
      ...(watch && { stillIdle: watch.idle }),
      inUse() {
        return (
          !before ||
          !isDeepStrictEqual(before, claims()) ||
          (before.length > 0 && (!canStart() || !watch?.idle()))
        );
      },
      async [Symbol.asyncDispose]() {
        await watch?.close();
      },
    };
  }

  private detachGemini(id: string) {
    const session = this.get(id);
    if (session.needsReopen || session.state === 'archived' || session.state === 'ended') return;
    this.store.updateSession(id, {
      needsReopen: true,
      ...(session.state === 'working' ||
      session.state === 'starting' ||
      session.attentionKind === 'permission'
        ? { state: 'idle', attention: null }
        : {}),
    });
    if (!this.stopping) this.projects?.reviews.detached(session);
    this.store.addActivity(id, 'Detached from Antigravity. Reconnect to check the conversation.');
    this.notifier.changed('sessions');
  }

  private async releaseFailedGeminiStart(
    record: TerminalRecord,
    onFailure: (message: string) => void,
  ) {
    const { id, sessionId } = record;
    const pid = this.host.pid(id);
    if (!pid) return;
    using handles = new DisposableStack();
    const { pin, pinned } = pinWindowsClients(handles);
    const rows = await this.terminalRows(
      record,
      pid,
      await this.readProcesses(true, pin),
      pinned,
      true,
    );
    await this.refreshAgents();
    const session = this.get(sessionId);
    if (
      this.stopping ||
      this.queues.has(sessionId) ||
      !session.needsReopen ||
      session.state !== 'idle' ||
      session.hooksSeen ||
      session.agentSessionId ||
      session.transcriptPath ||
      !this.gemini.untouched(id) ||
      this.agentTerminal(sessionId)?.id !== id ||
      this.host.pid(id) !== pid ||
      this.host.runsJob(id) !== false ||
      this.checkGeminiJob(sessionId, rows, pid).blocked !== false
    )
      return;
    // A failed client cannot tell us whether the server still uses its worktree.
    this.clearInitialPrompt(sessionId);
    onFailure(
      'Gemini exited before checking in. Check its command and arguments in Settings, then retry.',
    );
    this.notifier.changed('sessions');
  }

  private async stopNow(
    sessionId: string,
    reason: 'Stopped' | 'Ended' = 'Stopped',
    eligible?: (session: SessionRecord) => boolean,
    watch?: GeminiWatch,
  ): Promise<boolean> {
    let session = this.get(sessionId);
    if (eligible && !eligible(session)) return false;
    let native = this.geminiConversation(session);
    if (native === 'active' && reason === 'Ended') {
      this.detachGemini(sessionId);
      return false;
    }
    const terminals = this.store.terminalsOf(sessionId);
    const programs = this.family(sessionId);
    const scanned = Promise.withResolvers<StopScan>();
    this.closing.set(sessionId, scanned.promise);
    try {
      if (!native && reason === 'Stopped') {
        const identified = await this.detectWrappedGemini([sessionId]);
        await this.waitForGeminiScans(sessionId);
        native = this.geminiConversation(session);
        if (!native && !identified)
          throw new RpcError(
            'Could not check the terminal for Antigravity. Try again. The worktree is safe.',
            'unavailable',
          );
      }
      const current = native === 'active' ? this.gemini.stopCheck(sessionId) : undefined;
      const stopPrograms = await trackSessionPrograms(
        sessionId,
        this.shellIdentities(terminals),
        programs,
      );
      const connected = !watch?.connected || (await watch.connected());
      session = this.get(sessionId);
      if (eligible && !eligible(session)) {
        scanned.resolve('skipped');
        return false;
      }
      if (current) {
        const { agentSessionId: conversationId, cwd } = session;
        await this.geminiMessages.stopSession(sessionId);
        await this.refreshAgents();
        if (
          !conversationId ||
          !(await stopGemini({ cwd, env: this.env, conversationId }, current)) ||
          !geminiIdle(current(), conversationId)
        )
          throw new RpcError(
            'Could not confirm that Antigravity stopped. Reconnect to the original conversation and check its tasks. The worktree is safe.',
            'unavailable',
          );
      }
      if (current && eligible && !eligible(this.get(sessionId))) {
        scanned.resolve('skipped');
        return false;
      }
      this.requireGeminiIdle(watch, connected);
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
    if (native === 'active') this.store.setValue(geminiKey(sessionId), 'stopped');
    this.markStopped(sessionId, reason);
    if (native) this.geminiMessages.finishSession(sessionId);
    // A stop moves a done session from the Done group to Ended, and keeps its report.
    const { done, state } = this.get(sessionId);
    if (reason === 'Stopped' && done && done.clearedAt === null && state !== 'archived')
      this.store.updateSession(sessionId, { done: { ...done, clearedAt: Date.now() } });
    this.notifier.changed('sessions');
    // What the agent did not answer waits for the owner again, also in the Git tab of each
    // other session that lists the pull request.
    this.notifier.changed('git');
    if (
      native &&
      this.archiving.has(sessionId) &&
      (this.inUntrustedCode(session.cwd) || !(await geminiServerRunning(this.env, session.cwd)))
    )
      throw new RpcError(
        'Could not verify the Antigravity server. Reopen the session before archiving. The worktree is safe.',
        'unavailable',
      );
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
   * Attempts to stop and archive the session. Use 'archive' to include all descendants.
   * With 'keep', only ended descendants qualify. Running children can get an activity
   * entry naming their newly archived parent.
   * A stopped Antigravity session that uses a session worktree stays ended if the original
   * conversation cannot confirm it is idle. Other sessions can still archive.
   */
  archive(sessionId: string, running: 'keep' | 'archive'): Promise<void> {
    return this.trackStop(() => this.archiveNow(sessionId, running));
  }

  private async archiveFailedLaunch(sessionId: string): Promise<void> {
    // A session that is not ended can have work that still runs in Antigravity.
    if (this.startsClosed || this.get(sessionId).state !== 'ended') return;
    try {
      await this.archiveNow(sessionId, 'archive');
    } catch (error) {
      process.stderr.write(
        `could not archive session ${sessionId} after its launch failed: ${String(error)}\n`,
      );
    }
  }

  private archiveFailedAutomaticStart(
    session: SessionRecord,
    start: UnreportedStart,
  ): Promise<void> | undefined {
    const { id } = session;
    if (!start.onFailure || this.queues.has(id) || !this.canArchiveStart(session, start)) return;
    return this.trackStop(() => this.archiveNow(id, 'failedStart', start)).catch((error: Error) => {
      process.stderr.write(
        `could not archive session ${id} after its launch failed: ${error.message}\n`,
      );
    });
  }

  private canArchiveStart(session: SessionRecord, start: UnreportedStart): boolean {
    if (
      this.stopping ||
      session.hooksSeen ||
      session.state !== 'starting' ||
      this.geminiConversation(session)
    )
      return false;
    const terminals = this.store.terminalsOf(session.id);
    return (
      terminals.length === 1 &&
      terminals[0]?.id === start.terminalId &&
      !this.store.descendantsOf(session.id).length &&
      (!this.host.isAlive(start.terminalId) ||
        (this.host.runsJob(start.terminalId) === false &&
          (process.platform !== 'darwin' ||
            this.host.foregroundGroup(start.terminalId, true) ===
              this.host.pid(start.terminalId)) &&
          !this.shellReplaced(start)))
    );
  }

  private markArchiving(id: string) {
    const mark = this.archiving.get(id) ?? { count: 0, finished: Promise.withResolvers<void>() };
    mark.count++;
    this.archiving.set(id, mark);
  }

  private unmarkArchiving(ids: string[]) {
    for (const id of ids) {
      const mark = this.archiving.get(id)!;
      if (--mark.count > 0) continue;
      this.archiving.delete(id);
      mark.finished.resolve();
    }
  }

  private async archiveNow(
    sessionId: string,
    running: 'keep' | 'archive' | 'failedStart',
    failedStart?: UnreportedStart,
  ): Promise<void> {
    const starting = new Map(this.startingSiblings);
    const ids = [sessionId, ...this.store.descendantsOf(sessionId).map((session) => session.id)];
    // With 'keep', a stop or a reopen that was sent before the archive can still change
    // whether a session below is ended. So each of them gets the mark only in its turn, when
    // it is ended then. The mark would also stop the agent of such a reopen.
    const marked = running === 'keep' ? [sessionId] : [...ids];
    for (const id of marked) this.markArchiving(id);
    const archived: string[] = [];
    const parents: string[] = [];
    const projectAnswers: Promise<void>[] = [];
    let results: PromiseSettledResult<void>[];
    try {
      results = await Promise.allSettled(
        ids.map((id) =>
          this.inTurn(id, async () => {
            if (this.startsClosed) return;
            const session = this.get(id);
            const before = session.state;
            if (before === 'archived' && this.geminiConversation(session)) return;
            let eligible: ((current: SessionRecord) => boolean) | undefined;
            if (failedStart) {
              eligible = (current) => this.canArchiveStart(current, failedStart);
            } else if (running === 'keep' && id !== sessionId) {
              if (before !== 'ended') return;
              marked.push(id);
              this.markArchiving(id);
              eligible = (current) => current.state === 'ended';
            }
            await using watch = await this.watchEndedGemini(session);
            if (
              eligible ||
              running !== 'failedStart' ||
              id !== sessionId ||
              this.store.terminalsOf(id).length
            ) {
              if (!(await this.stopNow(id, 'Stopped', eligible, watch))) return;
            }
            if (this.startsClosed) return;
            this.markArchived(id, watch);
            if (this.projects) projectAnswers.push(this.projects.sessionArchived(id));
            failedStart?.onFailure?.(
              `${session.agent} exited before checking in. Check its command and arguments in Settings, then retry.`,
            );
            this.forgetMainCheckout?.(id);
            this.forgetFeedback?.();
            this.removeInstructions(id);
            archived.push(id);
            if (before !== 'archived') parents.push(id);
          }),
        ),
      );
    } finally {
      this.unmarkArchiving(marked);
    }
    if (!this.startsClosed && running === 'keep') this.tellKeptSessions(parents);
    await this.finishArchive(archived, projectAnswers, results, starting);
  }

  private async finishArchive(
    archived: string[],
    projectAnswers: Promise<void>[],
    results: PromiseSettledResult<void>[],
    starting: Map<string, StartingSibling>,
  ): Promise<void> {
    if (!this.startsClosed) this.notifier.changed('sessions');
    await Promise.all(projectAnswers);
    await this.cleanArchivedSessions(archived, starting);
    const failure = results.find((result) => result.status === 'rejected');
    if (failure) throw failure.reason;
  }

  private async cleanArchivedSessions(
    archived: string[],
    starting: Map<string, StartingSibling>,
  ): Promise<void> {
    if (this.startsClosed) return;
    for (const id of archived) if (!this.store.value(pendingLaunchKey(id))) this.removeCiLogs(id);
    for (const id of archived) {
      if (this.startsClosed) return;
      await this.unpinReview(id);
    }
    // A worktree can belong to several sessions. Wait for all stops before removing it.
    const owners = new Set(archived);
    const sessions = this.store.listSessions();
    const stopped = sessions.filter(
      ({ id }) => owners.has(id) && !starting.has(id) && !this.store.value(pendingLaunchKey(id)),
    );
    for (const { id, state, createdWorktree } of sessions) {
      if (owners.has(id) || state !== 'archived' || !createdWorktree) continue;
      const folder = realPathOrSame(createdWorktree.path);
      if (
        stopped.some((session) => sessionUsesFolder(session, folder)) &&
        sessions.some((other) => this.isGeminiSession(other) && sessionUsesFolder(other, folder)) &&
        (await sessionMarkerFile(folder))?.read() === id
      )
        owners.add(id);
    }
    for (const id of owners) await this.removeCreatedWorktree(id, archived, starting.get(id));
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
  private cleanupOf(path: string, callerId: string | null): Promise<void> | null {
    if (this.cleaning.size === 0) return null;
    try {
      return this.cleanupHolding(this.absoluteFolder(path, callerId));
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
    if (this.stopping) throw new RpcError('sessionhub is stopping', 'unavailable');
  }

  /**
   * Runs `work` with the real path of the folder at `path`, once no worktree cleanup holds
   * the folder. A cleanup that starts while `work` runs keeps the worktree of the folder.
   * Throws if the folder is missing or a launch still reserves its worktree.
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
    this.rejectReservedWorktree(real);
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
  private async removeCreatedWorktree(
    sessionId: string,
    archived: string[],
    sibling?: StartingSibling,
  ): Promise<void> {
    if (
      this.startsClosed ||
      sibling?.createdWorktree?.untrustedCode ||
      (!sibling && this.store.value(pendingLaunchKey(sessionId)))
    )
      return;
    const created = sibling ? sibling.createdWorktree : this.get(sessionId).createdWorktree;
    if (!created) return;
    const unchanged = sibling?.unchanged;
    if (unchanged && !unchanged()) {
      this.store.updateSession(sessionId, { createdWorktree: null });
      worktreesChanged(this.notifier, this.store, sessionId);
      return;
    }
    const folder = realPathOrSame(created.path);
    const earlier = this.cleaning.get(folder);
    if (earlier) {
      await earlier;
      return this.removeCreatedWorktree(sessionId, archived, sibling);
    }
    using _cleanup = this.holdForCleanup(folder);
    await this.cleanWorktree(sessionId, created, folder, archived, !!sibling);
  }

  isWorktreeReserved(folder: string) {
    return (
      [...this.reserved.keys(), ...this.creatingWorktrees.values()].some((dir) =>
        isWithin(folder, dir),
      ) ||
      [...this.startingSiblings.values()].some(({ worktrees }) =>
        worktrees.some(({ path }) => isWithin(folder, path)),
      )
    );
  }

  /** Refuse a busy folder and make new opens wait until manual removal finishes. */
  holdForRemoval(folder: string) {
    if (this.cleanupHolding(folder) || this.isWorktreeReserved(folder))
      throw new RpcError('The worktree is in use.', 'worktree_in_use');
    return this.holdForCleanup(folder);
  }

  private holdForCleanup(folder: string): Disposable {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.cleaning.set(folder, promise);
    return {
      [Symbol.dispose]: () => {
        this.cleaning.delete(folder);
        resolve();
      },
    };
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
    cancelled: boolean,
  ): Promise<void> {
    const reserved = () => this.isWorktreeReserved(folder);
    // An editor can start and end its reservation while the process scan runs, and the
    // scan can miss the editor, so a reservation at either moment counts.
    const reservedBefore = reserved();
    const checkout = captureCheckoutForRemoval(folder, created.branch);
    // After the removal, no folder of the session leads to its other marked worktrees.
    await this.claimWorktrees(this.get(sessionId));
    if (this.startsClosed) return;
    await using gemini = await this.checkGeminiUse(folder, created.mainCheckout);
    let folders = await this.foldersAfterStop(folder);
    if (this.startsClosed) return;
    const otherSessionUses = () =>
      this.store
        .listSessions()
        .some(
          (other) =>
            !archived.includes(other.id) &&
            other.state !== 'archived' &&
            sessionUsesFolder(other, folder),
        );
    const connected = !gemini.connected || (await gemini.connected());
    let sessionUses = !connected || gemini.inUse() || otherSessionUses();
    const reservedUses = reservedBefore || reserved();
    let processUses =
      (folders?.some((dir) => isWithin(folder, dir)) ?? false) ||
      (!sessionUses && !reservedUses && folders !== null && isHeldOpen(folder));
    const refresh = async () => {
      sessionUses = !!gemini.connected && !(await gemini.connected());
      if (sessionUses) return false;
      folders = await this.processFolders().catch(() => null);
      processUses = folders?.some((dir) => isWithin(folder, dir)) ?? false;
      return folders !== null && !processUses;
    };
    const result = await removeUnusedWorktree(
      created,
      sessionUses || reservedUses || processUses || folders === null,
      cancelled,
      () => {
        if (!checkout.unchanged(gemini.connected ? sessionId : undefined)) return false;
        sessionUses = gemini.inUse() || otherSessionUses();
        if (this.startsClosed || sessionUses || reserved() || isHeldOpen(folder)) return false;
        sessionUses = !!gemini.stillIdle && !gemini.stillIdle();
        return !sessionUses;
      },
      refresh,
    );
    if (this.startsClosed) return;
    const what = `worktree ${created.path} and its branch ${created.branch}`;
    const removed = result === 'removed' || result === 'branch-kept';
    if (removed && created.untrustedCode) {
      const key = untrustedWorktreeKey(created.path);
      if (this.store.value(key) === sessionId) this.store.setValue(key, null);
    }
    if (removed || cancelled) {
      this.store.updateSession(sessionId, { createdWorktree: null });
      worktreesChanged(this.notifier, this.store, sessionId);
    }
    if (cancelled)
      this.store.addActivity(sessionId, `Kept the ${what} for manual cleanup after cancellation`);
    else if (result === 'removed') this.store.addActivity(sessionId, `Removed the unused ${what}`);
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
   * one as cleared. The report stays. An open review whose pull request ended is done too, also
   * without a report. Returns how many it moved.
   */
  async clearDone(sessionIds: string[]): Promise<number> {
    const now = Date.now();
    let cleared = 0;
    const stops: Promise<boolean>[] = [];
    const stateOf = (session: SessionRecord) =>
      session.review && this.isReviewWaitOver(session) ? 'idle' : session.state;
    for (const id of new Set(sessionIds)) {
      const session = this.store.getSession(id);
      if (!session || !awaitsClear(session)) continue;
      const state = stateOf(session);
      if (state === 'idle' || (state === 'ended' && !session.outside)) {
        // The check runs again in the turn, because work queued before it can make the
        // session work again. sessionhub cannot stop a session that started outside it.
        stops.push(
          this.queueStop(id, () =>
            this.stopNow(
              id,
              'Stopped',
              (current) =>
                !current.outside &&
                (stateOf(current) === state || current.state === 'ended') &&
                awaitsClear(current) &&
                current.done?.at === session.done?.at,
            ),
          ),
        );
        continue;
      }
      if (session.state !== 'ended' || !session.done) continue;
      this.store.updateSession(id, { done: { ...session.done, clearedAt: now } });
      cleared++;
    }
    for (const stopped of await Promise.all(stops)) if (stopped) cleared++;
    if (cleared > 0) this.notifier.changed('sessions');
    return cleared;
  }

  /**
   * Returns how many listed sessions it archived. It skips sessions that are already being
   * archived or no longer ended. If a stop or a pre-archive Antigravity check fails, the
   * request fails after the other sessions finish. Cleanup keeps the worktree if it cannot
   * confirm that removal is safe.
   */
  archiveEnded(sessionIds: string[]): Promise<number> {
    return this.trackStop(() => this.archiveEndedNow(sessionIds));
  }

  private async archiveEndedNow(sessionIds: string[]): Promise<number> {
    const starting = new Map(this.startingSiblings);
    const ids = [...new Set(sessionIds)].filter((id) => !this.archiving.has(id));
    for (const id of ids) this.markArchiving(id);
    const archived: string[] = [];
    const projectAnswers: Promise<void>[] = [];
    let results: PromiseSettledResult<void>[];
    try {
      results = await Promise.allSettled(
        ids.map((id) =>
          this.inTurn(id, async () => {
            const session = this.store.getSession(id);
            if (session?.state !== 'ended') return;
            await using watch = await this.watchEndedGemini(session);
            if (!(await this.stopNow(id, 'Stopped', (current) => current.state === 'ended', watch)))
              return;
            this.markArchived(id, watch);
            if (this.projects) projectAnswers.push(this.projects.sessionArchived(id));
            this.forgetMainCheckout?.(id);
            this.forgetFeedback?.();
            this.removeInstructions(id);
            archived.push(id);
          }),
        ),
      );
    } finally {
      this.unmarkArchiving(ids);
    }
    await this.finishArchive(archived, projectAnswers, results, starting);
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
   * Replaces the agent terminal if its agent exited. Throws during or after archive,
   * for a missing folder or a worktree reserved by a launch, or if restarting would
   * exceed the independent session limit or need a model the agent can no longer pass.
   */
  reopen(
    sessionId: string,
    interrupted?: Interrupted,
    restartServer?: ServerRestart,
  ): Promise<Session> {
    return this.whileOpening(() => this.reopenInTurn(sessionId, interrupted, restartServer));
  }

  private async reopenInTurn(
    sessionId: string,
    interrupted?: Interrupted,
    restartServer?: ServerRestart,
  ): Promise<Session> {
    if (this.archiving.has(sessionId))
      throw new RpcError('the session is being archived', 'invalid');
    const starting = this.starts.get(sessionId);
    // The start launches the agent, and the reopen then finds it running.
    if (starting) await starting;
    return this.inTurn(sessionId, () => {
      const session = this.get(sessionId);
      if (session.state === 'archived') throw new RpcError('the session is archived', 'invalid');
      return this.withFolderInUse(session.cwd, () =>
        this.reopenNow(sessionId, interrupted, restartServer),
      );
    });
  }

  private async reopenNow(
    sessionId: string,
    interrupted?: Interrupted,
    restartServer?: ServerRestart,
  ): Promise<Session> {
    const session = this.get(sessionId);
    const cancelled = this.store.value(pendingLaunchKey(sessionId)) === 'cancelled';
    const saved = cancelled && this.store.value(siblingCheckoutKey(sessionId));
    const original: ReturnType<typeof siblingIdentity> = saved ? JSON.parse(saved) : null;
    const sibling: StartingSibling | undefined = original?.worktrees
      ? {
          createdWorktree: null,
          worktrees: original.checkouts
            .filter(({ root }) => original.worktrees.includes(root))
            .map(({ root, owner }) => ({ path: root, marked: owner })),
          unchanged: () =>
            isDeepStrictEqual(siblingIdentity(session.cwd, original.worktrees), original),
          claim: undefined,
        }
      : undefined;
    const verifyCheckout = () => {
      if (cancelled && !sibling?.unchanged())
        throw new RpcError(
          'Cannot verify the original checkout of the cancelled session.',
          'worktree_in_use',
        );
      if (sibling && !this.noOtherHolders(sibling, sessionId))
        throw new RpcError('Another session is using the checkout.', 'worktree_in_use');
    };
    verifyCheckout();
    await this.waitForGeminiScans(sessionId);
    const agentConfig = this.agentConfig(session.agent);
    const agentSessionId = session.agentSessionId;
    const native = this.geminiConversation(session);
    if (
      native &&
      (agentSessionId
        ? agentConfig?.resume !== DEFAULT_AGENTS.gemini!.resume
        : agentConfig?.command !== DEFAULT_AGENTS.gemini!.command)
    )
      throw new RpcError(
        'Restore the original Antigravity profile before reconnecting.',
        'invalid',
      );
    const resume =
      agentSessionId && agentConfig?.resume
        ? // Quotes that the owner put around {id} would quote the quoted id a second time.
          agentConfig.resume.replaceAll(/(["']?)\{id\}\1/g, () => shellQuote(agentSessionId))
        : (agentConfig?.command ?? session.agent);
    const codex = this.isCodex(session.agent) || this.isCodexCommand(resume);
    if (session.needsReopen && !interrupted) interrupted = this.savedInitialPrompt(sessionId);
    let initial = session.needsReopen && typeof interrupted === 'object' ? interrupted : undefined;
    if (!initial && typeof interrupted === 'object' && interrupted.automatic)
      return publicSession(session);
    const checkAssignment = () => {
      if (!initial) return;
      const current = this.get(sessionId);
      if (
        initial.conversation !== current.agentSessionId ||
        !isDeepStrictEqual(initial, this.savedInitialPrompt(sessionId)) ||
        !this.currentProjectPrompt(current, initial)
      )
        throw new RpcError('The project assignment changed before launch.', 'cancelled');
    };
    checkAssignment();
    const configured = initial && agentPrompt(resume, this.shellName());
    this.deferredReopens.delete(sessionId);
    if (
      initial &&
      (!agentConfig ||
        (initial.conversation && !agentConfig.resume) ||
        (configured !== undefined && (configured === null || configured !== initial.instructions)))
    )
      throw new RpcError(
        'Restore the original profile before retrying this assignment.',
        'invalid',
      );
    const defer = () => {
      if (
        !initial ||
        (agentSessionId && configured === undefined) ||
        (this.promptEnabled(this.get(sessionId), initial) &&
          (!initial.automatic || this.projectWakes?.().canReopenPrompt(session) !== false))
      )
        return false;
      this.deferredReopens.set(sessionId, initial);
      return true;
    };
    if (defer()) return publicSession(session);
    const prompt =
      !agentSessionId && initial?.instructions && configured === undefined
        ? this.launchPrompt(initial.instructions, agentConfig?.prompt, codex, true)
        : undefined;
    // A resumed agent does not keep the model that it started with.
    const template = agentConfig && modelTemplate(session.agent, agentConfig);
    const model = session.model ?? null;
    if (this.inUntrustedCode(session.cwd))
      this.requireIsolatedLaunch(
        session.agent,
        resume,
        model ? template : undefined,
        prompt ? agentConfig?.prompt : undefined,
      );
    const terminals = this.store.terminalsOf(sessionId);
    const agentTerminal = terminals.find((terminal) => terminal.kind === 'agent');
    await this.refreshAgents();
    if (this.stopping) throw new RpcError('sessionhub is stopping', 'unavailable');
    const running = agentTerminal && this.agentProcessRunning(sessionId);
    const busyGeminiShell = () =>
      new RpcError('Finish the running command before retrying Gemini.', 'invalid');
    if (
      running &&
      (this.geminiExits.get(agentTerminal.id)?.failed ||
        (session.needsReopen && this.gemini.has(agentTerminal.id)))
    )
      throw busyGeminiShell();
    if (!running) {
      if (native === 'active' && !agentSessionId)
        throw new RpcError(
          'Cannot retry without the original Antigravity conversation ID. Check Antigravity for work that may still be running.',
          'unavailable',
        );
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
      const current = this.get(sessionId);
      const origin = current.independentOrigin;
      if (origin && current.state === 'ended') this.checkIndependentStart(origin);
      if (origin) this.reopening.set(sessionId, origin);
      try {
        if (
          session.agent === 'gemini' &&
          (agentSessionId && agentConfig?.resume
            ? agentConfig.resume === DEFAULT_AGENTS.gemini!.resume
            : agentConfig?.command === DEFAULT_AGENTS.gemini!.command)
        ) {
          await this.geminiServer.ensure(this.env, { restart: restartServer });
          if (agentTerminal) {
            await this.refreshAgents();
            if (this.agentProcessRunning(sessionId)) throw busyGeminiShell();
          }
          if (this.stopping) throw new RpcError('sessionhub is stopping', 'unavailable');
        }
        if (agentTerminal) {
          // The shell of an agent that exited stays open.
          this.host.kill(agentTerminal.id);
          await this.host.waitForExit(agentTerminal.id, TERMINAL_EXIT_MS);
        }
        if (sibling?.worktrees.length) {
          const direct = sibling.worktrees[0]!;
          if (original && direct.path === original.layout[0]?.root && direct.marked !== sessionId) {
            const marker = await sessionMarkerFile(direct.path);
            if (marker === undefined)
              throw new RpcError('Cannot verify the worktree owner.', 'worktree_in_use');
            if (marker)
              sibling.claim = claimAtLaunch(direct.path, marker, direct.marked, sessionId);
          }
          const processes = await this.processFolders().catch(() => null);
          if (!processes)
            throw new RpcError('Cannot confirm the worktree is free.', 'worktree_in_use');
          const held = realPathOrSame(session.cwd);
          this.rejectReservedWorktree(held);
          for (const { path, marked } of sibling.worktrees)
            this.checkSiblingWorktree(path, marked, processes, origin ?? null, held);
        }
        verifyCheckout();
        if (this.stopping) throw new RpcError('sessionhub is stopping', 'unavailable');
        if (agentTerminal) this.store.deleteTerminal(agentTerminal.id);
        // The new agent can start with no hook, and it does not know what the old one owed.
        if (this.store.stopDiscussionWaits(sessionId).length > 0) this.notifier.changed('git');
        this.store.updateSession(sessionId, {
          outside: false,
          usesCodex: codex,
          hooksSeen: false,
          ...(!agentConfig?.resume ? { agentSessionId: null, transcriptPath: null } : {}),
          ...(session.needsReopen && this.get(sessionId).state !== 'ended'
            ? {}
            : { state: 'starting' as const }),
          endedAt: null,
        });
      } finally {
        this.reopening.delete(sessionId);
      }
      if (sibling) this.startingSiblings.set(sessionId, sibling);
      try {
        const command = this.launchCommand(
          sessionId,
          resume,
          model !== null && template !== undefined ? modelArgs(template) : '',
          prompt ? promptArgs(agentConfig?.prompt) : '',
        );
        if (initial && agentSessionId && configured !== undefined) {
          const { projectId, stepIds } = initial;
          command.beforeSubmit = () => {
            initial = this.markPromptSubmitted(sessionId, projectId, agentSessionId, stepIds);
          };
        }
        const launched = await this.startAgentTerminal(
          this.get(sessionId),
          command,
          {
            ...(prompt ? this.promptEnv(prompt) : {}),
            ...(model !== null ? { SESSIONHUB_MODEL: model } : {}),
            ...(codex && session.configDir ? { CODEX_HOME: session.configDir } : {}),
          },
          () => {
            verifyCheckout();
            checkAssignment();
            return this.mayLaunch(sessionId, 'reopen') && !defer();
          },
        );
        if (!launched && this.deferredReopens.has(sessionId)) {
          const shell = this.agentTerminal(sessionId)!;
          this.store.deleteTerminal(shell.id);
          this.host.kill(shell.id);
          await this.host.waitForExit(shell.id, TERMINAL_EXIT_MS);
          return publicSession(this.get(sessionId));
        }
      } finally {
        if (sibling) this.startingSiblings.delete(sessionId);
      }
    }
    for (const terminal of terminals) {
      if (terminal.kind === 'shell' && !this.host.isAlive(terminal.id)) this.spawnShell(terminal);
    }
    this.store.updateSession(sessionId, { needsReopen: false });
    const conversation = typeof interrupted === 'string' ? interrupted : interrupted?.conversation;
    if (
      session.needsReopen &&
      conversation &&
      conversation === agentSessionId &&
      agentConfig?.resume
    ) {
      const terminal = this.agentTerminal(sessionId);
      if (terminal && terminal.id !== agentTerminal?.id)
        this.continuations.set(terminal.id, {
          conversation,
          ...(initial && { initial }),
          ...(initial?.refused && { retry: { delay: 0 } }),
          queued: !!initial?.submitted,
          ...(this.gemini.has(terminal.id) && {
            geminiReady: this.gemini.restartCheck(session, !!initial),
          }),
        });
    }
    const resumed = this.agentTerminal(sessionId);
    if (
      codex &&
      agentSessionId &&
      agentConfig?.resume?.includes('{id}') &&
      resumed &&
      resumed.id !== agentTerminal?.id
    )
      void this.openResumedQueue(sessionId, resumed.id, agentSessionId).catch((error: Error) => {
        process.stderr.write(
          `could not open the queue of session ${sessionId}: ${error.message}\n`,
        );
      });
    this.store.addActivity(sessionId, 'Reopened');
    this.notifier.changed('sessions');
    terminalsChanged(this.notifier, this.store, sessionId);
    return publicSession(this.get(sessionId));
  }

  private unconfirmedGemini(session: SessionRecord) {
    return !session.agentSessionId && this.geminiConversation(session) === 'active';
  }

  private readonly canReopen = (session: SessionRecord) =>
    session.needsReopen && !this.unconfirmedGemini(session);

  async reopenAll(): Promise<number> {
    const waiting = this.store.listSessions().filter(this.canReopen);
    for (const session of waiting) await this.reopen(session.id);
    return waiting.length;
  }

  /**
   * Reopens each session that the last stop of the daemon cut off. It does not reject: a
   * session that cannot reopen keeps needsReopen, and the error goes to stderr.
   */
  async resumeAfterStart(interrupted = new Map<string, Interrupted>()): Promise<void> {
    const waiting = this.store.listSessions().filter(this.canReopen);
    for (const session of waiting) {
      const task = interrupted.get(session.id);
      if (
        task &&
        ((typeof task === 'object' && task.conversation === null) ||
          ((typeof task === 'string' || !task.refused) && this.agentConfig(session.agent)?.resume))
      )
        this.recovering.add(session.id);
    }
    for (const session of waiting) {
      if (this.stopping) return;
      await this.recover(session.id, interrupted.get(session.id));
    }
  }

  private async recover(sessionId: string, interrupted?: Interrupted): Promise<void> {
    try {
      await this.reopen(sessionId, interrupted);
    } catch (error) {
      process.stderr.write(`could not resume session ${sessionId}: ${(error as Error).message}\n`);
    } finally {
      if (this.recovering.delete(sessionId)) this.notifier.changed('sessions');
    }
  }

  /**
   * From now on, an agent terminal that exits does not end its session, and
   * resumeAfterStart reopens no further session. Call it before the terminals are killed.
   */
  beginStop(): void {
    this.stopping = true;
    // Recovery cannot replay a sibling's initial prompt if the command never reached the shell.
    for (const id of this.startingSiblings.keys()) this.endPendingLaunch(id);
    this.stopSignal.abort();
    for (const { launch } of this.mcpCallers.values()) launch.remove();
    this.mcpCallers.clear();
  }

  /** beginStop, unless a session or terminal is live or a session starts. Returns whether it began. */
  beginStopIfIdle(): boolean {
    // The user can open a shell in an ended session.
    if (this.opening > 0 || this.host.anyAlive()) return false;
    if (this.store.listSessions().some((session) => !session.outside && isLive(session)))
      return false;
    this.beginStop();
    return true;
  }

  /** After beginStop, wait up to `limitMs` for starts and stops. Restart handles unfinished registrations. */
  async settleStarts(limitMs = SETTLE_STARTS_MS): Promise<void> {
    if (this.startsClosed) return;
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<void>((resolve) => (timer = setTimeout(resolve, limitMs)));
    await Promise.race([Promise.allSettled([...this.placings, ...this.stops]), limit]);
    clearTimeout(timer);
    this.startDeadline.abort(new RpcError('Launch cancelled by shutdown.', 'unavailable'));
  }

  private saveRegistrations(omit?: string): void {
    const pending = [...this.registrations.values()].filter(({ sessionId }) => sessionId !== omit);
    this.store.setValue('pendingWorktrees', pending.length ? JSON.stringify(pending) : null);
  }

  private forgetRegistration(id: string): void {
    const registration = this.registrations.get(id);
    if (this.startsClosed || !registration || registrationLockFolder(registration)) return;
    this.saveRegistrations(id);
    this.registrations.delete(id);
  }

  private async reconcileRegistration(registration: WorktreeRegistration): Promise<void> {
    const { sessionId, path } = registration;
    try {
      await recoverRegistration(registration, (folder) => this.canRollBack(folder, sessionId));
      this.forgetRegistration(sessionId);
    } catch (error) {
      if (!this.startsClosed)
        process.stderr.write(`Cannot recover worktree ${path}: ${String(error)}\n`);
    }
  }

  private recoverRegistrations(): void {
    const pending: WorktreeRegistration[] = JSON.parse(
      this.store.value('pendingWorktrees') ?? '[]',
    );
    for (const registration of pending) {
      const { sessionId, path } = registration;
      this.registrations.set(sessionId, registration);
      this.creatingWorktrees.set(sessionId, path);
      const recovery = withGitSignal(this.startDeadline.signal, () =>
        this.reconcileRegistration(registration),
      ).finally(() => {
        this.creatingWorktrees.delete(sessionId);
        this.cleaning.delete(path);
        this.placings.delete(recovery);
      });
      this.cleaning.set(path, recovery);
      this.placings.add(recovery);
    }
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
        ...(this.geminiExits.get(terminal.id)?.failed && { geminiFailed: true }),
        ...(launch && { usesClaude: claudeCommand(launch.command, launch.shell).matches }),
        ...(history && { history }),
      };
    });
  }

  /** Throws during Stop, during or after archive, or if the folder is missing or reserved for a launch. */
  async openShell(sessionId: string): Promise<Terminal> {
    await this.waitToOpen(sessionId);
    if (this.closing.has(sessionId)) throw new RpcError('the session is stopping', 'invalid');
    const session = this.folderSession(sessionId);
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

  /** Throws during or after archive, or if the folder is missing or reserved for a launch. */
  async openExternal(sessionId: string): Promise<void> {
    await this.waitToOpen(sessionId);
    const session = this.folderSession(sessionId);
    const [command, ...args] = fillTemplate(this.config().externalTerminal, { dir: session.cwd });
    if (!command) throw new RpcError('the external terminal command is empty', 'invalid');
    await spawnDetached(command, args, session.cwd, this.env);
  }

  /** Throws during or after archive, or if the folder is missing or reserved for a launch. */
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

  /** Refuses sessions during or after archive and folders that are missing or reserved. */
  private folderSession(sessionId: string): SessionRecord {
    this.rejectArchived(sessionId);
    const session = this.get(sessionId);
    if (!existsSync(session.cwd) || !statSync(session.cwd).isDirectory())
      throw new RpcError(`${session.cwd} is not a folder`, 'invalid');
    this.rejectReservedWorktree(realPath(session.cwd));
    return session;
  }

  agentTerminal(sessionId: string): TerminalRecord | null {
    return this.store.agentTerminal(sessionId);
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

  hasPendingPrompt(sessionId: string, includeRefused = false): boolean {
    if (this.recovering.has(sessionId)) return true;
    const terminal = this.agentTerminal(sessionId);
    const pending = terminal && this.continuations.get(terminal.id);
    if (
      pending?.initial &&
      !includeRefused &&
      !pending.queued &&
      !pending.retry &&
      !this.promptEnabled(this.get(sessionId), pending.initial)
    )
      return false;
    if (
      !!terminal &&
      ((!!pending && (includeRefused || !pending.retry)) ||
        !!this.launches.get(terminal.id)?.initialPromptPending)
    )
      return true;
    const session = this.store.getSession(sessionId);
    if (!session?.needsReopen) return false;
    const saved = this.savedInitialPrompt(sessionId);
    return (
      !!saved &&
      saved.conversation === session.agentSessionId &&
      (!!saved.submitted || this.unconfirmedGemini(session)) &&
      this.currentProjectPrompt(session, saved)
    );
  }

  private savedInitialPrompt(sessionId: string): SavedProjectPrompt | undefined {
    const saved = this.store.value(initialPromptKey(sessionId));
    if (saved) return JSON.parse(saved) as SavedProjectPrompt;
  }

  hasSubmittedPrompt(session: SessionRecord): boolean {
    const saved = this.savedInitialPrompt(session.id);
    return !!saved?.submitted && this.currentProjectPrompt(session, saved);
  }

  hasUnsentContinuation(session: SessionRecord): boolean {
    const terminal = this.agentTerminal(session.id);
    const pending = terminal && this.continuations.get(terminal.id);
    return (
      !!pending?.initial &&
      !pending.initial.submitted &&
      pending.conversation === session.agentSessionId &&
      this.currentProjectPrompt(session, pending.initial)
    );
  }

  private markPromptSubmitted(
    sessionId: string,
    projectId: string,
    conversation: string,
    stepIds: string[],
  ): SavedProjectPrompt {
    const marker: SavedProjectPrompt = { projectId, stepIds, conversation, submitted: true };
    this.store.setValue(initialPromptKey(sessionId), JSON.stringify(marker));
    return marker;
  }

  rememberInitialPrompt(session: SessionRecord, conversation: unknown): boolean {
    if (!awaitingPrompt(session) || !conversation || conversation !== session.agentSessionId)
      return false;
    const initial = this.savedInitialPrompt(session.id);
    if (!initial || (initial.conversation !== null && initial.conversation !== conversation))
      return false;
    if (initial.conversation === null)
      this.store.setValue(
        initialPromptKey(session.id),
        JSON.stringify({ ...initial, conversation }),
      );
    return this.currentProjectPrompt(session, initial);
  }

  clearInitialPrompt(sessionId: string): void {
    this.deferredReopens.delete(sessionId);
    const terminal = this.agentTerminal(sessionId);
    if (terminal && this.continuations.get(terminal.id)?.initial)
      this.clearContinuation(terminal.id);
    const launch = terminal && this.launches.get(terminal.id);
    if (launch) launch.initialPromptPending = false;
    if (this.store.value(initialPromptKey(sessionId)))
      this.store.setValue(initialPromptKey(sessionId), null);
  }

  /** Undefined after a switch, a duplicate claim or a detach. */
  geminiStatus(sessionId: string) {
    return this.gemini.current(sessionId)?.status;
  }

  geminiDeliveryStatus(sessionId: string) {
    if (this.closing.has(sessionId)) return;
    return this.geminiMessageTarget(sessionId);
  }

  supportsFollowUp(session: SessionRecord): boolean {
    if (session.agent === 'gemini' && this.gemini.ownsSession(session.id))
      return !!this.geminiDeliveryStatus(session.id);
    const command = this.launchOf(session.id)?.command ?? this.agentConfig(session.agent)?.command;
    if (!command) return true;
    const commands = profileCommands(command);
    if (!commands?.length) return false;
    return !commands.some(({ program, args }) => {
      const launch = profileAgent(program, args);
      return launch && isOneShotAgent(launch.agent, launch.args);
    });
  }

  supportsGeminiAnswers(sessionId: string): boolean {
    return !!this.geminiMessageTarget(sessionId);
  }

  private geminiMessageTarget(sessionId: string) {
    const status = this.geminiStatus(sessionId);
    if (
      status?.transcriptPath &&
      supportsGeminiMessages(status.searchPath, this.env.PATH ?? this.env.Path ?? '')
    )
      return status;
  }

  /** Includes detached Antigravity sessions that never reported a conversation ID. */
  isGeminiSession(session: SessionRecord): boolean {
    return this.geminiConversation(session) !== null;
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

  /** True when a resumed Codex takes messages in its queue, though it ran no hook yet. */
  queueOpen(sessionId: string): boolean {
    const session = this.store.getSession(sessionId);
    return (
      !!session &&
      !session.hooksSeen &&
      this.isCodexSession(session) &&
      this.inboxes.has(this.agentTerminal(sessionId)?.id ?? '')
    );
  }

  /** True when the agent of the session reports the start and end of each turn. */
  tracksTurns(sessionId: string): boolean {
    const session = this.store.getSession(sessionId);
    const command = session && this.agentConfig(session.agent)?.command;
    if (session && this.gemini.ownsSession(sessionId)) return session.hooksSeen;
    if (session && this.isCodexSession(session))
      return session.hooksSeen || this.queueOpen(sessionId);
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
  async refreshAgents(): Promise<void> {
    await this.host.refreshForeground();
    if (this.stopping) return;
    for (const id of this.launches.keys()) {
      if (!this.gemini.has(id)) this.observeForeground(id);
    }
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
    const foreground = this.observeForeground(terminal.id).name;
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
    if (inbox) {
      this.draftGone(sessionId, terminal.id);
      if (this.dialogOpen(sessionId)) this.notifier.changed('sessions', sessionId);
    }
    if (inbox instanceof CodexInbox && inbox.searchPath) {
      const key = codexPathKey(sessionId);
      if (this.store.value(key) !== inbox.searchPath) this.store.setValue(key, inbox.searchPath);
    }
  }

  /**
   * Opens the message queue of the Codex that resumed the conversation `threadId` in the terminal
   * `terminalId`, once it runs. Codex runs its first hook when a turn starts, so without the queue
   * a message for an idle Codex would wait for a hook that only a message can cause.
   */
  private async openResumedQueue(
    sessionId: string,
    terminalId: string,
    threadId: string,
  ): Promise<void> {
    const searchPath = this.store.value(codexPathKey(sessionId));
    if (!searchPath) return;
    for (let check = 0; check < RESUME_CHECKS; check++) {
      await this.refreshAgents();
      if (this.stopping) return;
      const session = this.store.getSession(sessionId);
      if (
        !session ||
        session.hooksSeen ||
        session.agentSessionId !== threadId ||
        this.agentTerminal(sessionId)?.id !== terminalId
      )
        return;
      if (!this.agentRunning(sessionId)) {
        await pause(RESUME_CHECK_MS);
        continue;
      }
      const launch = this.launches.get(terminalId);
      const { configDir } = session;
      const inbox =
        launch && codexInbox(session, launch, threadId, { searchPath, configDir }, this.env);
      if (!inbox) return;
      this.inboxes.set(terminalId, inbox);
      if (session.state === 'starting')
        this.store.updateSession(sessionId, { state: 'idle', attention: null });
      this.codexReconnected?.(sessionId, threadId);
      this.notifier.changed('sessions');
      const pending = this.continuations.get(terminalId);
      if (pending && !pending.queued && !pending.retry)
        await this.sendContinuation(sessionId, terminalId, pending);
      return;
    }
  }

  private clearContinuation(terminalId: string): void {
    const pending = this.continuations.get(terminalId);
    if (!pending) return;
    this.continuations.delete(terminalId);
    if (pending.initial && !this.stopping) {
      const sessionId = this.store.getTerminal(terminalId)?.sessionId;
      if (sessionId) this.store.setValue(initialPromptKey(sessionId), null);
    }
    this.notifier.changed('sessions');
  }

  private ownerSubmitted(terminalId: string, questionId?: string) {
    if (!this.continuations.get(terminalId)?.initial?.submitted) this.clearContinuation(terminalId);
    this.gemini.ownerSubmitted(terminalId, questionId);
  }

  /** Writes what the owner types in the app into a terminal. */
  ownerTypes(terminalId: string, data: string): void {
    if (this.gemini.awaitsPermission(terminalId)) {
      this.host.write(terminalId, data);
      return;
    }
    const terminal = this.store.getTerminal(terminalId);
    const session = terminal?.kind === 'agent' ? this.store.getSession(terminal.sessionId) : null;
    const held = this.heldKeys.get(terminalId);
    if (held && !(session && this.dialogOpen(session.id))) {
      held.push(data);
      return;
    }
    const launch = this.launches.get(terminalId);
    if (launch?.firstKeys && !launch.checkedKeys) {
      launch.firstKeys.keys.push(data);
      return;
    }
    if (
      launch &&
      !launch.firstKeys &&
      session &&
      (!launch.stateFile || readShellJob(launch.stateFile) === 'agent') &&
      !this.gemini.has(terminalId) &&
      (/[\r\n]/.test(data) ||
        data.includes(KITTY_ENTER) ||
        data.includes('\x03') ||
        data.includes('\x04'))
    ) {
      const group = this.host.foregroundGroup(terminalId, true);
      const { name: foreground, agy } = this.observeForeground(terminalId);
      const script = launch.job && runsScript(launch.job.members.get(launch.job.pid)!);
      const wrapper = script && launch.job?.members.size === 1;
      if (
        !agy &&
        (group || launch.stateFile) &&
        session.state !== 'ended' &&
        session.state !== 'archived' &&
        !launch.checkedKeys &&
        (launch.group === undefined || ((!launch.job || wrapper) && launch.group === group))
      ) {
        if (group && group === this.host.pid(terminalId)) {
          launch.group = group;
        } else if (
          launch.stateFile ||
          (group && !otherProfileCommand(launch.command, [foreground], session.agent))
        ) {
          if ((!launch.job || wrapper) && !this.stopping) {
            // An exit key can end the first client before the startup scan sees it.
            if (group) launch.group ??= group;
            const keys = [data];
            const pending = { keys, changed: false };
            launch.firstKeys = pending;
            const observed = this.geminiObservations.get(launch);
            const captured = this.scanGeminiJobs([terminalId])
              .then(async () => {
                for (const key of keys) {
                  await this.refreshAgents();
                  if (this.stopping || this.closing.has(session.id)) return;
                  const scanned = (await this.scanGeminiJobs([terminalId])).get(terminalId);
                  if (
                    this.launches.get(terminalId) !== launch ||
                    this.stopping ||
                    this.closing.has(session.id) ||
                    scanned?.blocked == null ||
                    (scanned.shellControl && keys.length !== 1) ||
                    (launch.stateFile && readShellJob(launch.stateFile) !== 'agent') ||
                    pending.changed ||
                    (scanned.group !== undefined && scanned.group !== group) ||
                    (!scanned.blocked && this.geminiObservations.get(launch) !== observed) ||
                    !this.agentRunning(session.id) ||
                    this.host.foregroundGroup(terminalId, true) !== (scanned.group ?? group) ||
                    this.observeForeground(terminalId).name !== foreground ||
                    scanned.jobUnchanged?.() === false
                  )
                    return;
                  launch.group ??= scanned.group ?? group;
                  this.writeOwnerInput(terminalId, key, this.store.getSession(session.id));
                  if (scanned.shellControl) return;
                }
                launch.checkedKeys = true;
              })
              .catch(() => {
                launch.clientChanged = true;
                process.stderr.write('Could not write keys to the agent terminal.\n');
              })
              .finally(() => {
                this.geminiScans.delete(captured);
                delete launch.firstKeys;
              });
            this.geminiScans.set(captured, new Set([session.id]));
            return;
          }
          launch.group = group;
        } else if (foreground && shellProgram.test(programName(foreground))) {
          launch.group = group;
        }
      }
      if (
        !agy &&
        !this.stopping &&
        (!launch.job || script) &&
        this.store.value(geminiKey(session.id)) !== 'active'
      ) {
        void this.scanGeminiJobs([terminalId]).catch(() => {
          process.stderr.write('Could not check the terminal for Gemini before input.\n');
        });
      }
    }
    this.writeOwnerInput(terminalId, data, session);
  }

  private writeOwnerInput(terminalId: string, data: string, session: SessionRecord | null) {
    this.host.write(terminalId, data);
    // The keys that answer a dialog of the agent do not go into its input box.
    if (session && (takesInput(session, 'now') || session.state === 'starting')) {
      if (this.drafts.typed(terminalId, data)) this.ownerSubmitted(terminalId);
      if (!this.drafts.has(terminalId)) this.draftGone(session.id, terminalId);
    }
  }

  /**
   * Writes the keys that the owner pressed while text was submitted. They are for the input box
   * of the agent. Drop them if the client changes or Gemini cannot rule out an approval.
   */
  private async releaseKeys(
    sessionId: string,
    terminalId: string,
    canWrite: () => Promise<boolean>,
    changed: () => boolean,
  ): Promise<void> {
    while (this.heldKeys.get(terminalId)?.length) {
      // A fork can close its dialog without sending a session change to wake us.
      if (!(await canWrite()) || changed() || this.gemini.blocksInput(terminalId)) break;
      if (this.dialogOpen(sessionId)) {
        await this.nextChange();
        continue;
      }
      const data = this.heldKeys.get(terminalId)?.shift();
      if (data === undefined) break;
      this.writeOwnerInput(terminalId, data, this.store.getSession(sessionId));
    }
  }

  private blocksMessages(id: string): boolean {
    const launch = this.launches.get(id);
    return (
      !!(launch && isAgyCommand(launch.command, launch.shell)) || this.observeForeground(id).agy
    );
  }

  /** Checks the live jobs of sessions with pending feedback before auto-fix records a send. */
  async refreshAutoFixTargets(sessionIds: Iterable<string>): Promise<void> {
    await this.refreshAgents();
    if (this.stopping) return;
    const jobs = [];
    for (const sessionId of sessionIds) {
      const id = this.agentTerminal(sessionId)?.id;
      if (!id || !this.agentRunning(sessionId)) continue;
      const launch = this.launches.get(id);
      if (!launch || this.gemini.has(id) || this.blocksMessages(id) || this.inboxes.has(id))
        continue;
      jobs.push({ launch, id });
    }
    if (!jobs.length) return;
    const scans = await this.scanGeminiJobs(jobs.map((job) => job.id));
    for (const { launch, id } of jobs) {
      if (scans.get(id)?.blocked === false) this.blockedAutoFix.delete(launch);
      else this.blockedAutoFix.add(launch);
    }
  }

  /** False when feedback must stay with the owner. Refresh auto-fix targets before sending. */
  canAutoFix(sessionId: string): boolean {
    if (!this.agentRunning(sessionId)) return false;
    const id = this.agentTerminal(sessionId)!.id;
    if (this.gemini.has(id)) return !!this.geminiDeliveryStatus(sessionId);
    const launch = this.launches.get(id);
    return (
      !this.blocksMessages(id) &&
      (!launch || this.inboxes.has(id) || !this.blockedAutoFix.has(launch))
    );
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
    if (id === undefined || this.inboxes.has(id) || this.gemini.has(id)) return true;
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

  /** Waits for a session change or cancellation. */
  private nextChange(signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const wake = () => {
        this.wakes.delete(wake);
        signal?.removeEventListener('abort', wake);
        resolve();
      };
      this.wakes.add(wake);
      signal?.addEventListener('abort', wake, { once: true });
    });
  }

  /**
   * Sends a message to the agent: through its inbox, or else as typed input, which waits
   * while the input box holds a draft of the owner or a dialog is open. The message can also
   * wait behind others: `ready`, when given, runs just before the message goes out, and again
   * before the typing when the inbox did not take it. When it returns false, nothing is sent.
   * True means queued. Use deliverToAgent to confirm delivery. Await refreshAgents first.
   */
  sendToAgent(sessionId: string, text: string, options: SendOptions): boolean {
    return this.sendBatchToAgent(sessionId, [text], options) !== null;
  }

  /**
   * True once the inbox accepts the message or the terminal writes Enter. False means
   * delivery was refused or could not be confirmed. Await refreshAgents first.
   */
  deliverToAgent(sessionId: string, text: string, options: SendOptions): Promise<boolean> {
    return this.sendBatchToAgent(sessionId, [text], options) ?? Promise.resolve(false);
  }

  /** Null on refusal. Stops at the first failed message and calls onSubmitted per successful part. */
  sendBatchToAgent(
    sessionId: string,
    texts: string[],
    options: SendOptions,
  ): Promise<boolean> | null {
    if (!this.agentRunning(sessionId)) {
      this.noteUnreadableGroups(sessionId);
      return null;
    }
    const id = this.agentTerminal(sessionId)!.id;
    if (this.gemini.has(id))
      return this.stopping ||
        this.closing.has(sessionId) ||
        !texts.length ||
        (this.geminiStatus(sessionId) && !this.geminiDeliveryStatus(sessionId))
        ? null
        : this.geminiMessages.enqueue(sessionId, texts, options);
    if (this.blocksMessages(id)) return null;
    let sent = null;
    for (const text of texts)
      sent = this.enqueueMessage(sessionId, id, text, options, sent !== null);
    return sent;
  }

  private enqueueMessage(
    sessionId: string,
    id: string,
    text: string,
    options: SendOptions,
    requiresPrevious: boolean,
  ): Promise<boolean> {
    const before = this.messages.get(id);
    const mustWait =
      before || this.typing.has(id) || this.drafts.has(id) || this.dialogOpen(sessionId);
    const sent = (
      !mustWait && !this.inboxes.has(id)
        ? this.deliver(sessionId, id, text, options, true)
        : (before ?? Promise.resolve(true)).then((delivered) =>
            requiresPrevious && !delivered ? false : this.deliver(sessionId, id, text, options),
          )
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
    {
      label,
      signal,
      ready,
      canSubmit,
      beforeSubmit,
      onInboxRejected,
      returnOnInboxRejection,
      inboxOnly,
      onSubmitted,
      onUnconfirmed,
    }: SendOptions,
    atOnce = false,
  ): Promise<boolean> {
    const due = () => !signal?.aborted && (ready?.() ?? true);
    let failed: AgentInbox | undefined;
    for (;;) {
      if (signal?.aborted) return false;
      const inbox = this.inboxes.get(terminalId);
      const open = inbox && inbox !== failed ? await inbox.open() : null;
      if (!atOnce && !(await this.stillRuns(sessionId, terminalId))) {
        open?.close();
        return false;
      }
      atOnce = false;
      // A hook can change where the agent takes messages during the waits.
      if (this.inboxes.get(terminalId) !== inbox) {
        open?.close();
        continue;
      }
      if (!open && inboxOnly) return false;
      if (open) {
        if (this.stopping || !due()) {
          open.close();
          return false;
        }
        const message = labelled(text, label, this.messageCodes.get(sessionId) ?? null);
        try {
          beforeSubmit?.(true);
        } catch (error) {
          open.close();
          throw error;
        }
        const submission = open.send(message).then(
          (accepted) => {
            if (accepted) onSubmitted?.();
            return accepted;
          },
          (error: unknown) => {
            onUnconfirmed?.();
            throw error;
          },
        );
        if (onSubmitted) this.inboxSubmissions.add(submission);
        try {
          if (await submission) return true;
        } finally {
          this.inboxSubmissions.delete(submission);
        }
        onInboxRejected?.();
        if (this.stopping || returnOnInboxRejection) return false;
      }
      failed = inbox;
      // Before the first hook, a login or trust dialog can be open that no event tells of.
      const waits = () =>
        this.drafts.has(terminalId) || this.dialogOpen(sessionId) || this.queueOpen(sessionId);
      if (waits()) {
        if (this.drafts.has(terminalId)) this.noteWait(sessionId, terminalId, label.purpose);
        if (signal?.aborted) return false;
        await this.nextChange(signal);
        continue;
      }
      let held = false;
      const typed = await this.queueTyping(
        sessionId,
        text,
        true,
        undefined,
        () => {
          held = waits() || this.inboxes.get(terminalId) !== inbox;
          return !held && due();
        },
        () => !signal?.aborted && (canSubmit?.() ?? true),
        beforeSubmit,
        onInboxRejected,
        onSubmitted,
        signal,
      );
      if (!held) return typed === true;
    }
  }

  private async terminalRows(
    terminal: TerminalRecord,
    pid: number,
    rows: ProcessRow[],
    pinned: Set<number>,
    forStop = false,
  ) {
    const family = this.remainingPrograms.get(terminal.sessionId);
    if (!family?.job || this.host.pid(terminal.id) !== pid) return rows;
    const identity = this.host.windowsShell(terminal.id);
    const interactive = identity?.pid ?? pid;
    const job = family.job;
    const foreground = (list: ProcessRow[]) =>
      foregroundMembers(list, shellChildren(list, interactive, identity?.started));
    const scan = (list: ProcessRow[], retry?: { pinnedOutside: Set<number> }) => {
      const outside = retry?.pinnedOutside ?? new Set<number>();
      const shell =
        identity &&
        list.find((row) => row.pid === identity.pid && row.started === identity.started);
      const replacedShell = identity && !shell;
      const incomplete = new Map<number, ProcessRow>();
      const live = new Map<number, ProcessRow>();
      const local = list.filter((row) => {
        if (!isAgyExecutableName(row.name ?? '')) return !replacedShell || row.pid !== interactive;
        if (!row.started) return !outside.has(row.pid);
        const member =
          shell?.started && BigInt(row.started) < BigInt(shell.started)
            ? false
            : job.membership(row.pid, row.started);
        if (member === false) {
          outside.add(row.pid);
          return false;
        }
        if (member === null) incomplete.set(row.pid, row);
        else live.set(row.pid, row);
        return true;
      });
      const failedRechecks = new Set<number>();
      const linked = shell
        ? family.windowsTerminalRows(local, pid, interactive, {
            failedRechecks,
            incomplete,
            foreground,
          })
        : local;
      // Processes first seen after Windows pinned the process IDs have no creation time.
      const clients = antigravityProcesses(linked, pid, 'win32', incomplete);
      const marked: number[] = [];
      for (const [id, client] of live) {
        if (!retry && incomplete.has(id) && clients?.includes(id)) continue;
        const same = family.sameWindowsTerminal(shell, client);
        if (same && forStop && incomplete.has(id)) marked.push(id);
        if (same !== false) continue;
        outside.add(id);
        incomplete.delete(id);
      }
      return {
        linked: outside.size ? linked.filter((row) => !outside.has(row.pid)) : linked,
        clients: clients?.filter((id) => !outside.has(id)) ?? null,
        incomplete,
        outside,
        shell,
        failedRechecks,
        marked,
      };
    };
    // Git Bash can exit between the process snapshot and the creation time lookup.
    const unresolved = (list: ProcessRow[], outside: Set<number>) => {
      const shells = new Set(
        list
          .filter((row) => !row.started && /^(sh|bash)$/i.test(row.name ?? ''))
          .map((row) => row.pid),
      );
      const parents = new Set<number>();
      for (const child of list) {
        if (
          child.pid === pid ||
          outside.has(child.pid) ||
          !shells.has(child.ppid) ||
          !child.started
        )
          continue;
        if (job.includes(child.pid, child.started)) parents.add(child.ppid);
      }
      return parents;
    };
    const { linked, clients, incomplete, outside, failedRechecks } = scan(rows);
    const unresolvedShells = unresolved(rows, outside);
    const wrappers = new Map(
      rows
        .filter((row) => unresolvedShells.has(row.pid) || failedRechecks.has(row.pid))
        .map((row) => [row.pid, row]),
    );
    const replay = !forStop && !!this.launches.get(terminal.id)?.firstKeys;
    // A fresh list can lose evidence of Gemini or reveal another recipient.
    if (clients && !incomplete.size && (!wrappers.size || (clients.length && !replay)))
      return linked;
    const pinnedOutside = new Set<number>();
    const snapshot = await this.readProcesses(true, (row) => {
      if (isAgyExecutableName(row.name) && job.membership(row.pid, undefined) === false)
        pinnedOutside.add(row.pid);
    }).catch(() => []);
    const retry = scan(snapshot, { pinnedOutside });
    const fresh = retry.linked;
    if (!retry.clients) return [];
    const byPid = new Map(snapshot.map((row) => [row.pid, row]));
    const sameClient = (before: ProcessRow, after: ProcessRow, verifiedParent = false) =>
      before.name === after.name &&
      before.ppid === after.ppid &&
      (before.started
        ? before.started === after.started
        : pinned.has(before.pid) || verifiedParent);
    const isGemini = (row: ProcessRow) => isAgyExecutableName(row.name ?? '');
    if (forStop && clients && !fresh.some(isGemini)) {
      const ruledOut = linked.filter(isGemini).every((before) => {
        const current = byPid.get(before.pid);
        return (
          incomplete.has(before.pid) &&
          retry.outside.has(before.pid) &&
          current &&
          sameClient(before, current)
        );
      });
      if (ruledOut) return fresh;
    }
    const sameForeground = (ids: number[]) => {
      if (wrappers.size || retry.failedRechecks.size || unresolved(snapshot, retry.outside).size)
        return false;
      const before = foreground(linked);
      const after = foreground(fresh);
      if (before.size !== after.size) return false;
      // A replacement parent would be younger than the surviving Gemini client.
      const parents = new Set(fresh.filter((row) => ids.includes(row.pid)).map((row) => row.ppid));
      for (const [id, row] of before) {
        const current = after.get(id);
        if (!current || !sameClient(row, current, parents.has(id))) return false;
      }
      return true;
    };
    const recipientsChanged =
      !forStop &&
      retry.clients.length > 0 &&
      (clients?.length !== retry.clients.length ||
        retry.clients.some(
          (id) =>
            !clients.includes(id) ||
            !sameClient(
              rows.find((row) => row.pid === id)!,
              byPid.get(id)!,
            ),
        ) ||
        (replay && !sameForeground(retry.clients)));
    if (retry.incomplete.size || recipientsChanged) {
      const confirmed = retry.clients.filter((id) => !retry.incomplete.has(id));
      confirmed.push(...retry.marked);
      if (confirmed.length) this.recordGeminiClients(terminal.sessionId, fresh, confirmed);
      return [];
    }
    if (retry.clients.length) return fresh;
    if (retry.failedRechecks.size || unresolved(snapshot, retry.outside).size) return [];
    const attachedPids = new Set(
      fresh.filter((row) => row.ppid === interactive).map((row) => row.pid),
    );
    const absentWrappers = new Map(wrappers);
    for (const wrapper of wrappers.values()) {
      const current = byPid.get(wrapper.pid);
      if (!current) continue;
      if (!wrapper.started || !current.started || current.started === wrapper.started) return [];
      if (!attachedPids.has(current.pid)) {
        const member = job.membership(current.pid, current.started);
        if (
          member === null ||
          (member && family.sameWindowsTerminal(retry.shell, current) !== false)
        )
          return [];
      }
      absentWrappers.delete(wrapper.pid);
    }
    if (clients?.some((id) => !incomplete.has(id))) return [];
    for (const [id, before] of incomplete) {
      const client = byPid.get(id);
      if (!client || !sameClient(before, client)) return [];
      if (retry.outside.has(id)) continue;
      if (!isAgyExecutableName(client.name ?? '') && attachedPids.has(id)) {
        incomplete.delete(id);
        continue;
      }
      if (client.started && job.membership(id, client.started) === false) continue;
      if (family.sameWindowsTerminal(retry.shell, client) !== false) return [];
    }
    // A surviving helper must not inherit a message from a client that exited.
    const roots = new Set<number>();
    for (const [list, parents] of [
      [linked, wrappers],
      [fresh, absentWrappers],
    ] as const) {
      for (const row of list) {
        if (parents.has(row.pid)) continue;
        const wrapper = parents.get(row.ppid);
        if (wrapper?.started && row.started && BigInt(row.started) < BigInt(wrapper.started))
          continue;
        if (wrapper && failedRechecks.has(row.ppid) && !attachedPids.has(row.pid)) return [];
        if (row.ppid === interactive || wrapper) roots.add(row.pid);
      }
    }
    const recipients = (list: ProcessRow[], raw = false) => {
      const local = incomplete.size ? list.filter((row) => !incomplete.has(row.pid)) : list;
      return foregroundMembers(
        local,
        local.filter((row) => roots.has(row.pid) && (raw || row.ppid === interactive)),
      );
    };
    const attached = recipients(linked);
    if (attached.size && !isDeepStrictEqual(attached, recipients(fresh))) return [];
    const before = recipients(rows, true);
    if ([...before.values()].some((row) => !row.started)) return [];
    return isDeepStrictEqual(before, recipients(snapshot, true)) ? fresh : [];
  }

  private checkGeminiJob(sessionId: string, rows: ProcessRow[], shell: number): JobCheck {
    const processes = antigravityProcesses(rows, shell);
    if (!processes) return { blocked: null };
    if (!processes.length) return { blocked: false };
    const clients = this.recordGeminiClients(sessionId, rows, processes);
    if (clients.size !== processes.length) return { blocked: null };
    return { blocked: true, clients };
  }

  private recordGeminiClients(sessionId: string, rows: ProcessRow[], processes: number[]) {
    const job = this.remainingPrograms.get(sessionId)?.job;
    const clients = new Map<number, string | undefined>();
    const listed = new Map(rows.map((row) => [row.pid, row]));
    const probes = new Set(
      processes.filter((pid) => listed.get(pid)?.agyCheck ?? isGeminiCheck(pid)),
    );
    let active = false;
    for (const pid of processes) {
      const started = listed.get(pid)?.started;
      // A client or version probe can exit while Windows reads any of the command lines.
      if (job && (!started || !job.includes(pid, started))) continue;
      clients.set(pid, started);
      if (!probes.has(pid)) active = true;
    }
    if (clients.size) this.noteGeminiJob(sessionId);
    if (active) this.store.setValue(geminiKey(sessionId), 'active');
    return clients;
  }

  private noteGeminiJob(sessionId: string) {
    const launch = this.launchOf(sessionId);
    if (launch) this.geminiObservations.set(launch, Symbol());
  }

  private async waitForGeminiScans(sessionId: string) {
    // A slower scan can still see a client that exited before Stop or Reopen.
    for (const [scan, ids] of this.geminiScans) {
      if (ids.has(sessionId)) await scan;
    }
  }

  private async scanGeminiJobs(ids: string[], forPrompt = false) {
    const jobs = ids.flatMap((id) => {
      const terminal = this.store.getTerminal(id);
      const pid = this.host.pid(id);
      if (!terminal || !pid || this.closing.has(terminal.sessionId)) return [];
      const windows = this.remainingPrograms.get(terminal.sessionId)?.windowsInputScan(pid);
      return [{ terminal, pid, windows }];
    });
    const result = new Map<string, JobCheck>();
    if (!jobs.length) return result;
    const scan = this.trackStop(async () => {
      using handles = new DisposableStack();
      const { pin, pinned } = pinWindowsClients(handles);
      const recordJobs = new Map<string, () => void>();
      const snapshot = await this.readProcesses(true, pin);
      for (const { terminal, pid, windows } of jobs) {
        const rows = await this.terminalRows(
          terminal,
          pid,
          windows?.filter(snapshot) ?? snapshot,
          pinned,
        );
        const check = this.checkGeminiJob(terminal.sessionId, rows, pid);
        if (windows) check.jobUnchanged = windows.unchanged;
        result.set(terminal.id, check);
        const launch = this.launches.get(terminal.id);
        if (check.blocked === null || !launch) continue;
        const shell = rows.find((row) => row.pid === pid)!;
        // An exec wrapper can keep the shell's group. Check it for Gemini, but never type into it.
        if (!launch.stateFile && shell.tpgid === shell.pgid) {
          check.blocked = null;
          continue;
        }
        if (!launch.stateFile) check.group = shell.tpgid;
        const family = launch.stateFile
          ? this.remainingPrograms.get(terminal.sessionId)
          : undefined;
        const sessionJob = family?.job;
        // Git Bash keeps one marker across all the commands on a line.
        const interactive = launch.stateFile ? this.host.interactivePid(terminal.id) : null;
        const bash = interactive ? rows.find((row) => row.pid === interactive) : undefined;
        const liveBash = () => {
          if (!sessionJob) return true;
          const original = this.host.windowsShell(terminal.id);
          return (
            !!bash?.started &&
            bash.pid === original?.pid &&
            bash.started === original.started &&
            sessionJob.includes(bash.pid, bash.started)
          );
        };
        if (check.blocked && !(sessionJob && launch.firstKeys)) {
          if (!liveBash()) check.blocked = null;
          continue;
        }
        let job: ProcessRow | undefined;
        const throughUnreadableHelper = sessionJob && new Set<number>();
        if (launch.stateFile) {
          const children = shellChildren(rows, interactive, sessionJob && bash?.started);
          const keys = launch.firstKeys?.keys;
          // A Bash builtin such as read takes a manual control key in the shell itself.
          if (
            !children.length &&
            !launch.job &&
            keys?.length === 1 &&
            ['\r', '\n', KITTY_ENTER, '\x03', '\x04'].includes(keys[0]!)
          )
            check.shellControl = bash;
          if (launch.firstKeys && interactive && children.length > 1)
            check.recipients = foregroundMembers(rows, children, throughUnreadableHelper);
          if (children.length === 1 && readShellJob(launch.stateFile) === 'agent')
            job = children[0];
        } else {
          job = rows.find((row) => row.pid === shell.tpgid && !row.zombie);
          if (!job && launch.firstKeys)
            check.recipients = new Map(
              rows
                .filter((row) => row.pgid === shell.tpgid && !row.zombie)
                .map((row) => [row.pid, row]),
            );
        }
        const current = job && foregroundJob(rows, job, throughUnreadableHelper);
        const members = current?.members ?? check.recipients;
        const liveRecipients = () => {
          if (!members) return liveBash();
          if (!sessionJob)
            return [...members.values()].every((row: Recipient) => row.invocation !== null);
          for (const row of members.values()) {
            if (
              throughUnreadableHelper?.has(row.pid) &&
              family?.sameWindowsTerminal(bash, row) !== true
            )
              return false;
          }
          for (const row of members.values()) {
            if (!row.started || !sessionJob.includes(row.pid, row.started)) return false;
          }
          return liveBash();
        };
        if (!liveRecipients()) {
          check.blocked = null;
          continue;
        }
        if (check.clients) {
          if (!members?.size || [...check.clients.keys()].some((id) => !members.has(id)))
            check.blocked = null;
          else check.recipients = members;
          continue;
        }
        if (!job || !current) {
          if (
            forPrompt ||
            launch.message ||
            (launch.firstKeys && !check.recipients && !check.shellControl)
          )
            check.blocked = null;
          continue;
        }
        const agent = this.get(terminal.sessionId).agent;
        const agents = [agent, 'claude', 'codex'];
        const names = Array.from(current.members.values(), (row) => row.name);
        const setup =
          (!launch.job &&
            current.hasHelper &&
            names.length === 1 &&
            (!agents.includes(job.name ?? '') || runsScript(job))) ||
          Array.from(current.members.values()).some(
            (row) => !launch.job?.members.has(row.pid) && isProfileCheck(row.pid, row.name),
          );
        // The hosted MCP launcher checks the configuration in sh before it execs the agent.
        const starting =
          ['sh', 'dash', 'bash'].includes(job.name ?? '') &&
          ((claudeCommand(launch.command, launch.shell).matches && !names.includes('claude')) ||
            (codexCommand(launch.command, launch.shell).matches && !names.includes('codex'))) &&
          mayRunMcpLauncher(job.pid, terminal.id);
        const loneShell = names.length === 1 && shellProgram.test(job.name ?? '');
        const other = otherProfileCommand(launch.command, names, agent, current);
        if (sessionJob && !liveRecipients()) {
          check.blocked = null;
          continue;
        }
        if (sessionJob || launch.firstKeys) check.recipients = current.members;
        if (loneShell || setup || starting || (other ?? forPrompt)) check.blocked = true;
        const message = launch.message;
        recordJobs.set(terminal.id, () => {
          if (message) {
            if (message.recipient && replacedClient(message.recipient, current))
              message.changed = true;
            message.recipient = current;
          }
          if (launch.job && replacedClient(launch.job, current)) launch.clientChanged = true;
          if (check.blocked) return;
          if (!launch.stateFile) launch.group ??= shell.tpgid;
          if (!launch.clientChanged) launch.job = current;
          else if (forPrompt) check.blocked = true;
        });
      }
      for (const [id, check] of result) {
        const { blocked, jobUnchanged, ...identity } = check;
        if (blocked !== null) {
          if (jobUnchanged?.() === false) check.blocked = null;
          else recordJobs.get(id)?.();
        }
        const pending = this.launches.get(id)?.firstKeys;
        if (!pending) continue;
        pending.initial ??= identity;
        if (check.blocked === null || !isDeepStrictEqual(pending.initial, identity))
          pending.changed = true;
      }
      return result;
    });
    this.geminiScans.set(scan, new Set(jobs.map(({ terminal }) => terminal.sessionId)));
    try {
      return await scan;
    } finally {
      this.geminiScans.delete(scan);
    }
  }

  private observeForeground(id: string): { name: string | null; agy: boolean } {
    // A status check can end between the two reads. Read its arguments before its name.
    const group = this.host.foregroundGroup(id, true);
    const check = !!group && isGeminiCheck(group);
    const name = this.host.foreground(id);
    const agy = isAgyExecutableName(basename(name ?? ''));
    if (!agy || this.gemini.has(id)) return { name, agy };
    const terminal = this.store.getTerminal(id);
    if (terminal) this.noteGeminiJob(terminal.sessionId);
    if (terminal && this.store.value(geminiKey(terminal.sessionId)) !== 'active') {
      for (let attempt = 1; ; attempt++) {
        const current = this.host.foregroundGroup(id, true);
        const checks = !!current && isGeminiCheck(current);
        // The name can belong to another program than the arguments.
        if (current !== group || (check !== false && checks === false))
          return this.observeForeground(id);
        if (checks) break;
        // The arguments are unreadable for a moment while a program starts or ends.
        if (checks === false || attempt === AGY_READ_ATTEMPTS) {
          if (!check || isAgyExecutableName(basename(this.host.foreground(id) ?? '')))
            this.store.setValue(geminiKey(terminal.sessionId), 'active');
          break;
        }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
      }
    }
    return { name, agy };
  }

  /** True when the agent still runs in the same terminal, from a fresh read. */
  private async stillRuns(sessionId: string, terminalId: string): Promise<boolean> {
    await this.refreshAgents();
    return this.agentRunning(sessionId) && this.agentTerminal(sessionId)?.id === terminalId;
  }

  /**
   * Returns null if the agent is not running or Gemini already awaits permission.
   * Only a message has `ready`. Its Enter waits while a dialog of the agent is open.
   */
  private queueTyping(
    sessionId: string,
    text: string,
    submit: boolean,
    prompt?: { questionId: string | undefined; current: () => boolean; submitted: () => void },
    ready?: () => boolean,
    canSubmit?: () => boolean,
    beforeSubmit?: () => void,
    onRejected?: () => void,
    onSubmitted?: () => void,
    signal?: AbortSignal,
  ): Promise<boolean> | null {
    if (!this.agentRunning(sessionId)) {
      this.noteUnreadableGroups(sessionId);
      return null;
    }
    const id = this.agentTerminal(sessionId)!.id;
    const native = this.gemini.has(id);
    const launch = this.launches.get(id);
    const observed = launch && this.geminiObservations.get(launch);
    const message = ready && { name: this.observeForeground(id).name, changed: false };
    let scannedGroup: number | undefined;
    let jobUnchanged: JobCheck['jobUnchanged'];
    const changed = () => {
      if (this.launches.get(id) !== launch) return true;
      if (native) return !this.gemini.has(id);
      const { name, agy } = this.observeForeground(id);
      if (message && message.name !== name) message.changed = true;
      if (agy) return true;
      if (scannedGroup !== undefined && this.host.foregroundGroup(id, true) !== scannedGroup)
        return true;
      if (launch && this.geminiObservations.get(launch) !== observed) return true;
      if (jobUnchanged?.() === false) return true;
      if (message) return message.changed;
      return launch?.clientChanged || this.store.value(geminiKey(sessionId)) === 'active';
    };
    const blocked = () =>
      (prompt && !prompt.current()) || changed() || (native && this.gemini.blocksInput(id));
    if (blocked()) return null;
    const cancelled = signal && Promise.withResolvers<boolean>();
    const checkJob = !native && this.launches.has(id);
    let recipients: JobCheck['recipients'];
    const checkRecipient = async () => {
      await this.waitForGeminiScans(sessionId);
      if (!(await this.stillRuns(sessionId, id)) || this.stopping || this.closing.has(sessionId))
        return false;
      const jobs = await this.scanGeminiJobs([id], !!prompt);
      const job = jobs.get(id);
      if (job?.blocked !== false) return false;
      if (recipients && !isDeepStrictEqual(recipients, job.recipients)) return false;
      recipients ??= job.recipients;
      scannedGroup = job.group;
      jobUnchanged = job.jobUnchanged;
      return this.agentRunning(sessionId) && this.agentTerminal(sessionId)?.id === id;
    };
    const canWrite = checkJob ? checkRecipient : () => this.stillRuns(sessionId, id);
    // Claude Code takes text and an Enter that arrive in one write as a paste, and does not
    // submit it. A separate write a moment later is a key press. A message waits for the one
    // before it, so that two messages do not run together. The agent can exit during a wait,
    // and the shell that stays must not get the text, so a write after a wait checks it again.
    const type = async (waited: boolean): Promise<boolean> => {
      if (message && launch) launch.message = message;
      if ((waited || checkJob) && (!(await canWrite()) || blocked())) return false;
      const input = toInputText(text);
      if (ready && (!ready() || changed())) return false;
      this.host.write(id, input);
      if (!submit) {
        this.drafts.typed(id, input);
        return true;
      }
      // Keys of the owner between the text and the Enter would go out with the message.
      this.heldKeys.set(id, []);
      await pause(SUBMIT_DELAY_MS);
      for (;;) {
        if (!(await canWrite()) || blocked()) {
          if (this.launches.has(id)) this.drafts.typed(id, input);
          return false;
        }
        // No wait can come between this look and the Enter, which would answer a dialog.
        if (!ready || !this.dialogOpen(sessionId)) break;
        if (signal?.aborted) cancelled?.resolve(false);
        await this.nextChange(signal?.aborted ? undefined : signal);
      }
      try {
        const submitNow = !canSubmit || canSubmit();
        if (submitNow) beforeSubmit?.();
        if (message && changed()) {
          if (submitNow && beforeSubmit) onRejected?.();
          if (this.launches.has(id)) this.drafts.typed(id, input);
          return false;
        }
        if (!submitNow) {
          const breaks = input.split(SOFT_NEWLINE).length - 1;
          this.host.write(id, '\x15' + '\x7f\x15'.repeat(breaks));
          return false;
        }
        this.host.write(id, SUBMIT);
        if (native) this.ownerSubmitted(id, prompt?.questionId);
      } catch (error) {
        this.drafts.typed(id, input);
        throw error;
      }
      this.drafts.typed(id, SUBMIT);
      this.draftGone(sessionId, id);
      prompt?.submitted();
      onSubmitted?.();
      await pause(SUBMIT_DELAY_MS);
      return true;
    };
    const before = this.typing.get(id);
    const afterWait = () => type(true);
    const typed = before ? before.then(afterWait, afterWait) : type(false);
    // The next text waits for the held keys too, but the sender of this one does not.
    const release = async () => {
      try {
        await this.releaseKeys(sessionId, id, canWrite, changed);
      } finally {
        this.heldKeys.delete(id);
        if (ready && launch) delete launch.message;
      }
    };
    const released = typed.then(release, release);
    this.typing.set(id, released);
    const done = () => {
      if (this.typing.get(id) === released) this.typing.delete(id);
    };
    void released.then(done, done);
    const result = typed.catch(() => false);
    return cancelled ? Promise.race([result, cancelled.promise]) : result;
  }

  /**
   * Types a saved prompt after earlier messages and presses Enter if `submit` is true.
   * Wait for the result before sending more keys. A submitted prompt counts as work.
   * Returns false if the job changed or Gemini cannot confirm that it accepts input.
   * A permission request leaves any text already typed in the draft.
   */
  sendPrompt(sessionId: string, text: string, submit: boolean): Promise<boolean> {
    return this.typePrompt(sessionId, text, submit);
  }

  private async typePrompt(
    sessionId: string,
    text: string,
    submit: boolean,
    question?: SessionRecord,
  ): Promise<boolean> {
    const terminalId = this.agentTerminal(sessionId)?.id;
    if (!terminalId) return false;
    const originalGroup = this.host.foregroundGroup(terminalId, true);
    const foreground = this.observeForeground(terminalId).name;
    const questionId =
      submit && this.gemini.has(terminalId) ? this.geminiMessages.questionId(sessionId) : undefined;
    await this.refreshAgents();
    if (this.agentTerminal(sessionId)?.id !== terminalId) return false;
    if (question && this.typing.has(terminalId)) return false;
    const group = this.host.foregroundGroup(terminalId, true);
    if (originalGroup !== null && originalGroup !== group) return false;
    const before = this.get(sessionId);
    const current = () => {
      if (question) {
        const session = this.get(sessionId);
        if (
          session.state !== 'needs_you' ||
          session.attentionKind !== 'question' ||
          session.attention !== question.attention ||
          !isDeepStrictEqual(session.attentionOptions, question.attentionOptions)
        )
          return false;
      }
      if (this.observeForeground(terminalId).name !== foreground) return false;
      const launch = this.launches.get(terminalId);
      if (launch?.stateFile) return readShellJob(launch.stateFile) === 'agent';
      return (
        group !== null &&
        (launch?.group === undefined || launch.group === group) &&
        this.host.foregroundGroup(terminalId, true) === group
      );
    };
    const submitted = () => {
      const current = this.get(sessionId);
      if (current.state !== before.state || current.attention !== before.attention) return;
      if (this.gemini.has(terminalId) && current.attentionKind === 'question') return;
      this.store.updateSession(sessionId, { state: 'working', attention: null });
      this.notifier.changed('sessions');
    };
    return this.queueTyping(sessionId, text, submit, { questionId, current, submitted }) ?? false;
  }

  /**
   * Pass the displayed Gemini question ID. A second answer is refused.
   * True means Gemini queued the answer or another agent received Enter.
   */
  async chooseOption(sessionId: string, option: number, questionId?: string): Promise<boolean> {
    const terminalId = this.agentTerminal(sessionId)?.id;
    if (!terminalId || (this.gemini.has(terminalId) && !questionId)) return false;
    const session = this.get(sessionId);
    if (session.state !== 'needs_you' || session.attentionKind !== 'question') return false;
    const text = session.attentionOptions?.[option];
    if (text === undefined) return false;
    if (questionId === undefined && !this.gemini.ownsSession(sessionId))
      return this.typePrompt(sessionId, text, true, session);
    await this.refreshAgents();
    if (this.agentTerminal(sessionId)?.id !== terminalId) return false;
    const launch = this.gemini.current(sessionId);
    if (!launch || !questionId) return false;
    const revision = launch.turnRevision;
    const ready = () => {
      const current = this.store.getSession(sessionId);
      return (
        current?.state === 'needs_you' &&
        current.attentionKind === 'question' &&
        current.attentionOptions?.[option] === text &&
        this.geminiMessages.questionId(sessionId) === questionId &&
        !launch.turn &&
        launch.turnRevision === revision &&
        this.gemini.current(sessionId) === launch &&
        !!this.geminiDeliveryStatus(sessionId)
      );
    };
    if (this.heldKeys.has(terminalId) || !ready()) return false;
    return this.sendToAgent(sessionId, text, {
      label: { from: 'owner', purpose: 'answer' },
      ready,
      questionId,
      pendingPrompt: () => this.typing.get(terminalId),
    });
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
    if (
      session.attentionKind !== 'permission' ||
      this.isCodexSession(session) ||
      this.gemini.ownsSession(sessionId)
    )
      return false;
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
    const managedSessions = () => this.store.listSessions().filter((session) => !session.outside);
    // A session that waits on a question that it asked with end_turn ended its turn.
    const betweenTurns = (session: Session) =>
      session.state === 'idle' ||
      (session.state === 'needs_you' && session.attentionKind === 'question');
    const idleClaudeShell = (session: Session) =>
      betweenTurns(session) && this.isClaudeCode(session.agent)
        ? this.agentShellPid(session.id)
        : null;
    let records = managedSessions();
    let rows: ProcessRow[] = [];
    if (records.some((session) => idleClaudeShell(session) !== null)) {
      rows = await this.processes();
      records = managedSessions();
    }
    const live = records.filter(isLive).map(publicSession);
    // A restart kills the watcher of a waiting session, so it counts as busy.
    const midTurn = live.filter(
      (session) =>
        (session.state !== 'starting' && !betweenTurns(session)) ||
        this.gemini.blocksRestart(session.id),
    );
    const background = live.filter((session) => {
      const pid = idleClaudeShell(session);
      return pid !== null && runsBackgroundCommands(rows, pid);
    });
    return {
      safe: midTurn.length === 0 && background.length === 0,
      midTurn,
      background,
      live,
      needsReopen: records.filter(this.canReopen).map(publicSession),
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
   * Marks unfinished hosted sessions for reopening and returns the interrupted conversations.
   * A completed session keeps its report until the owner starts another turn.
   */
  recoverAfterStart(waitsForDecision?: (sessionId: string) => boolean): Map<string, Interrupted> {
    removeOldMcpLaunches(this.shellStateDir);
    this.recoverRegistrations();
    const interrupted = new Map<string, Interrupted>();
    for (const stored of this.store.listSessions()) {
      const session = stored.agent === 'gemini' ? this.gemini.recoverQuestion(stored) : stored;
      const reviewProject = this.projects?.reviews.projectOf(session.id);
      if (reviewProject && this.projects) {
        if (session.state !== 'archived' && this.geminiConversation(session) === 'active') {
          this.clearInitialPrompt(session.id);
          this.store.updateSession(session.id, {
            needsReopen: true,
            state: 'idle',
            attention: null,
          });
          if (session.agentSessionId)
            this.projects.reviews.retireOnReconnect(
              session.id,
              session.agentSessionId,
              this.projects.reserveStart(reviewProject),
            );
          continue;
        }
        if (session.needsReopen) this.store.updateSession(session.id, { needsReopen: false });
        if (session.state !== 'archived') this.projects.reviews.retire(session.id);
        continue;
      }
      if (this.store.value(pendingLaunchKey(session.id)) === '1') {
        this.endPendingLaunch(session.id);
        continue;
      }
      const initial = this.savedInitialPrompt(session.id);
      if (initial) {
        const fresh =
          initial.conversation === null &&
          (session.state === 'starting' || awaitingPrompt(session));
        const unconfirmed = fresh && !this.geminiConversation(session);
        if (unconfirmed && initial.automatic && !session.outside && !session.done) {
          this.failInterruptedStart(session, initial);
          continue;
        }
        if (
          !session.outside &&
          !session.done &&
          (unconfirmed || initial.conversation === session.agentSessionId) &&
          (fresh || awaitingPrompt(session)) &&
          (this.currentProjectPrompt(session, initial) ||
            (initial.automatic &&
              agentPrompt(this.agentConfig(session.agent)?.resume ?? '', this.shellName()) !==
                undefined))
        ) {
          // A spooled SessionEnd can name a conversation that never reported SessionStart.
          if (unconfirmed && session.agentSessionId)
            this.store.updateSession(session.id, {
              agentSessionId: null,
              transcriptPath: null,
              hooksSeen: false,
            });
          if (initial.instructions === null) {
            this.markStopped(session.id, 'Ended');
            this.store.addActivity(
              session.id,
              'Sessionhub could not recover the task because the shell can change its text. Check the original session and resubmit the task.',
              'attention',
            );
            continue;
          }
          interrupted.set(session.id, initial);
        } else this.store.setValue(initialPromptKey(session.id), null);
      }
      if (session.outside || session.state === 'ended' || session.state === 'archived') {
        if (session.needsReopen) this.store.updateSession(session.id, { needsReopen: false });
        continue;
      }
      const native = this.geminiConversation(session);
      if (!native && (session.done || this.projects?.discussions.of(session.id))) {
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
      const keepQuestion =
        initial &&
        !initial.submitted &&
        interrupted.has(session.id) &&
        session.state === 'needs_you' &&
        session.attentionKind === 'review' &&
        this.store.pendingQuestions(session.id).length > 0;
      // Keep the wait when the same conversation can resume.
      if (
        keepQuestion ||
        ((session.state === 'waiting' ||
          (session.state === 'needs_you' &&
            session.attentionKind === 'question' &&
            (native || waitsForDecision?.(session.id)))) &&
          session.agentSessionId &&
          this.agentConfig(session.agent)?.resume)
      ) {
        this.store.updateSession(session.id, { needsReopen: true });
        continue;
      }
      this.store.updateSession(session.id, { needsReopen: true, state: 'idle', attention: null });
    }
    return interrupted;
  }

  failUnsentReopen(session: SessionRecord): void {
    if (this.closing.has(session.id) || !this.hasUnsentContinuation(session)) return;
    const initial = this.savedInitialPrompt(session.id);
    if (initial?.automatic) this.failInterruptedStart(session, initial);
  }

  private failInterruptedStart(session: SessionRecord, initial: SavedProjectPrompt): void {
    this.store.transaction(() => {
      this.markStopped(session.id, 'Ended');
      const { projectId } = initial;
      if (!this.projects || session.projectId !== projectId) return;
      const stepIds = this.store
        .projectSteps(projectId)
        .filter(
          (step) =>
            initial.stepIds.includes(step.id) &&
            step.sessionId === session.id &&
            step.state === 'next',
        )
        .map((step) => step.id);
      if (!stepIds.length) return;
      this.projects.changePlan({
        projectId,
        sessionId: session.id,
        changes: stepIds.map((stepId) => ({ kind: 'assign', stepId, sessionId: null })),
      });
      if (this.store.projectAutopilot(projectId).enabled)
        this.projects.request(
          projectId,
          {
            kind: 'recordStartFailure',
            stepIds,
            message: initial.conversation
              ? 'Claude ended before it received the assignment on resume. Check the original worktree, then retry.'
              : 'Sessionhub restarted before the agent checked in. Check the original worktree, then retry.',
          },
          { sessionId: null, confirmed: [] },
        );
    });
  }

  private currentProjectPrompt(session: SessionRecord, initial: SavedProjectPrompt): boolean {
    if (initial.projectId !== session.projectId) return false;
    if (initial.submitted)
      return !!initial.conversation && initial.conversation === session.agentSessionId;
    const steps = this.store.projectSteps(initial.projectId);
    return initial.stepIds.every((id) =>
      steps.some(
        (step) => step.id === id && step.sessionId === session.id && step.state !== 'done',
      ),
    );
  }

  /** Queues one message when the client confirms that the interrupted conversation resumed. */
  async continueAfterRestart(session: SessionRecord, event?: HookEventParams): Promise<void> {
    if (!this.continuations.size || session.outside) return;
    const terminal = this.agentTerminal(session.id);
    if (!terminal) return;
    const pending = this.continuations.get(terminal.id);
    if (!pending) return;
    if (
      event?.event === 'Notification' &&
      (!pending.initial || event.payload.notification_type !== 'idle_prompt') &&
      (session.state === 'idle' || session.state === 'starting')
    )
      return;
    if (!event && awaitingPrompt(session) && pending.initial?.submitted) return;
    const ready = event
      ? event.event === 'SessionStart' && event.payload.session_id === pending.conversation
      : pending.geminiReady?.();
    if (
      (pending.initial ? !awaitingPrompt(session) : session.state !== 'idle') ||
      !ready ||
      (!event && !pending.queued && !!this.geminiMessages.pending(session.id))
    ) {
      this.clearContinuation(terminal.id);
      return;
    }
    if (ready !== 'wait' && !pending.queued && !pending.retry)
      await this.sendContinuation(session.id, terminal.id, pending);
  }

  private promptEnabled(session: SessionRecord, initial: SavedProjectPrompt | undefined): boolean {
    if (!initial || initial.submitted) return true;
    if (
      session.state !== 'idle' ||
      this.store.pendingQuestions(session.id).length ||
      this.store
        .pendingChanges(initial.projectId)
        .some((change) => change.requestedBy === session.id)
    )
      return false;
    if (!initial.automatic) return true;
    if (!this.store.projectAutopilot(initial.projectId).enabled) return false;
    const steps = this.store.projectSteps(initial.projectId);
    return initial.stepIds.every((id) =>
      steps.some((step) => step.id === id && hasCompletedDependencies(step, steps)),
    );
  }

  /** A paused or refused assignment can wait without holding a project slot. */
  retryProjectPrompts(canWake: (session: SessionRecord) => boolean): void {
    for (const [id, initial] of this.deferredReopens) {
      if (this.recovering.has(id)) continue;
      const session = this.store.getSession(id);
      if (
        !session?.needsReopen ||
        !awaitingPrompt(session) ||
        session.agentSessionId !== initial.conversation ||
        !this.currentProjectPrompt(session, initial)
      ) {
        this.deferredReopens.delete(id);
        continue;
      }
      if (!this.promptEnabled(session, initial) || !canWake(session)) continue;
      this.deferredReopens.delete(id);
      this.recovering.add(id);
      void this.recover(id, initial);
    }
    for (const [terminalId, pending] of this.continuations) {
      if (!pending.retry || !pending.initial) continue;
      const terminal = this.store.getTerminal(terminalId);
      const session = terminal && this.store.getSession(terminal.sessionId);
      if (
        !session ||
        !awaitingPrompt(session) ||
        session.agentSessionId !== pending.conversation ||
        !this.currentProjectPrompt(session, pending.initial)
      ) {
        this.clearContinuation(terminalId);
        continue;
      }
      if (
        pending.queued ||
        (pending.initial.refused && !this.inboxes.has(terminalId)) ||
        !this.promptEnabled(session, pending.initial) ||
        !canWake(session)
      )
        continue;
      void this.sendContinuation(session.id, terminalId, pending, canWake).catch((error: Error) => {
        process.stderr.write(`could not continue session ${session.id}: ${error.message}\n`);
      });
    }
  }

  private async sendContinuation(
    sessionId: string,
    terminalId: string,
    pending: Continuation,
    canWake?: (session: SessionRecord) => boolean,
  ): Promise<void> {
    pending.queued = true;
    const { initial, retry } = pending;
    const projectId = initial?.projectId ?? this.get(sessionId).projectId;
    let inboxOnly = !!initial?.refused;
    const submitted = () => {
      const launch = this.launches.get(terminalId);
      if (!projectId && launch && this.continuations.get(terminalId) === pending)
        launch.initialPromptPending = true;
    };
    const currentSession = () => {
      if (this.stopping) return;
      const current = this.store.getSession(sessionId);
      if (
        this.continuations.get(terminalId) === pending &&
        current &&
        (initial ? awaitingPrompt(current) : current.state === 'idle') &&
        current.agentSessionId === pending.conversation &&
        (!initial ||
          (!!this.store.value(initialPromptKey(sessionId)) &&
            this.currentProjectPrompt(current, initial))) &&
        this.agentTerminal(sessionId)?.id === terminalId
      )
        return current;
    };
    const ready = () => {
      const current = currentSession();
      return (
        !!current &&
        this.promptEnabled(current, initial) &&
        (canWake
          ? canWake(current)
          : !initial?.automatic || this.projectWakes?.().canReopenPrompt(current) !== false) &&
        (!pending.geminiReady || pending.geminiReady() === true)
      );
    };
    try {
      if (!this.promptEnabled(this.get(sessionId), initial)) return;
      // The hook can still be in the terminal's foreground job until it gets our reply.
      if (initial && !pending.geminiReady && !this.inboxes.has(terminalId)) {
        await pause(RESUME_CHECK_MS);
        if (!ready()) return;
      }
      if (!pending.geminiReady) await this.refreshAgents();
      if (ready()) {
        inboxOnly ||= !!initial?.instructions && this.inboxes.has(terminalId);
        await this.deliverToAgent(
          sessionId,
          initial?.instructions
            ? `[sessionhub restart] Sessionhub restarted before your first turn. Here is your original assignment.\n\n${initial.instructions}`
            : '[sessionhub restart] Sessionhub restarted and interrupted your turn. Check what already finished, then continue where you left off. Ask the owner if you need approval.',
          {
            label: { from: 'sessionhub', purpose: 'resume interrupted work' },
            expireOnRestart: true,
            ready,
            canSubmit: ready,
            ...(projectId && {
              inboxOnly,
              returnOnInboxRejection: inboxOnly || this.queueOpen(sessionId),
              beforeSubmit: () => {
                pending.initial = this.markPromptSubmitted(
                  sessionId,
                  projectId,
                  pending.conversation,
                  initial?.stepIds ?? [],
                );
                delete pending.retry;
              },
              onInboxRejected: () => {
                if (this.continuations.get(terminalId) === pending) {
                  if (initial)
                    pending.initial = inboxOnly ? { ...initial, refused: true } : initial;
                  else delete pending.initial;
                  this.store.setValue(
                    initialPromptKey(sessionId),
                    pending.initial ? JSON.stringify(pending.initial) : null,
                  );
                }
              },
            }),
            onSubmitted: submitted,
            onUnconfirmed: submitted,
          },
        );
      }
    } finally {
      if (this.continuations.get(terminalId) === pending && !pending.initial?.submitted) {
        const current = currentSession();
        if (!initial?.instructions || !current || pending.geminiReady?.() === false)
          this.clearContinuation(terminalId);
        else {
          if (inboxOnly && !pending.initial?.refused) {
            pending.initial = { ...initial, refused: true };
            this.store.setValue(initialPromptKey(sessionId), JSON.stringify(pending.initial));
          }
          pending.retry = retry ?? { delay: 0 };
          if (!retry) this.notifier.changed('sessions');
          if (!this.promptEnabled(current, initial)) pending.queued = false;
          else {
            pending.retry.delay = Math.min((pending.retry.delay || 500) * 2, 30_000);
            setTimeout(() => {
              if (this.stopping || this.continuations.get(terminalId) !== pending) return;
              pending.queued = false;
              this.notifier.changed('sessions');
            }, pending.retry.delay).unref();
          }
        }
      }
    }
  }

  private findTerminal(terminalId: string): TerminalRecord {
    const terminal = this.store.getTerminal(terminalId);
    if (!terminal) throw new RpcError(`no terminal ${terminalId}`, 'not_found');
    return terminal;
  }

  /**
   * Gives the real path of a folder. Only a session with a caller can use a relative
   * path, which starts at the caller's folder.
   */
  private absoluteFolder(path: string, callerId: string | null): string {
    let folder =
      process.platform !== 'win32' && path.startsWith('~/')
        ? homedir() + path.slice(1)
        : expandHome(path);
    if (!isAbsolute(folder)) {
      if (!callerId) throw new RpcError(`the folder ${path} is not an absolute path`, 'invalid');
      const base = this.get(callerId).cwd;
      folder = process.platform === 'win32' ? resolve(base, folder) : `${base}/${folder}`;
    }
    if (!existsSync(folder) || !statSync(folder).isDirectory())
      throw new RpcError(`${folder} is not a folder`, 'invalid');
    return realpathSync.native(folder);
  }

  /**
   * The folder that a new session starts in, for the real path `folder` that it was started
   * in, and the lines for its activity log. In a main checkout whose repository starts
   * sessions in a session worktree, it creates one, unless `params.inMainCheckout` is set.
   * Throws `worktree_failed` when creation fails.
   * Unless `params.inMainCheckout` is set, an unreadable repository causes `worktree_failed`
   * for sibling launches and for repositories that start sessions in a worktree.
   */
  private async placeSession(
    sessionId: string,
    folder: string,
    repo: { main: string; worktree: string | null } | null,
    agent: string,
    params: CreateSessionParams,
    internal: InternalCreateOptions = {},
  ): Promise<{
    cwd: string;
    createdWorktree: CreatedWorktree | null;
    notes: string[];
    checkout?: SessionWorktree['checkout'];
    checkDestination?: SessionWorktree['checkDestination'];
    trust?: SessionWorktree['trust'];
  }> {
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
      if (
        unread &&
        (internal.siblingOf ||
          resolveWorktreeSettings(this.config(), unread).startSessionsInWorktree)
      )
        throw new RpcError(
          `could not create a worktree for the session: git cannot read the repository at ${unread}`,
          'worktree_failed',
        );
      return inPlace;
    }
    if (repo.worktree) return inPlace;
    if (params.inMainCheckout === true && !internal.alwaysWorktree) return inPlace;
    const mainCheckout = realPath(repo.main);
    const settings = resolveWorktreeSettings(this.config(), mainCheckout);
    if (!settings.startSessionsInWorktree && !internal.alwaysWorktree) return inPlace;
    const configDir = this.codexHome(agent);
    const made = await createSessionWorktree({
      reservePath: async (path) => {
        for (;;) {
          const enclosing = [...this.cleaning].find(([folder]) => isWithin(folder, path));
          if (!enclosing) break;
          const [folder, done] = enclosing;
          const unchanged = captureFolder(folder);
          await done;
          if (!unchanged())
            throw new Error(`The enclosing worktree at ${folder} changed during cleanup`);
        }
        this.stopSignal.signal.throwIfAborted();
        this.rejectReservedWorktree(path);
        if (internal.untrustedCode) this.store.setValue(untrustedWorktreeKey(path), sessionId);
        this.creatingWorktrees.set(sessionId, path);
      },
      recordRegistration: (registration) => {
        this.stopSignal.signal.throwIfAborted();
        this.registrations.set(sessionId, registration);
        this.saveRegistrations();
      },
      deferCopy: !!internal.siblingOf,
      canRollBack: (path) => this.canRollBack(path, sessionId),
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
    noteCopies(notes, made.copied, made.notIgnored);
    if (made.cwd === path && folder !== mainCheckout)
      notes.push(
        `The folder ${relative(mainCheckout, folder)} does not exist on the base, so the session starts at the root of the worktree`,
      );
    return {
      cwd: made.cwd,
      createdWorktree: made.created,
      checkout: made.checkout,
      ...(made.checkDestination ? { checkDestination: made.checkDestination } : {}),
      notes,
      trust: made.trust,
    };
  }

  private rejectReservedWorktree(folder: string, sessionId?: string): void {
    for (const registration of this.registrations.values()) {
      if (
        registration.sessionId !== sessionId &&
        isWithin(realPathOrSame(registration.path), folder) &&
        registrationLockFolder(registration)
      )
        throw new RpcError(
          `Git still holds the registration lock at ${registration.path}`,
          'worktree_in_use',
        );
    }
    for (const [owner, path] of this.creatingWorktrees) {
      if (owner !== sessionId && isWithin(realPathOrSame(path), folder))
        throw new RpcError(`Another session is creating a worktree at ${path}`, 'worktree_in_use');
    }
    for (const { worktrees } of this.startingSiblings.values()) {
      const path = worktrees.find((root) => isWithin(root.path, folder))?.path;
      if (path) throw new RpcError(`Another session is starting in ${path}`, 'worktree_in_use');
    }
  }

  private async canRollBack(path: string, sessionId: string): Promise<boolean> {
    if (this.startsClosed) return false;
    if (!existsSync(path)) return true;
    const folder = realPathOrSame(path);
    const processes = await this.processFolders().catch(() => null);
    const marker = await sessionMarkerFile(folder);
    if (!marker) return false;
    const marked = marker.read();
    return (
      !this.startsClosed &&
      (marked === null || marked === sessionId) &&
      processes !== null &&
      !processes.some((cwd) => isWithin(folder, cwd)) &&
      ![...this.reserved.keys()].some((cwd) => isWithin(folder, cwd)) &&
      !this.store
        .listSessions()
        .some(
          (session) =>
            session.state !== 'archived' &&
            (session.id === marked || sessionUsesFolder(session, folder)),
        ) &&
      !isHeldOpen(folder)
    );
  }

  private async enclosingWorktrees(entries: { root: string }[]): Promise<string[]> {
    const worktrees: string[] = [];
    for (const { root: enclosing } of entries) {
      const repo = await this.repositoryOf(enclosing);
      if (!repo)
        throw new RpcError(
          `Git cannot read the enclosing repository at ${enclosing}`,
          'worktree_failed',
        );
      if (repo.worktree) worktrees.push(realPath(repo.worktree));
    }
    return worktrees;
  }

  private noOtherHolders(sibling: StartingSibling, sessionId: string): boolean {
    return sibling.worktrees.every(({ path, marked }) =>
      this.liveHolders(path, marked).every((holder) => holder.id === sessionId),
    );
  }

  private async noOtherProcesses(sibling: StartingSibling, shellPid?: number): Promise<boolean> {
    const folders = await this.processFolders(shellPid).catch(() => null);
    return (
      folders !== null &&
      sibling.unchanged() &&
      sibling.worktrees.every(
        ({ path }) => !folders.some((cwd) => isWithin(path, cwd)) && !isHeldOpen(path),
      )
    );
  }

  private checkSiblingWorktree(
    worktree: string,
    marked: string | null,
    processes: string[],
    independentCaller: string | null,
    held?: string,
  ): void {
    if (
      [...this.reserved].some(
        ([folder, count]) => isWithin(worktree, folder) && (folder !== held || count > 1),
      )
    )
      throw new RpcError(`Another session is opening ${worktree}`, 'worktree_in_use');
    if (processes.some((path) => isWithin(worktree, path)) || isHeldOpen(worktree))
      throw new RpcError(
        `A process works in ${worktree}. Use a fresh worktree.`,
        'worktree_in_use',
      );
    if (!independentCaller) return;
    const root = this.get(this.store.ancestorsOf(independentCaller).at(-1) ?? independentCaller);
    const tracked = [root, ...this.store.descendantsOf(root.id)];
    if (root.independentOrigin) {
      const original = this.store.getSession(root.independentOrigin);
      if (original) tracked.push(original);
      tracked.push(...this.store.descendantsOf(root.independentOrigin));
    }
    if (tracked.some((session) => session.id === marked || sessionUsesFolder(session, worktree)))
      throw new RpcError(
        `Your session tree still tracks ${worktree}. Use a fresh worktree.`,
        'worktree_in_use',
      );
  }

  /**
   * Sessions that hold the linked worktree, including ended sessions with a live terminal
   * there. `marked` is the session ID from the worktree marker, if any.
   */
  private liveHolders(worktree: string, marked: string | null): SessionRecord[] {
    return this.store.listSessions().filter((session) => {
      if (session.state === 'archived') return false;
      if (session.state === 'ended')
        return (
          isWithin(worktree, session.cwd) &&
          this.store.terminalsOf(session.id).some((terminal) => this.host.isAlive(terminal.id))
        );
      return session.id === marked || sessionUsesFolder(session, worktree);
    });
  }

  private requireUnarchivedParent(parentId: string): SessionRecord {
    const parent = this.get(parentId);
    if (parent.state === 'archived' || this.archiving.has(parentId))
      throw new RpcError('the parent session is archived', 'invalid');
    return parent;
  }

  /** Throws when a session cannot start a child session now. */
  private checkParent(parentId: string): void {
    const parent = this.requireUnarchivedParent(parentId);
    let depth = 0;
    for (let up = parent.parentId; up && depth < MAX_NESTING; depth++)
      up = this.store.getSession(up)?.parentId ?? null;
    if (depth >= MAX_NESTING)
      throw new RpcError(
        `sessions can nest at most ${MAX_NESTING} levels below a top-level session`,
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

  /**
   * The agent of a session that the agent of `caller` starts: `requested`, or else the agent of
   * the caller. The default agent when the configuration no longer has that of the caller.
   * Throws `invalid` when the configuration has no agent called `requested`.
   */
  agentForSpawn(caller: SessionRecord, requested?: string): string {
    if (requested === undefined)
      return this.agentConfig(caller.agent) ? caller.agent : this.config().defaultAgent;
    if (!this.agentConfig(requested))
      throw new RpcError(
        `No agent is named ${requested}. The configuration has: ${Object.keys(this.config().agents).join(', ')}.`,
        'invalid',
      );
    return requested;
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

  private launchPrompt(
    task: string | undefined,
    template: string | undefined,
    codex: boolean,
    inProject: boolean,
  ) {
    if (task === undefined) return;
    rejectUnsafePrompt(task, /(^|\s)--\s+(["']?)\{prompt\}\2/.test(template ?? ''));
    if (!task || !codex) return task;
    // Codex can leave installed hooks pending approval until after the first prompt.
    const context = this.launchInstructions(inProject, false);
    if (!context) return task;
    const prompt = codexLaunchPrompt(context, task);
    rejectUnsafePrompt(prompt, false);
    return prompt;
  }

  private launchCommand(
    sessionId: string,
    command: string,
    model: string,
    prompt = '',
  ): ShellLaunch {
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
    const gemini =
      session.agent === 'gemini' &&
      (command === 'agy --server' ||
        (session.agentSessionId &&
          command === 'agy --server --conversation ' + shellQuote(session.agentSessionId)));
    return {
      command: addAgentArguments(assembled, words(flags), shell),
      gemini: !!gemini,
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

  /** Includes retained review checkouts whose setup failed before a session was stored. */
  private inUntrustedCode(folder: string): boolean {
    const cwd = realPathOrSame(folder);
    for (let path = cwd; ; path = dirname(path)) {
      if (this.store.value(untrustedWorktreeKey(path))) return true;
      if (dirname(path) === path) break;
    }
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
  private shellCommand(
    terminalId: string,
    checkout?: string,
  ): Pick<SpawnOptions, 'shell' | 'args' | 'stateFile'> {
    if (process.platform !== 'win32') return { shell: this.ownShell(), args: ['-i'] };
    const shell = findGitBash(this.env);
    const { rcFile, stateFile } = shellStateFiles(this.shellStateDir, terminalId, checkout, true);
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
    return this.stopScan(sessionId) ?? this.archiving.get(sessionId)?.finished.promise;
  }

  private mayLaunch(sessionId: string, action: 'start' | 'reopen' = 'start'): boolean {
    if (this.stopping || this.closing.has(sessionId)) return false;
    if (action === 'start' && this.archiving.has(sessionId)) return false;
    const session = this.store.getSession(sessionId);
    return !!session && session.state !== 'archived' && session.state !== 'ended';
  }

  private async startAgentTerminal(
    session: SessionRecord,
    launch: ShellLaunch,
    extraEnv: Record<string, string> = {},
    mayStart = () => this.mayLaunch(session.id),
    trust?: SessionWorktree['trust'],
    onFailure?: (message: string) => void,
  ): Promise<boolean> {
    const record: TerminalRecord = {
      id: randomUUID(),
      sessionId: session.id,
      kind: 'agent',
      title: session.agent,
      cwd: session.cwd,
    };
    let launched: boolean;
    try {
      launched = await this.launchInShell(record, launch, extraEnv, mayStart, trust, onFailure);
      if (launched && !launch.gemini) {
        const agy = isAgyCommand(launch.command, this.shellName());
        const key = geminiKey(session.id);
        if (this.store.value(key) !== 'active') this.store.setValue(key, agy ? 'active' : 'custom');
        if (!agy) this.uncheckedLaunches.add(record.id);
      }
      this.startDeadline.signal.throwIfAborted();
      if (
        !launched &&
        !this.stopping &&
        this.store.value(pendingLaunchKey(session.id)) === 'cancelled'
      )
        throw new RpcError('Cannot confirm the worktree is free.', 'worktree_in_use');
    } catch (error) {
      if (this.host.isAlive(record.id)) {
        this.host.kill(record.id);
        await this.host.waitForExit(record.id, TERMINAL_EXIT_MS);
      }
      if (this.startsClosed) throw error;
      this.store.deleteTerminal(record.id);
      this.onTerminalExit(record.id, record);
      throw error;
    }
    terminalsChanged(this.notifier, this.store, session.id);
    // A running agent takes replies to review threads, which changes their firstReply.
    changesChanged(this.notifier, this.store, session.id);
    return launched;
  }

  private pendingTrust(id: string): SessionWorktree['trust'] | undefined {
    const identity = this.store.value(pendingTrustKey(id));
    if (!identity) return;
    const session = this.get(id);
    const created = session.createdWorktree;
    if (!created?.mainCheckout || this.inUntrustedCode(session.cwd)) return;
    const codex = this.isCodex(session.agent);
    if (codex && (!session.configDir || this.codexHome(session.agent) !== session.configDir))
      return;
    return worktreeTrust(
      preparerFor(codex ? 'codex' : session.agent),
      created.mainCheckout,
      created.path,
      session.configDir,
      () => trustIdentity(created, id) === identity,
    );
  }

  private async launchInShell(
    record: TerminalRecord,
    { command, hosted, gemini, beforeSubmit }: ShellLaunch,
    extraEnv: Record<string, string>,
    mayStart: () => boolean,
    trust?: SessionWorktree['trust'],
    onFailure?: (message: string) => void,
  ): Promise<boolean> {
    const sibling = this.startingSiblings.get(record.sessionId);
    if (sibling) rejectControlCharacters(record.cwd, 'folder');
    const cwd = process.platform === 'win32' ? record.cwd.replaceAll('\\', '/') : record.cwd;
    // The Windows launcher can keep its initial folder locked even after Bash leaves it.
    const enterAfterCheck = process.platform === 'win32' && !!sibling?.worktrees.length;
    if (enterAfterCheck && sibling.worktrees.some(({ path }) => isHeldOpen(path))) return false;
    const shell = this.shellCommand(record.id, enterAfterCheck ? record.cwd : undefined);
    const launchedCommand = command;
    const session = this.get(record.sessionId);
    const codex = this.isCodexSession(session);
    const initialPrompt = extraEnv.SESSIONHUB_PROMPT ?? agentPrompt(command, this.shellName());
    const initialPromptPending = initialPrompt !== undefined;
    if (gemini)
      command +=
        ' --settings ' + shellQuote(geminiSettings(this.geminiCallback, record.id, this.env));
    this.store.insertTerminal(record);
    this.launches.set(record.id, {
      command,
      initialPromptPending,
      stateFile: shell.stateFile,
      shell: this.shellName(),
      hasMessageRule: this.messageCodes.has(record.sessionId),
    });
    const history = terminalHistoryOf(command);
    if (history) this.histories.set(record.id, history);
    if (gemini)
      command = this.gemini.start(
        record.id,
        record.sessionId,
        command,
        this.shellStateDir,
        shell.stateFile,
        () => this.host.foregroundGroup(record.id),
        basename(shell.shell),
      );
    this.host.spawn({
      family: this.family(record.sessionId),
      id: record.id,
      ...shell,
      cwd: enterAfterCheck ? this.shellStateDir : record.cwd,
      env: {
        ...this.terminalEnv(record),
        ...extraEnv,
        ...(sibling && { SESSIONHUB_LAUNCH_CWD: cwd }),
      },
    });
    // Typing the command into the user's own shell applies the shell profile,
    // direnv and shell functions that choose the agent's configuration.
    await this.host.waitForOutput(record.id, enterAfterCheck ? 20_000 : 3000);
    if (!this.host.isAlive(record.id)) return false;
    if (enterAfterCheck && (!shell.stateFile || readShellState(shell.stateFile) !== 'idle'))
      return false;
    if (this.starts.has(record.sessionId)) {
      let pending;
      while ((pending = this.pendingStop(record.sessionId))) await pending;
    }
    // Keep exec in a foreground job so that the terminal can still tell it from an idle shell.
    const { foreground } = codexCommand(command, basename(shell.shell));
    if (foreground) {
      // Evaluate the quoted profile inside the existing shell, including its local variables.
      command = basename(shell.shell) === 'fish' ? foreground : `( eval ${shellQuote(command)} )`;
    }
    let available = true;
    const canLaunch = () =>
      !this.startsClosed && available && mayStart() && this.host.isAlive(record.id);
    const checkOccupancy = async () => {
      if (!canLaunch()) return false;
      if (!sibling?.worktrees.length) return true;
      const shellPid = this.host.pid(record.id);
      available = false;
      available = shellPid !== null && (await this.noOtherProcesses(sibling, shellPid));
      return canLaunch();
    };
    if (!canLaunch()) return false;
    if (sibling?.worktrees.length && process.platform !== 'win32') {
      if (!(await this.host.confirmShellReady(record.id, 20_000)) || !canLaunch()) return false;
    }
    const prepare = trust ?? this.pendingTrust(record.sessionId);
    if (prepare) {
      if (!(await checkOccupancy())) return false;
      const trustError = await prepare(canLaunch, checkOccupancy);
      if (this.startsClosed) return false;
      if (trustError)
        this.store.addActivity(
          record.sessionId,
          `Could not mark the worktree as trusted for ${record.title}: ${trustError}`,
        );
    } else if (sibling && !(await checkOccupancy())) return false;
    // The normal stop or archive closes the shell.
    if (canLaunch()) {
      const launch =
        hosted && prepareMcpLaunch(hosted, command, this.shellStateDir, record.id, shell.stateFile);
      const undoClaim = sibling?.claim?.();
      if (undoClaim === false) {
        launch?.remove();
        return false;
      }
      if (launch) this.mcpCallers.set(launch.token, { record, launch });
      let input = launch?.command ?? command;
      if (shell.stateFile && !gemini) input = `printf agent >| "$__sessionhub_state"; ${input}`;
      const name = this.shellName();
      const csh = ['csh', 'tcsh', 'bsd-csh'].includes(name);
      if (gemini && csh) input = input.replaceAll('!', '\\!');
      if (sibling) {
        if (csh) {
          const folder = shellQuote(cwd).replaceAll('!', '\\!');
          input = `unalias cd\rcd ${folder} && ( ${input} )`;
        } else {
          const cd = ['bash', 'zsh', 'fish'].includes(name) ? 'builtin cd' : 'command cd';
          const folder = shellQuote(name === 'fish' ? cwd.replaceAll('\\', '\\\\') : cwd);
          input = `${cd} ${folder} || exit 1; ${input}`;
        }
      }
      const claude = claudeCommand(launchedCommand, this.shellName());
      const restoredPrompt =
        (codex || claude.matches) && session.needsReopen && !initialPromptPending
          ? this.projectSubmission(this.store.getSession(record.sessionId))
          : undefined;
      try {
        if (gemini) {
          rejectControlCharacters(resolve(this.shellStateDir), 'runtime folder');
          const exit = watchGeminiExit(this.shellStateDir, record.id, () => {
            this.gemini.detach(record.id);
            if (this.stopping) return;
            if (
              this.agentTerminal(record.sessionId)?.id === record.id &&
              !this.isStopping(record.sessionId)
            ) {
              const failed = exit.failed && this.get(record.sessionId).state === 'starting';
              this.detachGemini(record.sessionId);
              if (failed && onFailure)
                void this.trackStop(() => this.releaseFailedGeminiStart(record, onFailure)).catch(
                  (error: Error) =>
                    process.stderr.write(`could not check Gemini startup: ${error.message}\n`),
                );
            }
            this.notifier.changed('terminals', record.sessionId);
          });
          this.geminiExits.set(record.id, exit);
          input += csh ? exit.suffix.replaceAll('!', '\\!') : exit.suffix;
        }
        beforeSubmit?.();
        this.host.write(record.id, input + '\r');
        if (gemini) this.store.setValue(geminiKey(record.sessionId), 'active');
      } catch (error) {
        undoClaim?.();
        throw error;
      }
      if (
        this.startingSiblings.delete(record.sessionId) ||
        this.store.value(pendingLaunchKey(record.sessionId)) === 'cancelled'
      ) {
        this.store.setValue(pendingLaunchKey(record.sessionId), null);
        this.store.setValue(siblingCheckoutKey(record.sessionId), null);
      } else if (trust || this.store.value(pendingTrustKey(record.sessionId)))
        this.store.setValue(pendingTrustKey(record.sessionId), null);
      // Codex runs its first hook with the first prompt, so without one it has nothing to report.
      const reports = codex
        ? initialPromptPending
        : instructionsFor(launchedCommand, this.shellName())?.tracksTurns;
      if (reports || onFailure || restoredPrompt)
        this.unreported.set(record.sessionId, {
          terminalId: record.id,
          restoredPrompt,
          uncertainPrompt: !!session.projectId && initialPrompt === null,
          onFailure,
          at: Date.now(),
          overdue: false,
          execs: claude.exec,
          ran: false,
          group: null,
        });
      return true;
    }
    return false;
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

  private onTerminalExit(terminalId: string, failedStart?: TerminalRecord): void {
    for (const [token, { record, launch }] of this.mcpCallers)
      if (record.id === terminalId) {
        launch.remove();
        this.mcpCallers.delete(token);
      }
    this.geminiExits.get(terminalId)?.close();
    this.geminiExits.delete(terminalId);
    this.histories.delete(terminalId);
    this.launches.delete(terminalId);
    this.uncheckedLaunches.delete(terminalId);
    this.gemini.forget(terminalId);
    let unreported: UnreportedStart | undefined;
    for (const [sessionId, start] of this.unreported)
      if (start.terminalId === terminalId) {
        unreported = start;
        this.unreported.delete(sessionId);
      }
    this.continuations.delete(terminalId);
    this.inboxes.delete(terminalId);
    this.drafts.forget(terminalId);
    this.heldKeys.delete(terminalId);
    this.waitsForDraft.delete(terminalId);
    let terminal: TerminalRecord;
    try {
      terminal = failedStart ?? this.findTerminal(terminalId);
    } catch {
      return;
    }
    if (terminal.kind === 'agent') {
      const session = this.store.getSession(terminal.sessionId);
      const scan = this.closing.get(terminal.sessionId);
      if (failedStart && session) {
        if (this.geminiConversation(session)) this.detachGemini(session.id);
        else this.markStopped(session.id, 'Ended', session.needsReopen);
      } else if (
        !this.stopping &&
        session &&
        typeof scan !== 'string' &&
        session.state !== 'archived'
      ) {
        const archive = unreported && this.archiveFailedAutomaticStart(session, unreported);
        void (
          archive ??
          this.queueStop(session.id, async () => {
            if (scan && (await scan) === 'closing') return;
            // A reopen can replace the agent while its old terminal closes.
            if (this.agentTerminal(session.id)?.id !== terminalId) return;
            await this.stopNow(session.id, 'Ended');
          })
        ).catch((error: Error) => {
          process.stderr.write(`could not end session ${session.id}: ${error.message}\n`);
        });
      }
      this.notifier.changed('sessions');
      changesChanged(this.notifier, this.store, terminal.sessionId);
    }
    terminalsChanged(this.notifier, this.store, terminal.sessionId);
  }
}
