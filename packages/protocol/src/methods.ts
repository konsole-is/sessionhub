import type { DesignCommand, ProjectFile } from './project-design.ts';
import type { Config } from './config.ts';
import type { Theme } from './themes/theme.ts';
import type {
  Activity,
  ActivityFilter,
  ActivityPage,
  ArchivedWorktree,
  ChangesView,
  DiffFile,
  FileLocation,
  GitAlert,
  GitView,
  GithubReady,
  InstallStatus,
  LauncherEntry,
  Overview,
  PlanChange,
  PlanChangeResult,
  Project,
  ProjectAlert,
  ProjectAlertItem,
  ProjectAutopilot,
  ProjectView,
  RepositoryRow,
  RequestedReviews,
  ReviewAdvice,
  RestartStatus,
  ReviewCandidate,
  ReviewComment,
  ReviewEvent,
  ReviewPermission,
  ReviewRepository,
  ReviewView,
  Session,
  SessionAlert,
  SetupFolder,
  Terminal,
  Thread,
  ReviewReplyTarget,
  ThreadAbout,
  Worktree,
  WorktreeRemoval,
} from './model.ts';

/** Use this size from the given UTF-16 offset in the returned terminal buffer. */
export interface ReplaySize {
  offset: number;
  cols: number;
  rows: number;
}

/** Output already parsed by xterm, in the same units as the end of a terminal snapshot. */
export interface TerminalProgress {
  generation: number;
  end: number;
}

/** Where an agent takes messages without typed input, as its own environment names it. */
export interface AgentInboxAddress {
  /** The path of a Unix socket or of a named pipe. */
  address: string;
  /** Proves to the agent that the sender belongs to its session. */
  token: string | null;
}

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
  inbox?: AgentInboxAddress;
  /** The `PATH` of the agent, which can differ from the one of the daemon. */
  searchPath?: string;
  at: number;
}

/** What the daemon answers to a hook event. The hook prints `stdout` for the agent to read. */
export interface HookAnswer {
  stdout: string;
}

/** Only the visible client reports a launch and its current conversation. */
export interface GeminiStatus {
  conversationId: string;
  transcriptPath: string | null;
  agentState: string;
  toolConfirmationPending: boolean;
  taskCount: number;
  subagents?: { status: string }[];
  searchPath: string;
}

export interface GeminiStatusParams extends GeminiStatus {
  sessionId: string;
  launchId: string;
}

/** What the MCP process sends to identify its session. */
export interface McpCaller {
  /** Antigravity shares one process. Only these per-request IDs identify the caller. */
  gemini?: { rootConversationId: string; conversationId: string };
  sessionEnv: string | null;
  parentPid: number;
}

export interface McpCallParams {
  caller: McpCaller;
  tool: string;
  args: unknown;
}

/**
 * Whether to restart an Antigravity server whose version differs from the installed `agy`.
 * With `idle`, the request fails with the error code `gemini_server_busy` unless Antigravity
 * reports that no conversation is working. `force` interrupts the conversations.
 */
export type ServerRestart = 'idle' | 'force';

export interface CreateSessionParams {
  cwd: string;
  agent?: string;
  title?: string;
  prompt?: string;
  parentId?: string;
  /**
   * The model for this session. Without it, Sessionhub uses the saved default for this agent
   * or lets the agent choose if none is set. Refused for an agent whose configuration has no
   * `model` arguments.
   */
  model?: string;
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
  /** The project that the new session joins. */
  projectId?: string;
  /**
   * The steps of `projectId` that the new session takes. They belong to this start from the
   * request on. The daemon writes the first prompt, so `prompt` is refused with it. Fails with
   * `step_taken` for a step that is not free, and with `step_waits` for a step that waits for
   * a step outside the list.
   */
  stepIds?: string[];
  /** Starts on `stepIds` also when one of them waits. The first prompt tells the agent. */
  ignoreWaits?: boolean;
  /** An id that the caller chooses for this request, which `Session.startId` gives back. */
  startId?: string;
  /**
   * The owner's answer to the error code `gemini_server_version`. An agent's spawn_session
   * never sets it.
   */
  restartServer?: ServerRestart;
}

