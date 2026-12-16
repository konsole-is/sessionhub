import type { Config } from './config.ts';
import type {
  ChangesView,
  InstallStatus,
  LauncherEntry,
  Overview,
  RepositoryRow,
  RestartStatus,
  Session,
  Terminal,
  Thread,
  Worktree,
  WorktreeRemoval,
} from './model.ts';

/** What a hook process sends for each agent hook event. */
export interface HookEventParams {
  /** A random id. The daemon handles an event with an id that it saw once only. */
  id?: string;
  agent: string;
  event: string;
  payload: Record<string, unknown>;
  sessionEnv: string | null;
  configDir: string | null;
  /** Process ids from the hook's parent up to init. */
  ancestors: number[];
  /** The process name of each of `ancestors`, empty when it could not be read. */
  ancestorNames?: string[];
  at: number;
}

/** What the daemon answers to a hook event. The hook prints `stdout` for the agent to read. */
export interface HookAnswer {
  stdout: string;
}

/** What the MCP process sends to identify its session. */
export interface McpCaller {
  sessionEnv: string | null;
  parentPid: number;
}

export interface McpCallParams {
  caller: McpCaller;
  tool: string;
  args: unknown;
}

export interface CreateSessionParams {
  cwd: string;
  agent?: string;
  title?: string;
  prompt?: string;
  parentId?: string;
  /**
   * Starts the session in `cwd` also when `cwd` is in a main checkout whose repository
   * starts new sessions in a session worktree. An agent's spawn_session never sets it.
   */
  inMainCheckout?: boolean;
  /**
   * Refuses the start with the error code `worktree_in_use` when `cwd` is in a linked
   * worktree that a live session works in, so that the caller can ask the owner first.
   */
  warnIfWorktreeInUse?: boolean;
}

export interface CreateThreadParams {
  sessionId: string;
  root: string;
  path: string;
  fromLine: number | null;
  toLine: number | null;
  body: string;
}

export interface ReadFileParams {
  sessionId: string;
  root: string;
  path: string;
}

/**
 * Every request a client can send to the daemon, with its parameters and its result.
 * The daemon and the clients share this map, so both sides type-check each call.
 */
export interface Methods {
  hello: { params: { client: string }; result: { version: string; pid: number } };
  'sessions.list': { params: Record<string, never>; result: Session[] };
  'sessions.create': { params: CreateSessionParams; result: Session };
  'sessions.rename': { params: { sessionId: string; title: string }; result: null };
  'sessions.archive': { params: { sessionId: string }; result: null };
  'sessions.stop': { params: { sessionId: string }; result: null };
  'sessions.reopen': { params: { sessionId: string }; result: Session };
  'sessions.reopenAll': { params: Record<string, never>; result: number };
  'sessions.takeOver': { params: { sessionId: string }; result: Session };
  'sessions.answer': { params: { sessionId: string; allow: boolean }; result: boolean };
  'terminals.list': { params: { sessionId: string }; result: Terminal[] };
  'terminals.openShell': { params: { sessionId: string }; result: Terminal };
  'terminals.close': { params: { terminalId: string }; result: null };
  /**
   * `end` is the position of the end of `buffer` in all the output of the terminal, counted in
   * UTF-16 code units. An older daemon leaves it out.
   */
  /** `cols` and `rows` give the size of the pseudo-terminal that the agent draws for. */
  'terminals.attach': {
    params: { terminalId: string };
    result: { buffer: string; end?: number; cols?: number; rows?: number };
  };
  'terminals.detach': { params: { terminalId: string }; result: null };
  'terminals.write': { params: { terminalId: string; data: string }; result: null };
  'terminals.resize': { params: { terminalId: string; cols: number; rows: number }; result: null };
  'terminals.openExternal': { params: { sessionId: string }; result: null };
  /** Runs the editor command with the session folder as `{file}` and `{dir}`, and 1 as `{line}`. */
  'sessions.openInEditor': { params: { sessionId: string }; result: null };
  'worktrees.list': { params: { sessionId: string }; result: Worktree[] };
  /** Runs the editor command with the worktree's folder as `{file}` and `{dir}`. */
  'worktrees.openInEditor': { params: { sessionId: string; path: string }; result: null };
  /**
   * Removes a worktree that is safe to remove, and its local branch, and its remote branch
   * when its pull request merged. Refuses any other worktree.
   */
  'worktrees.remove': { params: { sessionId: string; path: string }; result: WorktreeRemoval };
  'overview.get': { params: { sessionId: string }; result: Overview };
  'changes.get': { params: { sessionId: string }; result: ChangesView };
  'files.read': { params: ReadFileParams; result: { content: string } };
  'files.openInEditor': { params: ReadFileParams & { line: number }; result: null };
  'files.setReviewed': {
    params: { sessionId: string; root: string; path: string; reviewed: boolean };
    result: null;
  };
  'threads.create': { params: CreateThreadParams; result: Thread };
  /**
   * `sessionId` is the session whose Changes view the reply comes from. On a GitHub review
   * thread it picks which session's copy gets the reply. Without it, the session of the
   * thread is the viewer.
   */
  'threads.reply': {
    params: { threadId: number; body: string; sessionId?: string };
    result: Thread;
  };
  'threads.resolve': { params: { threadId: number; resolved: boolean }; result: Thread };
  'threads.postToGithub': { params: { messageId: number }; result: Thread };
  'restart.status': { params: Record<string, never>; result: RestartStatus };
  'launcher.search': { params: { query: string }; result: LauncherEntry[] };
  /**
   * The main checkouts that the launcher's scan finds, without linked worktrees, and each
   * repository with an entry in `worktrees.repositories`, sorted by path.
   */
  'repositories.list': { params: Record<string, never>; result: RepositoryRow[] };
  'config.get': { params: Record<string, never>; result: Config };
  'config.set': { params: { config: Config }; result: Config };
  'install.status': { params: { configDir?: string }; result: InstallStatus[] };
  'install.run': { params: { configDir: string }; result: InstallStatus };
  'hooks.event': { params: HookEventParams; result: HookAnswer | null };
  'mcp.call': { params: McpCallParams; result: { text: string } };
  'daemon.stop': { params: Record<string, never>; result: null };
}

export type MethodName = keyof Methods;
export type ParamsOf<M extends MethodName> = Methods[M]['params'];
export type ResultOf<M extends MethodName> = Methods[M]['result'];

/** Topics of change events. A client refetches the data of a topic when it hears it. */
export type Topic = 'sessions' | 'overview' | 'changes' | 'terminals' | 'worktrees';

export interface Notifications {
  changed: { topic: Topic; sessionId: string | null };
  /** `start` is the position of `data` in all the output of the terminal, in UTF-16 code units. */
  'terminal.data': { terminalId: string; data: string; start?: number };
  'terminal.exit': { terminalId: string; code: number | null };
}

export type NotificationName = keyof Notifications;
