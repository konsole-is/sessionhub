export type SessionState = 'starting' | 'working' | 'needs_you' | 'idle' | 'ended' | 'archived';

export interface Session {
  id: string;
  title: string;
  cwd: string;
  agent: string;
  state: SessionState;
  /** True for a session that started in a terminal outside sessionhub. */
  outside: boolean;
  parentId: string | null;
  agentSessionId: string | null;
  configDir: string | null;
  transcriptPath: string | null;
  /** What the session waits for, such as a permission prompt. */
  attention: string | null;
  /**
   * Why the session wants the owner: 'permission' for a permission prompt, 'review' for
   * a GitHub event, 'checkout' for files that changed in the main checkout of a session
   * in a linked worktree. Null whenever `attention` is null. An older daemon leaves it out.
   */
  attentionKind?: 'permission' | 'review' | 'checkout' | null;
  /** True from a start of the daemon until the session reopens. The daemon reopens it on its own. */
  needsReopen: boolean;
  hooksSeen: boolean;
  workspaces: string[];
  /**
   * The git repository of `cwd`: the folder name of its main checkout and, when `cwd` is
   * in a linked worktree, the folder name of that worktree. Null outside a repository.
   * Missing until the daemon has looked, and from an older daemon.
   */
  repository?: { name: string; worktree: string | null } | null;
  createdAt: number;
  updatedAt: number;
  endedAt: number | null;
}

export type TerminalKind = 'agent' | 'shell';

export interface Terminal {
  id: string;
  sessionId: string;
  kind: TerminalKind;
  title: string;
  cwd: string;
  alive: boolean;
}

export type PhaseState = 'done' | 'doing' | 'waiting' | 'next';

/** One step of a phase. */
export interface PhaseItem {
  title: string;
  state: PhaseState;
  note?: string | undefined;
  /** The URL of the GitHub pull request that the step is tied to. */
  pullRequest?: string | undefined;
}

export interface Phase {
  title: string;
  state: PhaseState;
  note?: string | undefined;
  /** The URL of the GitHub pull request that the phase is tied to. */
  pullRequest?: string | undefined;
  /** The steps of the phase, in order. Missing from reports without steps. */
  items?: PhaseItem[] | undefined;
}

export interface StatusReport {
  summary: string;
  phases: Phase[];
  diagram: string | null;
  at: number;
}

export type ActivityTone = 'info' | 'attention' | 'done';

export interface Activity {
  id: number;
  sessionId: string;
  at: number;
  text: string;
  tone: ActivityTone;
}

export type ArtifactKind = 'pr' | 'issue' | 'claude' | 'file' | 'other';

export interface CheckSummary {
  total: number;
  passed: number;
  failed: number;
  running: number;
  failing: string[];
}

export type ReviewDecision = 'approved' | 'changes_requested' | 'review_required' | null;

export interface PullRequestStatus {
  state: 'open' | 'draft' | 'merged' | 'closed';
  reviewDecision: ReviewDecision;
  checks: CheckSummary;
  unresolvedThreads: number;
  fetchedAt: number;
  /** The branch the pull request merges into, such as "main". Null in data from before 0.2. */
  baseRefName: string | null;
  /** The branch of the pull request. Null in data from before 0.2. */
  headRefName: string | null;
  /** The last commit of that branch. Missing in data from before 0.3. */
  headRefOid?: string | null | undefined;
}

/**
 * What can happen to a worktree, in the order of the checks: a process works in it, it
 * holds work that is on no remote, its pull request is open, its pull request is merged
 * or closed and nothing else holds it, or it has no pull request.
 */
export type WorktreeState = 'in_use' | 'unsaved' | 'pr_open' | 'safe' | 'no_pr';

/** A linked git worktree that a session made or works in. */
export interface Worktree {
  path: string;
  /** The name of its folder. */
  name: string;
  branch: string | null;
  /** The name of the folder of the repository's main checkout. */
  repo: string;
  /** The session that made it or works in it. */
  sessionId: string;
  /** When git made it, in ms. 0 when unknown. */
  createdAt: number;
  state: WorktreeState;
  /** Why it has that state, such as "3 uncommitted files". */
  reason: string;
  pullRequest: { url: string; number: number; state: PullRequestStatus['state'] } | null;
  /** The folder of the repository's main checkout. */
  mainCheckout: string;
  /**
   * The sessions, not archived, whose folder is in the worktree. A removal moves them to
   * the main checkout.
   */
  rootOf: Array<{ id: string; title: string }>;
}

/** A linked worktree that sessionhub created when it started a session. */
export interface CreatedWorktree {
  path: string;
  /** The branch that sessionhub created for it, such as "session/3f9a2c1d". */
  branch: string;
  /** The full id of the commit that the branch started at. */
  baseCommit: string;
  /** The ref that `baseCommit` came from, such as "origin/main" or "HEAD", for the log. */
  baseRef: string;
  /**
   * The real path of the main checkout. Git cannot find it from the worktree when the
   * git folder of the main checkout is elsewhere. Missing in records from before it existed.
   */
  mainCheckout?: string;
}

/** What `worktrees.remove` did besides removing the folder and its local branch. */
export interface WorktreeRemoval {
  /** The sessions whose folder was in the worktree, which now work in the main checkout. */
  movedSessions: Array<{ id: string; title: string }>;
  remoteDeleted: boolean;
  /** Why the remote branch stayed, when sessionhub tried to delete it and could not. */
  message: string | null;
}