export interface CreateThreadParams {
  sessionId: string;
  root: string;
  path: string;
  fromLine: number | null;
  toLine: number | null;
  body: string;
  /**
   * In a review session, the pinned head that the lines were picked at. The daemon refuses a
   * head that is not the pinned head with the code `outdated`. Outside review sessions it is
   * ignored.
   */
  head?: string;
  /**
   * Only in a review session: makes the message part of the private discussion about this
   * comment. The daemon then takes the path and the lines of the comment. It refuses a comment
   * that is no longer in the review with the code `invalid`.
   */
  about?: ThreadAbout;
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
  /** A daemon from before the features sends no `features`. */
  hello: {
    params: { client: string };
    result: { version: string; pid: number; features?: string[] };
  };
  'sessions.list': { params: Record<string, never>; result: Session[] };
  'sessions.create': { params: CreateSessionParams; result: Session };
  'sessions.rename': { params: { sessionId: string; title: string }; result: null };
  /**
   * Archives the session and the ended sessions below it. With 'archive' for running, it also
   * stops and archives the sessions below that still run. With 'keep', it leaves them. A daemon
   * that does not name the feature 'archive-keeps-running' in its hello ignores `running` and
   * stops and archives them.
   */
  'sessions.archive': {
    params: { sessionId: string; running: 'keep' | 'archive' };
    result: null;
  };
  /** Archives each of the sessions that still ended, and returns how many it archived. */
  'sessions.archiveEnded': { params: { sessionIds: string[] }; result: number };
  /**
   * Moves each done session from the Done group of the sidebar to the Ended group, and
   * returns how many it moved. It stops a done session that is still open. An open review whose
   * pull request merged or closed is done too, and moves to the Stopped group of the reviews.
   */
  'sessions.clearDone': { params: { sessionIds: string[] }; result: number };
  'sessions.retryDelivery': { params: { sessionId: string; id: string }; result: null };
  /** Ends the session. A done session moves from the Done group to the Ended group. */
  'sessions.stop': { params: { sessionId: string }; result: null };
  /** `restartServer` answers the error code `gemini_server_version`, as in `sessions.create`. */
  'sessions.reopen': {
    params: { sessionId: string; restartServer?: ServerRestart };
    result: Session;
  };
  'sessions.reopenAll': { params: Record<string, never>; result: number };
  'sessions.takeOver': { params: { sessionId: string }; result: Session };
  'sessions.answer': { params: { sessionId: string; allow: boolean }; result: boolean };
  /** Send the displayed question ID when present. A stale choice returns false. */
  'sessions.choose': {
    params: { sessionId: string; option: number; questionId?: string };
    result: boolean;
  };
  'sessions.sendPrompt': {
    params: { sessionId: string; text: string; submit: boolean };
    result: boolean;
  };
  'artifacts.readCopy': { params: { sessionId: string; id: number }; result: { content: string } };
  /** Ends a request to look at artifacts. False when it already ended or a new one replaced it. */
  'artifacts.dismissRequest': {
    params: { sessionId: string; requestId: number };
    result: boolean;
  };
  'terminals.list': { params: { sessionId: string }; result: Terminal[] };
  'terminals.openShell': { params: { sessionId: string }; result: Terminal };
  'terminals.close': { params: { terminalId: string }; result: null };
  /**
   * `end` counts UTF-16 code units from terminal startup through the entire snapshot,
   * even when `buffer` holds only the first page. Older daemons can omit it.
   */
  /** `cols` and `rows` give the size of the pseudo-terminal that the agent draws for. */
  'terminals.attach': {
    /** Older daemons ignore paged and send the full snapshot without a replayId. */
    params: { terminalId: string; paged?: boolean; latest?: boolean };
    result: {
      buffer: string;
      end?: number;
      /** Answer queries after this many UTF-16 code units across all pages of the snapshot. */
      replyFrom?: number;
      /** Add this to a replay offset to get its position in the original PTY output. */
      replayStart?: number;
      /** Increases when a new process takes over the same terminal id. */
      generation?: number;
      cols?: number;
      rows?: number;
      sizes?: ReplaySize[];
      replayId?: string;
      /** The preceding page of normal scrollback when the client asked for the latest screen. */
      older?: string;
      /** xterm 6 uses this to join a combining mark or repeat the character before attach. */
      precedingJoinState?: number;
      /** Character set to select on the next shift back to the current slot, if different. */
      shiftCharset?: string;
      /** Replies to unanswered queries in order. Each null takes the next desktop color reply. */
      pendingReplies?: (string | null)[];
    };
  };
  'terminals.older': {
    params: { terminalId: string; before: string };
    result: {
      buffer: string;
      cols: number;
      rows: number;
      /** The first row already on screen wraps from the final row of this page. */
      continues?: boolean;
      older?: string;
      expired?: boolean;
    };
  };
  /** Read the next page after draining the previous one, or release an unfinished replay. */
  'terminals.replay': {
    params: { terminalId: string; replayId: string; cancel?: boolean };
    result: { buffer: string; replayId?: string };
  };
  'terminals.detach': { params: { terminalId: string }; result: null };
  'terminals.write': {
    params: { terminalId: string; data: string; parsed?: TerminalProgress };
    result: null;
  };
  'terminals.resize': { params: { terminalId: string; cols: number; rows: number }; result: null };
  'terminals.openExternal': { params: { sessionId: string }; result: null };
  /** Runs the editor command with the session folder as `{file}` and `{dir}`, and 1 as `{line}`. */
  'sessions.openInEditor': { params: { sessionId: string }; result: null };
  'worktrees.list': { params: { sessionId: string }; result: Worktree[] };
  /** Folder records to inspect on demand. A scan can take minutes on large repositories. */
  'worktrees.archived': {
    params: Record<string, never>;
    result: Pick<ArchivedWorktree, 'sessionId' | 'path'>[];
  };
  'worktrees.checkArchived': { params: { sessionId: string }; result: ArchivedWorktree };
  /** Rechecks one selection and removes only the folder. Both branches stay. */
  'worktrees.removeArchived': { params: { selection: ArchivedWorktree }; result: ArchivedWorktree };
  /** Runs the editor command with the worktree's folder as `{file}` and `{dir}`. */
  'worktrees.openInEditor': { params: { sessionId: string; path: string }; result: null };
  /**
   * Removes only a safe worktree. Tries to delete its local branch and, for a merged
   * pull request, the remote branch. A branch that moved stays.
   */
  'worktrees.remove': { params: { sessionId: string; path: string }; result: WorktreeRemoval };
  /** Older daemons ignore pagedActivity and return entries without an activitySummary. */
  'overview.get': { params: { sessionId: string; pagedActivity?: boolean }; result: Overview };
  /**
   * Read up to 50 entries, newest first. For the next page, pass the time and id
   * of the last entry as `before`. Only call this after receiving an activitySummary.
   */
  'activity.list': {
    params: { sessionId: string; filter: ActivityFilter; before?: Pick<Activity, 'at' | 'id'> };
    result: ActivityPage;
  };
  /**
   * Omit mode for all patches. Request details if any summary has detailsPending. The mode
   * folders lists the folders without a look at their files: each one with filesPending needs a
   * summary. `roots` limits a summary or the details to those folders, without the threads. A
   * root that is not a folder of the session rejects with invalid.
   */
  'changes.get': {
    params: {
      sessionId: string;
      mode?: 'folders' | 'summary' | 'details';
      roots?: string[];
    };
    result: ChangesView;
  };
  /** Rejects with outdated if the file no longer matches the summary. */
  'changes.patch': {
    params: FileLocation & { sessionId: string; version: string };
    result: DiffFile;
  };
  'git.waiting': {
    params: { keys: string[] };
    result: Array<{ key: string; waiting: GitAlert['entry'][]; offline: boolean }>;
  };
  'git.get': { params: { sessionId: string }; result: GitView };
  /** Closes the local discussion by review thread, comment or review id, or "conflict". */
  'git.resolveDiscussion': {
    params: { key: string; ref: string; askedAt?: number | null };
    result: null;
  };
  /** Marks comments and reviews of the item `key` as read by the owner, by the ids of `WaitingEntry`. */
  'git.markRead': { params: { key: string; ids: string[] }; result: null };
  /**
   * Replaces the description of the item `key` with `body`, only when it is still
   * `expectedBody` on the code host. Fails with a message when it changed there.
   */
  /**
   * Posts `body` on the code host: as a reply in a review thread, as a new comment that
   * quotes the start of the comment it answers, or as a new comment on the item.
   */
  'git.reply': {
    params: {
      key: string;
      target:
        | { kind: 'thread'; threadId: string }
        | { kind: 'comment'; commentId: string }
        | { kind: 'item' };
      body: string;
    };
    result: null;
  };
  /** Resolves or unresolves a review thread of the item `key` on its code host. */
  'git.resolve': {
    params: { key: string; threadId: string; resolved: boolean; askedAt?: number };
    result: null;
  };
  /**
   * Ends the owner's review of an Auto-fixed entry: "Looks right" with `reopen` false, or
   * Reopen, which unresolves its thread on the code host so that it waits for the owner again.
   */
  'git.reviewFix': { params: { key: string; id: string; reopen: boolean }; result: null };
  /**
   * Sends an entry of the item `key` to a session of the view of `sessionId`: a question
   * that the session answers in private, or, with `fix`, a request to make the change, whose
   * answer the daemon posts on the code host.
   */
  'git.ask': {
    params: {
      key: string;
      sessionId: string;
      entry: { kind: 'thread' | 'comment' | 'review' | 'conflict'; id: string };
      body: string;
      fix: boolean;
      askedAt?: number | null;
    };
    result: Thread;
  };
  'git.updateDescription': {
    params: { key: string; body: string; expectedBody: string };
    result: null;
  };
  'files.read': {
    params: ReadFileParams & {
      requireUtf8?: boolean;
      /** Pass a regular file's patchVersion to reject a changed source with `outdated`. */
      version?: string;
    };
    result: { content: string };
  };
  /**
   * Resolves up to 64 paths, from the folder of a terminal or from the repository root of a
   * session. Each result names a regular file inside the session's folders, or is null. With
   * `outside`, a result can also name a regular file elsewhere on the computer, and a path can
   * start with `~/`. An older daemon ignores `outside`. Results follow the input order.
   */
  'files.locate': {
    params: ({ terminalId: string } | { sessionId: string }) & {
      paths: string[];
      outside?: boolean;
    };
    result: Array<FileLocation | null>;
  };
  /**
   * Reads a UTF-8 text file by its absolute path, for a location that `files.locate` gave with
   * `outside`. Fails with `not_found`, `too_large`, or `invalid` for a file that is not text.
   */
  'files.readOutside': { params: { sessionId: string; path: string }; result: { content: string } };
  /**
   * The folders whose network shares a click on the absolute path `path` in a session can reach:
   * those of the session, and the folder of the saved copies for a path in it. The app itself
   * compares the path with them, so that nothing can change between the check and the use.
   */
  'files.trustedFolders': { params: { sessionId: string; path: string }; result: string[] };
  'files.openInEditor': { params: ReadFileParams & { line: number }; result: null };
  'files.setReviewed': {
    params: {
      sessionId: string;
      root: string;
      path: string;
      reviewed: boolean;
      /**
       * In a review session, the pinned head of the diff that the owner read. The daemon
       * refuses a head that is not the pinned head with the code `outdated`. Outside review
       * sessions it is ignored.
       */
      head?: string;
      /** The pinned base of that diff, refused and ignored as `head` is. */
      base?: string;
    };
    result: null;
  };
  'threads.create': { params: CreateThreadParams; result: Thread };
  /**
   * `sessionId` is the session whose Changes view the reply comes from. On a review thread of a
   * code host it picks which session's copy gets the reply. Without it, the session of the
   * thread is the viewer.
   */
  'threads.reply': {
    params: { threadId: number; body: string; sessionId?: string };
    result: Thread;
  };
  'threads.resolve': {
    params: { threadId: number; resolved: boolean; askedAt?: number };
    result: Thread;
  };
  /** Posts the owner's message as a reply on the code host. */
  'threads.postToHost': { params: { messageId: number }; result: Thread };
  /** The name of `threads.postToHost` before the rename, for an app of the older release. */
  'threads.postToGithub': { params: { messageId: number }; result: Thread };
  /**
   * The repositories on this machine that are on a code host, each once, at its first path. It
   * does not read the code host.
   */
  'reviews.repositories': { params: Record<string, never>; result: ReviewRepository[] };
  /**
   * The open pull requests of the main checkout `repo`, newest change first. Fails with the code
   * `not_cloned` when `repo` is not a main checkout, and `unavailable` when the read fails.
   */
  'reviews.openPullRequests': { params: { repo: string }; result: ReviewCandidate[] };
  /**
   * The open pull requests, in any repository, that ask the owner for a review. Fails with the
   * code `unavailable` when the read fails.
   */
  'reviews.requested': { params: Record<string, never>; result: RequestedReviews };
  /**
   * The pull request that the link `url` names, or null when the code host does not have it or
   * does not show it to the owner. Fails with the code `invalid` when `url` is not a link to a
   * pull request, and `unavailable` when the read fails.
   */
  'reviews.resolveLink': { params: { url: string }; result: ReviewCandidate | null };
  /**
   * Starts a review session for the pull request `number` of the main checkout `repo`, or
   * returns the live one. Fails with the code `not_cloned` when `repo` is not a main checkout.
   * With `approveWithoutReview`, sessionhub can approve a new review when the agent finds nothing.
   * With `autoreview`, the agent runs a new review, also on the owner's own pull request.
   */
  'reviews.start': {
    params: {
      repo: string;
      number: number;
      approveWithoutReview?: boolean;
      autoreview?: boolean;
    };
    result: Session;
  };
  /** Fails with the code `invalid` for a session that is not a review session. */
  'reviews.get': { params: { sessionId: string }; result: ReviewView };
  /**
   * The file at `path` at the pinned head, or with `side: 'base'` at the pinned merge base, such
   * as the old content of a deleted file. Null when that commit has no such file. `at` is the
   * pinned commit of that side that the view expects. The daemon refuses the read with the code
   * `outdated` when `at` is not the current pin of that side.
   */
  'reviews.readFile': {
    params: { sessionId: string; path: string; side?: 'head' | 'base'; at?: string };
    result: { content: string | null };
  };
  /**
   * The file at `path` in the commit `commit` of a review that the owner sent. `content` is null when
   * that commit has no such file, and `gone` is true when the commit is not on the host any more.
   * Fails with `invalid` for another commit, and with `unavailable` when no fetch of it works now.
   */
  'reviews.readCommitFile': {
    params: { sessionId: string; path: string; commit: string };
    result: { content: string | null; gone: boolean };
  };
  /**
   * Posts `body` on the code host at once, outside the review in progress: in the host thread
   * `threadId`, as an answer that quotes the comment or the review `commentId`, or as a new
   * comment on the pull request. With `settle`, the concern that the reply is about is settled in
   * sessionhub when the reply is out, and otherwise it waits for the author. Fails with the code
   * `invalid` for a target that the review does not have, and in a thread with `pending_review`
   * while the owner has a review on GitHub that is not submitted.
   */
  'reviews.reply': {
    params: { sessionId: string; target: ReviewReplyTarget; body: string; settle?: boolean };
    result: null;
  };
  /**
   * Resolves the host thread `threadId` on the code host, or reopens it there. A concern in it is
   * then settled, or waits for the author. Fails with the code `invalid` for a thread that the
   * review does not have.
   */
  'reviews.resolveThread': {
    params: { sessionId: string; threadId: string; resolved: boolean };
    result: null;
  };
  /**
   * Settles the concern `id`, or opens it again so that it waits for the author. It changes
   * nothing on the code host. Fails with the code `invalid` for a concern that the review does not
   * have.
   */
  'reviews.settle': {
    params: { sessionId: string; id: string; settled: boolean };
    result: null;
  };
  /**
   * Changes the point `id` of a comment of the owner. `remove` says that it is no concern, and
   * `restore` takes that back. `unmatch` says that the comment `commentId` does not belong to it:
   * the agent then looks at the point again, also at a settled one. Fails with the code `invalid`
   * for a point that the review does not have, and for a comment that is not matched to it.
   */
  'reviews.editPoint': {
    params: {
      sessionId: string;
      id: string;
      action: 'remove' | 'restore' | 'unmatch';
      commentId?: string;
    };
    result: null;
  };
  /**
   * Makes a concern of a whole comment of the owner on the pull request, or of the overall comment
   * of a sent review. It changes nothing when that is one already. Fails with the code `invalid`
   * for another comment.
   */
  'reviews.markConcern': {
    params: { sessionId: string; commentId: string };
    result: null;
  };
  /**
   * What waits for the owner in each review session of `sessionIds`, such as the ids of the new
   * comments: nothing for a session that is gone.
   */
  'reviews.newComments': {
    params: { sessionIds: string[] };
    /**
     * `concerns` holds the ids of the concerns that need the owner, and `advice` the outcome of
     * `ReviewView.advice`. An older daemon leaves them out.
     */
    result: Array<{
      sessionId: string;
      ids: string[];
      concerns?: string[];
      advice?: ReviewAdvice['outcome'] | null;
    }>;
  };
  /** Records that the owner saw the new comments `ids`, which `ReviewView.newComments` names. */
  'reviews.markSeen': { params: { sessionId: string; ids: string[] }; result: null };
  /**
   * Adds a draft: a line comment, or with `replyTo` a reply to that host thread, whose path and
   * lines the daemon copies. `head` is the `ReviewView.head` that the lines were picked at. The
   * daemon refuses a line comment with the code `outdated` when `head` is not the pinned head.
   * It refuses with the code `invalid` lines that are not all on the new side of one hunk of
   * the diff, a `replyTo` that is no host thread of the review, and an empty body.
   */
  'reviews.addDraft': {
    params:
      | {
          sessionId: string;
          path: string;
          fromLine: number | null;
          toLine: number;
          head: string;
          body: string;
          origin: 'you' | 'answer';
        }
      | { sessionId: string; replyTo: string; body: string; origin: 'you' | 'answer' };
    result: ReviewComment;
  };
  /**
   * Accepts a proposal as a draft, rejects a comment, takes the rejection back, deletes a draft, or
   * edits the body or the lines of a comment. Returns null after a delete. An edit of the lines
   * needs `head`, the `ReviewView.head` that they were picked at. The daemon refuses it with the
   * code `outdated` when `head` is not the pinned head, and with the code `invalid` when `head` is
   * missing. When `replaces` is given, every action but `undo` and an edit without `body` fails
   * with the code `outdated` if it is not the body that the comment has now. `accept` takes only a
   * proposal, `delete` only a draft, `reject` and `edit` a proposal or a draft, and an edited
   * comment is a draft. With `proposed`, an edited proposal stays a proposal. `undo` takes a
   * comment that was rejected since the last Submit, and gives it the state from before. `restore`
   * takes a proposal or a draft with `previous`, and gives it that text back. Any other action, and
   * any action on a `submitted` comment, fails with the code `invalid`.
   */
  'reviews.updateComment': {
    params: {
      sessionId: string;
      id: number;
      action: 'accept' | 'reject' | 'undo' | 'restore' | 'delete' | 'edit';
      body?: string;
      replaces?: string;
      fromLine?: number | null;
      toLine?: number;
      head?: string;
      proposed?: true;
    };
    result: ReviewComment | null;
  };
  /**
   * Asks the review session to propose comments for the whole pull request. False when its
   * agent does not run.
   */
  'reviews.propose': { params: { sessionId: string }; result: boolean };
  /**
   * Asks the review session for an update: a comment that tells the author what is open. It comes
   * as the `draft` of `ReviewView.update`, in place of an earlier one. False when its agent does
   * not run. Fails with the code `invalid` when no concern is open.
   */
  'reviews.askUpdate': { params: { sessionId: string }; result: boolean };
  /**
   * Posts `body` as an update on the pull request at once, and removes the draft. `draft` is the
   * `at` of the draft that the owner saw: with another one, it posts nothing and fails with the
   * code `outdated`. `decisions` adds the line of the draft about what waits for the owner. Only
   * with that line can `body` be empty.
   */
  'reviews.postUpdate': {
    params: { sessionId: string; draft: number; body: string; decisions: boolean };
    result: null;
  };
  /** Removes the draft of an update, and posts nothing. */
  'reviews.discardUpdate': { params: { sessionId: string }; result: null };
  /**
   * Keeps `body` as the overall comment of the review, or removes the overall comment when `body`
   * is blank. `proposal` is the `at` of the proposed overall comment that the owner changed: that
   * proposal then goes away. A newer proposal stays beside the text of the owner. `head` and `base`
   * are those of the `ReviewView` that the owner wrote the text at, and the pinned ones without
   * them. When `replaces` is given, fails with the code `outdated` if it is not the overall comment
   * now, empty for none. With `proposal`, it has no effect while a proposal waits and
   * `ReviewView.overall` has no text. A save puts a proposed overall comment into the review. With
   * `proposed`, the text is a proposal, unless the review has an overall comment already.
   */
  'reviews.setOverall': {
    params: {
      sessionId: string;
      body: string;
      head?: string;
      base?: string;
      proposal?: number;
      replaces?: string;
      proposed?: true;
    };
    result: null;
  };
  /**
   * Makes the proposed overall comment the one of the owner. `proposal` is its `at`. Fails with
   * the code `outdated` when the review session proposed another one since, the diff changed, or
   * `replaces` is given and is not the overall comment now, empty for none.
   */
  'reviews.useProposedOverall': {
    params: { sessionId: string; proposal: number; replaces?: string };
    result: null;
  };
  /**
   * Deletes what the owner did not send: every draft and proposal, the overall comment, the
   * proposed one, and the private discussions about them. A rejection can no longer be undone.
   */
  'reviews.discard': { params: { sessionId: string }; result: null };
  /** Changes what sessionhub can do on the code host on its own in the review. */
  'reviews.setPermission': {
    params: { sessionId: string; permission: ReviewPermission };
    result: null;
  };
  /** Changes whether sessionhub reminds the author of open concerns in the review. */
  'reviews.setReminder': { params: { sessionId: string; on: boolean }; result: null };
  /**
   * Says whether the owner types a text for the pull request that is not in sessionhub yet. It
   * holds an automatic approval back for three minutes, so say it again while the owner types.
   * `editor` is an id of the window: the approval waits until no window has such a text.
   */
  'reviews.setWriting': {
    params: { sessionId: string; editor: string; writing: boolean };
    result: null;
  };
  /**
   * Sends one GitHub review with every draft that is not outdated, and returns how many went
   * out. Fails with the code `pending_review` while the owner has a review on GitHub that is
   * not submitted. `head` is the `ReviewView.head` that the owner reviewed. The daemon refuses
   * the review with the code `outdated`, and sends nothing, when `head` is not the pinned head.
   * It refuses with the code `invalid`, and sends nothing, `approve` and `request_changes` on
   * the owner's own pull request, a merged or closed pull request, and a Submit while another
   * Submit of the review runs. It refuses with the code `unavailable`, and sends nothing, while
   * GitHub does not tell whether the last review of the agent arrived. A failure leaves every
   * draft a draft.
   */
  'reviews.submit': {
    /**
     * `head` and `base` are the pins of the diff that the owner reviewed. `overall` and `proposal`
     * are the texts of the overall comment and of the proposed one that the owner saw, or null for
     * none. `comments` are the comments that the owner saw as ready to send. When the review has
     * others now, or another text, the daemon sends nothing and fails with the code `outdated`.
     * `undecided` are the ids of the suggestions that the owner saw and did not decide on. They
     * leave the review with the Submit. Each other suggestion stays. `approveWhenSettled` lets
     * sessionhub approve later, or forbids it, and `remindEarly` does the same for a reminder of
     * open concerns. Without them, the choices of the review stay.
     */
    params: {
      sessionId: string;
      event: ReviewEvent;
      body: string;
      head: string;
      base?: string;
      overall?: string | null;
      proposal?: string | null;
      comments?: Array<Pick<ReviewComment, 'id' | 'body'>>;
      undecided?: number[];
      approveWhenSettled?: boolean;
      remindEarly?: boolean;
    };
    /**
     * `reviewId` is the id of the review on the host, or null when only replies went out: the
     * host then holds no review that `ReviewHostData.sentReviews` has.
     */
    result: { submitted: number; reviewId: string | null };
  };
  'projects.review': {
    params: {
      projectId: string;
      command:
        | Extract<DesignCommand, { kind: 'accept' | 'reject' }>
        | (Extract<DesignCommand, { kind: 'comment' }> & { replyTo?: never })
        | { kind: 'retry'; decisionId: string; commentId: string };
    };
    result: null;
  };
  'projects.file': {
    params: { projectId: string; fileId: string; version: number };
    result: { content: string } | { reason: 'large' | 'binary'; path: string };
  };
  'projects.share': {
    params: { projectId: string; path: string; fileId?: string; expectedVersion?: number };
    result: ProjectFile;
  };
  'projects.list': { params: Record<string, never>; result: Project[] };
  'projects.get': { params: { projectId: string }; result: ProjectView };
  /** Only the owner can save these settings. Saving with autopilot enabled retries failed starts. */
  'projects.setAutopilot': {
    params: { projectId: string } & Omit<ProjectAutopilot, 'failures'>;
    result: ProjectView;
  };
  /**
   * What still waits for the owner in each project, in the order of the ids. An alert whose item
   * is not in the answer is over. A project that does not exist has nothing that waits.
   */
  'projects.waiting': {
    params: { projectIds: string[] };
    result: Array<{ projectId: string; waiting: ProjectAlertItem[] }>;
  };
  /** With `fromSessionId`, that session joins, and each of its phases becomes a step that it holds. */
  'projects.create': { params: { name: string; fromSessionId?: string }; result: Project };
  /** Only the owner can rename a project. The name follows the rules of `projects.create`. */
  'projects.rename': { params: { projectId: string; name: string }; result: null };
  /** `sessionId` is the asking session, absent for the app. */
  'projects.changePlan': {
    params: { projectId: string; changes: PlanChange[]; reason?: string; sessionId?: string };
    result: PlanChangeResult;
  };
  'projects.confirmChange': {
    params: { changeId: string; reason: string };
    result: PlanChangeResult;
  };
  'projects.dropChange': { params: { changeId: string }; result: null };
  'projects.delete': { params: { projectId: string }; result: null };
  'projects.addSession': { params: { projectId: string; sessionId: string }; result: null };
  'projects.removeSession': { params: { sessionId: string }; result: null };
  'restart.status': { params: Record<string, never>; result: RestartStatus };
  'launcher.search': { params: { query: string }; result: LauncherEntry[] };
  /**
   * The main checkouts that the launcher's scan finds, without linked worktrees, and each
   * repository with an entry in `worktrees.repositories`, sorted by path.
   */
  'repositories.list': { params: Record<string, never>; result: RepositoryRow[] };
  /**
   * The folders of `roots`, then the common folders in the home folder that hold a repository. A
   * daemon that does not name the feature 'setup-checks' has no `setup` methods.
   */
  'setup.folders': { params: Record<string, never>; result: SetupFolder[] };
  /** Asks GitHub, so it can take some seconds. */
  'setup.github': { params: Record<string, never>; result: GithubReady };
  'agents.models': {
    params: { agent: 'claude' | 'codex' | 'gemini' };
    result: Array<{ value: string; label: string }>;
  };
  'config.get': { params: Record<string, never>; result: Config };
  /**
   * Saves the configuration. With `base`, the configuration that the caller changed, only the
   * settings that differ from it are saved. It then fails as `stale` when one of these settings
   * changed since.
   */
  'config.set': { params: { config: Config; base?: Config }; result: Config };
  'install.status': {
    params: { profile?: string; configDir?: string; agent?: InstallStatus['agent'] | 'both' };
    result: InstallStatus[];
  };
  'install.run': {
    params: { configDir: string; agent?: InstallStatus['agent'] };
    result: InstallStatus;
  };
  'install.remove': Methods['install.run'];
  'gemini.status': { params: GeminiStatusParams; result: null };
  'hooks.event': { params: HookEventParams; result: HookAnswer | null };
  /** What the app says about the look of a proposal. Rejects for a proposal that ended. */
  'theme.answer': { params: { proposalId: string; answer: ThemeAnswer }; result: null };
  /** The SVG text of a drawing that a theme names, or null when it is gone. */
  'theme.drawing': { params: { name: string }; result: { svg: string | null } };
  'mcp.call': { params: McpCallParams; result: { text: string } };
  'daemon.stop': { params: Record<string, never>; result: null };
  /**
   * Stops the daemon unless a session or a terminal is live, or a session starts. Answers whether
   * it stops. From that answer on, the daemon refuses new sessions.
   */
  'daemon.stopIfIdle': { params: Record<string, never>; result: boolean };
}