export interface Artifact {
  id: number;
  sessionId: string;
  kind: ArtifactKind;
  title: string;
  url: string | null;
  path: string | null;
  /** A copy of a small text file from a temporary folder. */
  savedCopy: boolean;
  createdAt: number;
  pr: PullRequestStatus | null;
}

export interface Overview {
  session: Session;
  status: StatusReport | null;
  /** The last message of the agent, read from its transcript, when no report exists. */
  lastMessage: string | null;
  children: Session[];
  artifacts: Artifact[];
  activity: Activity[];
}

export type DiffLineKind = 'add' | 'del' | 'ctx';

export interface DiffLine {
  kind: DiffLineKind;
  text: string;
  oldNo: number | null;
  newNo: number | null;
}

export interface Hunk {
  /** The function or block that git names in the hunk header. */
  context: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}

export type FileStatus = 'added' | 'modified' | 'deleted' | 'renamed';
export type FileRole = 'core' | 'generated' | 'mechanical' | 'test';

export interface DiffFile {
  path: string;
  oldPath: string | null;
  status: FileStatus;
  binary: boolean;
  /** The diff is too large to show, so `hunks` is empty and the counts are 0. */
  tooLarge?: boolean;
  additions: number;
  deletions: number;
  hunks: Hunk[];
}

export interface LineNote {
  line: number;
  text: string;
}

export type TestLinkCheck = 'unchecked' | 'confirmed' | 'missed' | 'stale';

export interface TestLink {
  testPath: string;
  notes: LineNote[];
  check: TestLinkCheck;
  checkedAt: number | null;
}

export interface ChangeFile {
  path: string;
  role: FileRole;
  /** Why sessionhub folded the file, from a fact it checked. */
  foldReason: string | null;
  readOrder: number | null;
  note: string | null;
  noteBy: 'agent' | 'sessionhub' | null;
  tests: TestLink[];
  /**
   * Added lines that no test ran, as ranges in the new file, from the newest full
   * coverage report. Null when no report covers the file.
   */
  uncovered: Array<[number, number]> | null;
  reviewed: boolean;
}

/**
 * "explained": a change the agent described. "unexplained": files that no change claims.
 * "landed": files whose content the base branch already has, for example after a squash merge.
 */
export type ChangeKind = 'explained' | 'unexplained' | 'landed';

export interface Change {
  id: string;
  title: string;
  summary: string;
  kind: ChangeKind;
  tooBig: boolean;
  files: ChangeFile[];
}

export interface Workspace {
  /** The session that works in this folder. Comments on it go to that session. */
  sessionId: string;
  root: string;
  name: string;
  isGit: boolean;
  /** The commit the diff starts from. */
  base: string | null;
  /** The branch that `base` comes from, such as "origin/main". Null when there is none. */
  baseRef: string | null;
  /** The branch checked out in the folder. Null when HEAD is detached; missing from an older daemon. */
  branch?: string | null;
  diff: DiffFile[];
  changes: Change[];
  coverageAt: number | null;
  /** True when the newest coverage report is older than a change to a file it covers. */
  coverageStale: boolean;
  /**
   * The pull request of the session for the branch of this folder. Null when there is
   * none or GitHub polling is off; missing from an older daemon.
   */
  pullRequest?: { number: number; url: string; state: PullRequestStatus['state'] } | null;
}

export interface ChangesView {
  sessionId: string;
  workspaces: Workspace[];
  threads: Thread[];
}

export type MessageAuthor = 'you' | 'agent' | 'github';

export interface Message {
  id: number;
  threadId: number;
  author: MessageAuthor;
  authorName: string;
  body: string;
  at: number;
  postedToGithub: boolean;
  /** The reply came from the agent's transcript, not from reply_to_comment. */
  fromTranscript: boolean;
}

export interface GithubThreadRef {
  prUrl: string;
  threadId: string;
  outdated: boolean;
}

export interface Thread {
  id: number;
  sessionId: string;
  root: string;
  path: string;
  /** Null for a comment on the whole file. */
  fromLine: number | null;
  toLine: number | null;
  resolved: boolean;
  github: GithubThreadRef | null;
  createdAt: number;
  messages: Message[];
  /**
   * Set on a GitHub review thread in a Changes view: true when a reply now would be the
   * first one that the session it goes to gets. That reply carries the reviewer's comment
   * and can be empty.
   */
  firstReply?: boolean;
}

export interface LauncherEntry {
  path: string;
  name: string;
  kind: 'repo' | 'pinned' | 'folder';
  detail: string;
}

/** A repository in the Repositories settings tab. */
export interface RepositoryRow {
  /** The folder name of the main checkout. */
  name: string;
  /** The real path of the main checkout, the key of its entry in `worktrees.repositories`. */
  path: string;
  /**
   * False for a repository that the launcher's scan does not find, and that is in the list
   * only because it has an entry in the configuration.
   */
  found: boolean;
}

export interface RestartStatus {
  safe: boolean;
  midTurn: Session[];
  /** Idle sessions whose agent still runs commands that it started. Missing from an older daemon. */
  background?: Session[];
  live: Session[];
  needsReopen: Session[];
}

export interface InstallStatus {
  configDir: string;
  hooks: boolean;
  mcp: boolean;
}