export type MethodName = keyof Methods;
export type ParamsOf<M extends MethodName> = Methods[M]['params'];
export type ResultOf<M extends MethodName> = Methods[M]['result'];

/** Topics of change events. A client refetches the data of a topic when it hears it. */
export type Topic =
  'sessions' | 'overview' | 'changes' | 'terminals' | 'worktrees' | 'git' | 'reviews' | 'projects';

/** A look that an agent proposes. The app shows it, and the owner keeps it or not. */
export interface ThemeProposal {
  id: string;
  /** The title of the session that proposes it. */
  session: string;
  theme: Theme;
  /** The name of the saved theme that takes the look, or null for a look that is not saved. */
  updates: string | null;
  /** How long the owner has to keep it. */
  seconds: number;
}

/**
 * `shown` starts the time of the owner, and each other answer ends the proposal. `hidden` is for a
 * look that the owner cannot see now.
 */
export type ThemeAnswer = 'shown' | 'hidden' | 'keep' | 'change-back' | 'no-answer';

export interface Notifications {
  /** With `root`, only the reviewed marks on the files of that folder changed. */
  changed: { topic: Topic; sessionId: string | null; root?: string };
  /** `start` is the position of `data` in all the output of the terminal, in UTF-16 code units. */
  'terminal.data': { terminalId: string; data: string; start?: number; generation?: number };
  'terminal.exit': { terminalId: string; code: number | null; generation?: number };
  /** Review feedback that the app shows as a desktop notification. */
  'git.alert': GitAlert;
  /** One alert per new or changed prompt while a session needs the owner outside Git. */
  'session.alert': SessionAlert;
  /** One alert per proposal, stopped plan change and answer that an agent leaves for the owner. */
  'project.alert': ProjectAlert;
  'theme.proposed': ThemeProposal;
  'theme.ended': { proposalId: string };
}

export type NotificationName = keyof Notifications;
