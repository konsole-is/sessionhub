import type { ProjectDesign } from './project-design.ts';
export type SessionState =
  | 'starting'
  | 'working'
  | 'needs_you'
  | 'idle'
  /** The agent ended its turn and watches work outside the session, such as a CI run. */
  | 'waiting'
  | 'ended'
  | 'archived';

export interface Session {
  id: string;
  title: string;
  cwd: string;
  agent: string;
  /** The model passed at launch, or null when the agent chose. An older daemon leaves it out. */
  model?: string | null;
  state: SessionState;
  /** True for a session that started in a terminal outside sessionhub. */
  outside: boolean;
  parentId: string | null;
  agentSessionId: string | null;
  configDir: string | null;
  transcriptPath: string | null;
  /** What the session waits for, such as a permission prompt or a CI run. */
  attention: string | null;
  /**
   * Why the session wants the owner: 'permission' for a permission prompt, 'review' for
   * a code host event, 'question' for a question that the agent asked, and 'startup' for
   * an agent that did not report in time after its start. Null whenever `attention` is
   * null. An older daemon leaves it out.
   */
  attentionKind?: 'permission' | 'review' | 'question' | 'startup' | null;
  /**
   * The short answers that the owner can pick with a button for a question of the agent.
   * Null when the attention has none. An older daemon leaves it out.
   */
  attentionOptions?: string[] | null;
  questionId?: string;
  /**
   * When the wait of a `waiting` session started, as milliseconds since the epoch. Null in
   * every other state. An older daemon leaves it out.
   */
  waitingSince?: number | null;
  /**
   * What the agent delivered when it ended its last turn with end_turn "done". A new turn
   * clears it. A live session with a report is done while it is idle, and an ended one
   * stays done. Null when the last turn did not end with "done". An older daemon leaves it out.
   */
  done?: DoneReport | null;
  /** True while the session needs to reopen after a daemon restart or a Gemini client disconnect. */
  needsReopen: boolean;
  geminiUnconfirmed?: boolean;
  hooksSeen: boolean;
  /** The provider at launch, even if the owner later changes or deletes the profile. */
  usesCodex?: boolean;
  workspaces: string[];
  /**
   * For the repository containing `cwd`, the main checkout's folder name and real path
   * and the linked worktree's folder name, if any. Null outside a repository and missing
   * until Git answers. Older daemons can omit the path or the entire repository.
   */
  repository?: { name: string; path?: string; worktree: string | null } | null;
  /** The pull request of a review session, null for any other session. An older daemon leaves it out. */
  review?: SessionReview | null;
  /** The project that the session is part of, null outside a project. An older daemon leaves it out. */
  projectId?: string | null;
  /**
   * The `startId` of the `sessions.create` request that made the session, only until that
   * request answers. The list can hold the session before the answer names its id.
   */
  startId?: string;
  createdAt: number;
  updatedAt: number;
  endedAt: number | null;
}

/** One item that the owner asked for, and what the agent delivered for it. */
export interface DoneItem {
  item: string;
  delivered: string;
  links?: PhaseLink[];
}

/** One item that the agent did not deliver, and why. */
export interface LeftOutItem {
  item: string;
  reason: string;
  /** The open phases, steps, pull requests or folders that this item accounts for. */
  refersTo?: string[];
}

/** What a session said about one part of its project when its work was done. */
export interface ProjectReviewAnswer {
  item: string;
  answer: 'unchanged' | 'updated';
  note: string;
  /** The decision that records the update. */
  decisionId?: string;
}

/** The report of a session whose agent said with end_turn that the work is done. */
export interface DoneReport {
  delivered: DoneItem[];
  leftOut: LeftOutItem[];
  /** Only from a session that held steps of a project with a published design. */
  projectReview?: {
    /** The project of the answers. The session can be in another one now. */
    projectId: string;
    answers: ProjectReviewAnswer[];
  };
  summary: string;
  /** When the agent said it, as milliseconds since the epoch. */
  at: number;
  /**
   * When the owner cleared or stopped the session in the Done group of the sidebar. The
   * session then shows in the Ended group, and the report stays. Null until then.
   */
  clearedAt: number | null;
}

export type TerminalKind = 'agent' | 'shell';

/** How to move through the history that an agent keeps itself, and how its messages look. */
export interface TerminalHistory {
  /** The keys that go to the top of the conversation when the agent supports it. */
  toStart?: string;
  /** The keys that go to the bottom of the conversation. */
  toEnd: string;
  /** The keys that go up by less than one screen. */
  pageUp: string;
  /** The keys that go up by a few rows. */
  up: string;
  /** The keys that go down by a few rows. */
  down: string;
  /** What the first row of a message of the owner starts with. */
  messageMark: string;
  /** The headings and key to page through instructions that sessionhub adds to the first prompt. */
  launchTask?: { pageDown: string; instructions: string; task: string };
  /** Whether the input below a horizontal rule uses the same mark as a sent prompt. */
  draftBelowRule?: boolean;
  /** Whether the agent also prints prompts to normal terminal scrollback. */
  scrollback?: boolean;
}

export interface Terminal {
  id: string;
  sessionId: string;
  kind: TerminalKind;
  title: string;
  cwd: string;
  alive: boolean;
  /** Whether the launch command started Claude, even if the profile has since changed. */
  usesClaude?: boolean;
  geminiFailed?: boolean;
  /** Left out for a shell, for an agent without it, and by an older daemon. */
  history?: TerminalHistory;
}

export type PhaseState = 'done' | 'doing' | 'waiting' | 'next';

/**
 * A link of a phase or a step: a pull request or an issue of a code host, an artifact of
 * the session, a file, or a web page.
 */
export type PhaseLink =
  | { kind: 'pr' | 'issue'; url: string; number: number }
  | { kind: 'artifact'; artifactId: number }
  /** A path relative to the repository of the session, or an absolute path. */
  | { kind: 'file'; path: string }
  | { kind: 'web'; url: string };

/** One step of a phase. */
export interface PhaseItem {
  title: string;
  state: PhaseState;
  /** This older item has its own project step that still depends on approval. */
  followsApproval?: true;
  note?: string | undefined;
  /** What the step links to. Reports from before links have none and may have `pullRequest`. */
  links?: PhaseLink[] | undefined;
  /**
   * The URL of the first pull request of `links`, for an app of an earlier release, which
   * shows no other link. Read `phaseLinks`, which gives the links of both shapes.
   */
  pullRequest?: string | undefined;
  /** The id of the project step that this item of the phase works on. */
  stepId?: string | undefined;
}

export interface Phase {
  title: string;
  state: PhaseState;
  /** A phase of the review, or an older project step that follows the whole review. */
  reviewPhase?: 'automatic' | 'linked';
  /** Unfinished work in an older report can resume after approval or closure. */
  reviewBeforeClose?: { state: PhaseState; items: PhaseState[] };
  note?: string | undefined;
  /** As in a step. */
  links?: PhaseLink[] | undefined;
  /** As in a step. */
  pullRequest?: string | undefined;
  /** The steps of the phase, in order. Missing from reports without steps. */
  items?: PhaseItem[] | undefined;
  /** The id of the project step that the phase works on. */
  stepId?: string | undefined;
}

/** A group of sessions that share one plan. */
export interface Project {
  id: string;
  name: string;
  summary: string;
  /** The member id of the project owner. */
  ownerId: string;
  createdAt: number;
  updatedAt: number;
}

/** One step of the plan of a project. At most one session holds it. */
export interface ProjectStep {
  id: string;
  title: string;
  state: PhaseState;
  sessionId: string | null;
  links: PhaseLink[];
  /** What the step waits for. Left out for a step without a wait, and by an older daemon. */
  waits?: StepWait[];
  /** The plan author confirmed the current set of waits, even if it is empty. */
  dependenciesDeclared?: true;
  /** The main checkout path for this step. It can outlive the repository in the project. */
  repository?: string;
}

/** A step of the plan that waits for another one. It is open until the other step is done. */
export interface StepWait {
  /** The id of the step that comes first. */
  on: string;
  reason: string;
  /** The session that recorded the wait, null for the owner. It can have left the project. */
  by: string | null;
}

/** Steps of one phase that one session takes together. */
export interface StepRecommendation {
  stepIds: string[];
  reason: string;
  /** The session that recorded it, null for the owner. It can have left the project. */
  by: string | null;
}

/** A repository that a session of the project works in. */
export interface ProjectRepository {
  /** The folder name of the main checkout. */
  name: string;
  /** The real path of the main checkout. */
  path: string;
}

/** A change to the summary, to the steps, or to who holds them. */
export type PlanEdit =
  | { kind: 'summary'; text: string }
  /** `after` is the id of the step that the new step follows. Null puts it first. */
  | { kind: 'add'; title: string; after: string | null; sessionId: string | null }
  | { kind: 'rename'; stepId: string; title: string }
  | { kind: 'move'; stepId: string; after: string | null }
  | { kind: 'assign'; stepId: string; sessionId: string | null }
  | { kind: 'remove'; stepId: string };

/** Advice about the order of the work. It takes nothing from the session that holds a step. */
export type PlanAdvice =
  /** `stepId` waits for the step `on`. For a pair that exists, it replaces the reason. */
  | { kind: 'wait'; stepId: string; on: string; reason: string }
  | { kind: 'unwait'; stepId: string; on: string }
  /** It replaces each recommendation that shares a step with it. */
  | { kind: 'recommend'; stepIds: string[]; reason: string }
  /** Removes the recommendation that holds the step. */
  | { kind: 'unrecommend'; stepId: string };

/** Confirms the waits and chooses where the step runs. Another session's step needs approval. */
export interface StepDeclaration {
  kind: 'declare';
  stepId: string;
  /** Every prerequisite ID once, including steps that are done. An empty list confirms none. */
  waitsFor: string[];
  /** The exact main checkout path of a project repository, or null to clear the choice. */
  repository: string | null;
}

/** One change to the plan of a project. */
export type PlanChange = PlanEdit | PlanAdvice | StepDeclaration;

/** A step held by another session than the asking one, which a change touches. */
export interface PlanChangeTouch {
  stepId: string;
  stepTitle: string;
  sessionId: string;
  sessionTitle: string;
  state: PhaseState;
  /** The phases and items of that session, linked to the step, that are done. */
  phasesDone: number;
  /** The phases and items of that session that are linked to the step. */
  phasesTotal: number;
}

/** A plan change that touches steps of other sessions, and waits for the owner. */
export interface PendingPlanChange {
  id: string;
  projectId: string;
  changes: PlanChange[];
  reason: string | null;
  touches: PlanChangeTouch[];
  /** The session id of the asking agent, null for a change from the app. */
  requestedBy: string | null;
  at: number;
}

export interface ProjectAutopilot {
  enabled: boolean;
  /** Maximum number of starting or working sessions, including manual starts. */
  limit: number;
  /** Null inherits Settings. An empty string adds no instructions. */
  prompt: string | null;
  /** These steps wait for the owner to retry. Other steps can still start. */
  failures: { stepIds: string[]; message: string }[];
}

export interface ProjectView {
  design?: ProjectDesign;
  /** An older daemon leaves this out. */
  autopilot?: ProjectAutopilot;
  project: Project;
  /** In plan order. */
  steps: ProjectStep[];
  /** The sessions that are not archived, oldest first. */
  sessionIds: string[];
  /**
   * The sessions that were archived while they were in the project, the first archived first.
   * A done step can still name one as its session. An older daemon leaves it out.
   */
  archivedSessionIds?: string[];
  repositories: ProjectRepository[];
  pending: PendingPlanChange[];
  /** Oldest first. A step is in one at most. An older daemon leaves it out. */
  recommended?: StepRecommendation[];
  /** The free steps on which a session starts now. Left out while there are none. */
  starting?: string[];
}

export type PlanChangeResult =
  /** `skipped` holds one plain line for each change that no longer applied. */
  { applied: true; skipped: string[] } | { applied: false; pending: PendingPlanChange };

/** Where the text of a briefing section comes from. */
export interface BriefingSource {
  /** What the reader sees, such as "PR body", "#17347", "docs/backup.md" or "code". */
  label: string;
  url?: string;
}

/** Changed lines of the pull request, on the new side of the diff. */
export interface BriefingLines {
  path: string;
  /** The first line of a range, or absent for the one line `line`. */
  fromLine?: number;
  line: number;
}

/** A point of a briefing section, in plain words, with the changed lines that it is about. */
export interface BriefingPoint {
  text: string;
  lines?: BriefingLines;
}

/** A section of a briefing that is prose. */
export interface BriefingText {
  /** Markdown, or null when nothing that the session read states it. */
  text: string | null;
  sources: BriefingSource[];
}

/** A section of a briefing that is a list of points. */
export interface BriefingPoints {
  points: BriefingPoint[];
  sources: BriefingSource[];
}

/**
 * The picture of a pull request that a review session gives the owner before the code. Each
 * section leads into the next, in the order of the fields.
 */
export interface Briefing {
  background: BriefingText;
  biggerPicture: BriefingText;
  intent: BriefingText;
  howItWorks: BriefingText;
  consequences: BriefingPoints;
  openQuestions: BriefingPoints;
}

export interface StatusReport {
  summary: string;
  phases: Phase[];
  diagram: string | null;
  /** Only a review session reports one. */
  briefing?: Briefing | null;
  at: number;
}

export type ActivityTone = 'info' | 'attention' | 'done';

export type ActivityKind = 'event' | 'message';

export interface Activity {
  id: number;
  sessionId: string;
  at: number;
  text: string;
  tone: ActivityTone;
  /**
   * `message` for a message that the owner sent to the agent, with its start as the text. An
   * older daemon leaves this out, and starts the text of a message with "You asked: ".
   */
  kind?: ActivityKind;
}

export type ActivityFilter = 'all' | 'mine';

export interface ActivityPage {
  entries: Activity[];
  hasOlder: boolean;
  /** Matches the overview's insertion order on the first page, for either filter. */
  ownerMessageMaxId?: number | null;
  /** Maximum entries per session and kind, supplied with the first page. */
  retention?: Record<ActivityKind, number>;
  /** Highest insertion ID below the first page, to detect late messages. */
  olderMaxId?: number;
}

export type ActivitySummary = {
  /** The time of the current prompt, even when it falls outside the first page. */
  attentionAt: number | null;
  /** Newest by timestamp in this session. */
  latestOwnerMessageId: number | null;
  /** Last inserted owner message in this session, even if its timestamp is older. */
  ownerMessageMaxId?: number | null;
};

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
  /** The commit at the tip of the base branch. Missing from older snapshots. */
  baseRefOid?: string | null | undefined;
  /** The commit that landed the pull request on its base. Missing from older snapshots. */
  mergeCommitOid?: string | null | undefined;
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
  /**
   * What the worktree is for when its name does not say it, such as "Review of #171" for the
   * worktree of a review session. Null or missing for any other worktree.
   */
  label?: string | null;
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
  /** True when the worktree holds code that the owner does not trust, such as a pull request to review. */
  untrustedCode?: boolean;
}

/** What `worktrees.remove` did besides removing the folder. */
export interface WorktreeRemoval {
  /** The sessions whose folder was in the worktree, which now work in the main checkout. */
  movedSessions: Array<{ id: string; title: string }>;
  remoteDeleted: boolean;
  /** Why sessionhub kept a local or remote branch it tried to delete. */
  message: string | null;
}

export interface Artifact {
  id: number;
  sessionId: string;
  /** False for a web link the agent never requested in this overview. Phase links can still open it. */
  listed?: boolean;
  kind: ArtifactKind;
  title: string;
  url: string | null;
  path: string | null;
  /** A copy of a small text file from a temporary folder. */
  savedCopy: boolean;
  createdAt: number;
  pr: PullRequestStatus | null;
}

/** Artifacts that the agent asks the owner to look at now. A session has at most one request. */
export interface ArtifactRequest {
  /** True when a lone question at the end of the turn can stay with this review. Older daemons omit it. */
  canPairWithQuestion?: boolean;
  /** A new request has a new id, also when it names the same artifacts. */
  id: number;
  sessionId: string;
  /** In the order that the agent gave. */
  artifactIds: number[];
  note: string | null;
  at: number;
}

export interface Overview {
  pendingDelivery?:
    | {
        id: string;
        count: number;
        purpose: string;
        state: 'sending' | 'waiting' | 'uncertain' | 'checking';
      }
    | undefined;
  canAnswerPermission?: boolean;
  session: Session;
  status: StatusReport | null;
  /** Progress of a review before the agent writes its first report. */
  reviewPhases?: Phase[];
  /** The last message of the agent, read from its transcript, when no report exists. */
  lastMessage: string | null;
  children: Session[];
  /** Only this session's registrations. The Git tab tracks child sessions separately. */
  artifacts: Artifact[];
  /** Null without a request. An older daemon leaves this out. */
  artifactRequest?: ArtifactRequest | null;
  /** When present, activity is empty. Read the selected filter through activity.list. */
  activitySummary?: ActivitySummary;
  activity: Activity[];
}

/** A person or a bot on a code host. */
export interface HostUser {
  login: string;
  bot: boolean;
}

/** A comment on a pull request, an issue or a review thread of a code host. */
export interface HostComment {
  retainedForDiscussion?: boolean;
  /** The host's id of the comment. */
  id: string;
  /** Direct link to the comment. Older snapshots omit it. */
  url?: string;
  author: HostUser;
  /** The agent that posted this comment through Sessionhub. The host author and body stay intact. */
  agentLabel?: string;
  /** Markdown source. */
  body: string;
  createdAt: number;
  /** When others could first see it, if that is later: a review holds it back until Submit. */
  publishedAt?: number;
  /** When its author last changed it, or null when no one did. */
  editedAt: number | null;
  /** The owner wrote it in a review that is not submitted, so only the owner sees it there. */
  pending?: boolean;
  /** The review that this thread comment belongs to, when the host reports it. */
  reviewId?: string;
}

/** A review of a pull request. `body` can be empty only in the reviews of the owner. */
export interface HostReview {
  retainedForDiscussion?: boolean;
  id: string;
  /** Direct link to the review. Older snapshots omit it. */
  url?: string;
  author: HostUser;
  state: 'approved' | 'changes_requested' | 'commented' | 'dismissed' | 'pending';
  /** Markdown source. */
  body: string;
  submittedAt: number;
  /** The last edit to the review body, when reported by the host. */
  editedAt?: number;
  /** The commit that the review was made at, or null when the host does not say. Missing in older stored data. */
  commitOid?: string | null;
  /** How many comments on lines it has, with replies. Missing in older stored data. */
  commentCount?: number;
}

/** A review thread on lines of a file of a pull request. */
export interface HostReviewThread {
  id: string;
  path: string;
  /** Lines in the new version of the file. Null when the host has no current position. */
  startLine: number | null;
  line: number | null;
  /** The lines at the commit that the thread was started at. Missing in older stored data. */
  originalStartLine?: number | null;
  originalLine?: number | null;
  /** True when the lines are on the old side of the diff, so the new file does not have them. */
  oldSide?: boolean;
  resolved: boolean;
  /** The login of who resolved it, or null when the host does not say. Missing in older stored data. */
  resolvedBy?: string | null;
  outdated: boolean;
  comments: HostComment[];
  /** The review that the first comment of the thread belongs to, or null for none. */
  reviewId: string | null;
}

export interface HostCommit {
  oid: string;
  /** The first line of the commit message. */
  message: string;
  author: string;
  committedAt: number;
}

export interface HostCheck {
  name: string;
  state: 'passed' | 'failed' | 'running';
  /** The page of the check on the host, or null when it has none. */
  url: string | null;
  /**
   * What the code host's `checkLog` takes to give the log of this check, or null when the host
   * has no log of it. Missing in older stored data.
   */
  logId?: string | null;
}

/** A pull request or an issue that another item names. */
export interface HostItemLink {
  url: string;
  /** "owner/repo". */
  repo: string;
  number: number;
  /** Null when the host does not say. */
  title: string | null;
  /** True when the pull request closes the issue on merge, false for a mention. */
  closes: boolean;
}

/** The full state of a pull request, as the code host gives it. */
export interface PullRequestDetail {
  state: PullRequestStatus['state'];
  author: HostUser;
  baseRefName: string;
  headRefName: string;
  headRefOid: string | null;
  /** The commit at the tip of the base branch, or null when the host does not say. Missing in older stored data. */
  baseRefOid?: string | null;
  updatedAt: number;
  /** The description, as markdown source. */
  body: string;
  reviewDecision: ReviewDecision;
  /** The people whose latest review approves it. */
  approvals: number;
  /** The ids of the reviews that `approvals` counts. Missing in older stored data. */
  approvalIds?: string[];
  /** The approvals that the base branch requires, or null when the host does not say. */
  requiredApprovals: number | null;
  /**
   * Whether the base branch wants an approval of the last push, or null when the host does not
   * say. Missing in older stored data.
   */
  lastPushApproval?: boolean | null;
  mergeable: 'clean' | 'conflicting' | 'unknown';
  /** The files with conflicts, or null when the host does not give them. */
  conflictFiles: string[] | null;
  /** Newest first, at most 100. */
  commits: HostCommit[];
  commitCount: number;
  /**
   * The commit whose checks `checks` holds, or null when the host does not say. It can differ
   * from `headRefOid` just after a push. Missing in older stored data.
   */
  checksCommit?: string | null;
  checks: HostCheck[];
  /** True when the host has more checks than `checks` holds. Missing in older stored data. */
  checksTruncated?: boolean;
  /** Pull request comments, oldest first, including older comments under discussion. */
  comments: HostComment[];
  commentCount: number;
  /** Reviews that have a summary text, oldest first. */
  reviews: HostReview[];
  /**
   * The submitted reviews of the owner, with a summary text or without, oldest first. A review
   * that the host made for replies alone is not in it. Missing in older stored data.
   */
  viewerReviews?: HostReview[];
  /** True when the owner has a review that is not submitted. Missing in older stored data. */
  viewerHasPendingReview?: boolean;
  /**
   * Who last asked the owner for a review and when, or null when no request is open. Missing in
   * older stored data.
   */
  viewerReviewRequest?: { by: string | null; at: number } | null;
  /** When a draft last became ready for review, or null for never. Missing in older stored data. */
  readyAt?: number | null;
  /** When it merged or closed, or null while it is open. Missing in older stored data. */
  closedAt?: number | null;
  threads: HostReviewThread[];
  /** The issues that it closes, then those that its description mentions. */
  issues: HostItemLink[];
}

/** The full state of an issue, as the code host gives it. */
export interface IssueDetail {
  state: 'open' | 'closed';
  /**
   * Why a closed issue closed: done, or not done, as a duplicate too. Null when the host
   * gives no reason. Missing in data from before 0.4.
   */
  stateReason?: 'completed' | 'not_planned' | null | undefined;
  author: HostUser;
  labels: string[];
  updatedAt: number;
  /** The description, as markdown source. */
  body: string;
  /** Issue comments, oldest first, including older comments under discussion. */
  comments: HostComment[];
  commentCount: number;
  /** The pull requests that close it, then those that mention it. */
  pullRequests: HostItemLink[];
}

/**
 * Something on a pull request or an issue that waits for the owner: a review thread whose
 * last comment is someone else's, a comment or a review text that the owner has not
 * read, or a merge conflict.
 */
export interface WaitingEntry {
  kind: 'thread' | 'comment' | 'review' | 'conflict';
  /**
   * The id that `git.markRead` takes: the id of the comment or review, or of the last
   * comment of a thread. "conflict" for a conflict.
   */
  id: string;
  /** The id of the thread, for a thread. */
  threadId: string | null;
  /** Who wrote it, or null for a conflict. */
  author: HostUser | null;
  /** When it was written or last changed. */
  at: number;
  /** An open local discussion. Reading a notification does not close it. */
  discussion?: boolean;
  /** The question of the session, when the session handed the entry back with `ask_owner`. */
  question?: string;
  /** When the session asked `question`. */
  askedAt?: number;
}

/** An open discussion in which a session owes the owner an answer. */
export interface AgentWaitingEntry extends WaitingEntry {
  /** The agent of that session, such as "codex". */
  agent: string;
}

export interface SessionAlert {
  sessionId: string;
  /**
   * The new comments that the alert is about, oldest first, each with its entry of Reviews. An
   * alert about concerns can have none, such as when the author resolved a thread in silence.
   */
  review?: {
    comments: Array<{ id: string; entry: ReviewEntry }>;
    /** The concerns of the owner that the alert is about, by id. */
    concerns?: string[];
  };
  /** The tab of the session that shows what the alert is about, when it is not the overview. */
  tab?: 'reviews' | 'changes';
  /** The agent asks for something. The alert is over once the session no longer needs the owner. */
  prompt?: true;
  /** What the owner must do about the pull request. The alert is over once that changes. */
  advice?: ReviewAdvice['outcome'];
  title: string;
  body: string;
}

/** A desktop notification about review feedback that waits for the owner. */
export interface GitAlert extends SessionAlert {
  /** The key of the item, as HostItem has it. */
  key: string;
  /** The waiting entry: its kind, and the id that WaitingEntry has. */
  entry: Pick<WaitingEntry, 'kind' | 'id' | 'threadId' | 'askedAt' | 'question'>;
  /** All destinations when one notification covers several entries. */
  entries?: GitAlert['entry'][];
}

/**
 * What a project alert is about: a revision of a decision or a correction, a plan change that
 * stopped, or an answer of an agent, which is a comment in the discussion of the decision.
 */
export type ProjectAlertItem =
  | { kind: 'decision'; decisionId: string; revision: number }
  | { kind: 'planChange'; changeId: string }
  | { kind: 'answer'; decisionId: string; commentId: string };

/** Something in a project that waits for the owner. The title and the body can hold agent text. */
export interface ProjectAlert {
  projectId: string;
  item: ProjectAlertItem;
  title: string;
  body: string;
}

/**
 * An entry that the session fixed on its own after auto-fix or Send to fix. It counts as
 * Auto-fixed until the owner reviews it with "Looks right" or reopens it.
 */
export interface AutoFixedEntry {
  /** The id that `git.reviewFix` takes. */
  id: string;
  /** The review thread of the entry, or null for a comment or a conflict. */
  threadId: string | null;
  /** When the session fixed it. */
  at: number;
}

/** What a pull request needs before it can merge: the first thing that blocks it. */
export interface MergeStatus {
  kind:
    | 'merged'
    | 'closed'
    | 'draft'
    | 'conflicts'
    | 'changes_requested'
    | 'failed_check'
    | 'needs_approval'
    | 'checks_running'
    | 'ready';
  /** The text that the app shows, such as "Needs 1 approval". */
  text: string;
}

/** True for the main issue or pull request page, excluding links to files and comments. */
export function isGitItemUrl(url: string) {
  return /\/(?:pull|issues|merge_requests)\/\d+\/?$/.test(url);
}

/** A pull request or an issue on a code host that a session works on. */
export interface HostItem {
  /** One key per item, such as "github:acme/widgets#5". */
  key: string;
  url: string;
  /** The title belongs to this session tree's link, which can point to a specific comment. */
  registration?: { url: string; title: string };
  /** The id of its code host, such as "github". */
  host: string;
  /** The name of its code host that people read, such as "GitHub". */
  hostName: string;
  /** "owner/repo", as its link writes it. */
  repo: string;
  number: number;
  kind: 'pr' | 'issue';
  /** Empty before the first read. */
  title: string;
  /**
   * The session that owns it: the newest session that registered it or found it as the
   * pull request of its worktree. For an issue that only a pull request names, the owner
   * of that pull request.
   */
  ownerSessionId: string;
  /** The sessions of the asked tree that list it. */
  sessionIds: string[];
  /** True when it is listed only because a pull request of the session names it. */
  linkedOnly: boolean;
  /** When the daemon last read it, or null before the first read. */
  fetchedAt: number | null;
  /** Why the last read of this item failed, or null. */
  error: string | null;
  /** Set for a pull request after its first read. */
  pullRequest: PullRequestDetail | null;
  /** Status badges for tracked pull requests, including those of child sessions. */
  pullRequestStatus?: PullRequestStatus | null;
  /** Set for an issue after its first read. */
  issue: IssueDetail | null;
  /** What waits for the owner, oldest first. Always empty for a linked item. */
  waiting: WaitingEntry[];
  /**
   * The open discussions in which a session owes the owner an answer, oldest first. They do
   * not wait for the owner. An older daemon leaves it out.
   */
  withAgent?: AgentWaitingEntry[];
  /** What the session fixed on its own and the owner has not reviewed, oldest first. */
  autoFixed: AutoFixedEntry[];
  /** Set for a pull request after its first read. */
  mergeStatus: MergeStatus | null;
}

/** How the daemon reaches a code host. */
export interface HostState {
  host: string;
  hostName: string;
  /** Why the daemon cannot read the host, such as a missing login, or null. */
  error: string | null;
  /** The host limits the request rate until this time, or null. */
  rateLimitedUntil: number | null;
  /** When a read of the host last worked, or null. */
  readAt: number | null;
}

/** The pull requests and issues of a session and its child sessions. */
export interface GitView {
  items: HostItem[];
  hosts: HostState[];
  /**
   * The threads that carry the owner's questions and fix requests on these items, one per
   * review thread or entry, with the session's answers. Their `host.prUrl` is the item's url.
   */
  threads: Thread[];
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
  /** A summary has empty hunks. Pass this version to changes.patch to read them. */
  patchVersion?: string;
  /** A symlink's patch version does not cover the target that files.read returns. */
  symlink?: boolean;
  path: string;
  oldPath: string | null;
  status: FileStatus;
  binary: boolean;
  /** The diff is too large to show, so `hunks` is empty. Both counts are 0 when the daemon did not count the lines. */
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
  /** The list of folders came without files: `diff`, `changes`, `base` and `baseRef` are empty. */
  filesPending?: boolean;
  /** The root of another folder, whose branch has every commit of this one. Only in a list of folders. */
  containedIn?: string;
  /** Roles, coverage and the landed group may change when the background checks finish. */
  detailsPending?: boolean;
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
   * none or pull request polling is off; missing from an older daemon.
   */
  pullRequest?: {
    number: number;
    url: string;
    state: PullRequestStatus['state'];
    /** Missing from an older daemon and in a review session. */
    title?: string;
  } | null;
}

/** A file in a folder of a session: the folder's root, as the Changes view lists it, and the path in it. */
export interface FileLocation {
  root: string;
  path: string;
  /** Set when no folder of the session holds the file. `root` is then the folder of the file. */
  outside?: true;
}

export interface ChangesView {
  sessionId: string;
  workspaces: Workspace[];
  threads: Thread[];
}

/** `host`: a comment on the code host. An older daemon sends `github` for it. */
export type MessageAuthor = 'you' | 'agent' | 'host';

export interface Message {
  id: number;
  threadId: number;
  author: MessageAuthor;
  authorName: string;
  body: string;
  at: number;
  /** The owner's message is posted on the code host too. */
  postedToHost: boolean;
  /** The code host's ID for the mirrored comment, when available. */
  hostId?: string;
  /** The host message that a question, auto-fix note or agent reply refers to. */
  quoteId?: number;
  /** The owner request this reply answers when message IDs alone cannot establish the order. */
  requestId?: number;
  privateReplyPending?: boolean;
  /** The reply came from the agent's transcript, not from reply_to_comment. */
  fromTranscript: boolean;
}

/** A delayed delivery receipt can put the newest request before a reply to earlier work. */
export function lastPublicMessage({ messages, host }: Thread) {
  const request = messages.findLast(
    (m) => m.author === 'you' && m.privateReplyPending === undefined,
  );
  return (
    messages.findLast((m) => {
      if (m.author !== 'agent' || m.privateReplyPending !== undefined) return false;
      if (!request) return true;
      if (m.requestId !== undefined) return m.requestId === request.id;
      return m.id > request.id || (!host && !m.fromTranscript && m.at > request.at);
    }) ?? request
  );
}

/**
 * A review thread on a code host that a sessionhub thread mirrors, or an entry of a pull
 * request or issue that the owner asked the session about from the Git tab.
 */
export interface HostThreadRef {
  /** The id of the code host, such as `github`. */
  host: string;
  /** The name of the code host that people read, such as "GitHub". */
  hostName: string;
  /** The pull request, or the issue of an `entry`. */
  prUrl: string;
  /** The id of the review thread, or of the `entry`. */
  threadId: string;
  outdated: boolean;
  /**
   * Set when the thread carries a comment, a review text or the merge conflicts of `prUrl`,
   * not a review thread on code. The Changes tab does not show such a thread.
   */
  entry?: 'comment' | 'review' | 'conflict';
}

/** What a private discussion of a review session is about. */
export type ThreadAbout =
  /** The review comment `id` of the session. */
  | { kind: 'comment'; id: number }
  /** The overall comment of the review in progress. */
  | { kind: 'overall' }
  /** The `ReviewPoint` with this `id`. */
  | { kind: 'point'; id: string }
  /** The review, the thread or the comment `id` on the code host. */
  | { kind: 'hostReview' | 'hostThread' | 'hostComment'; id: string };

export interface Thread {
  id: number;
  sessionId: string;
  root: string;
  path: string;
  /** Null for a comment on the whole file. */
  fromLine: number | null;
  toLine: number | null;
  resolved: boolean;
  /** Set when the thread mirrors a review thread on a code host. */
  host: HostThreadRef | null;
  /**
   * The owner sent it to fix from the Git tab: the daemon posts the session's reply on the
   * code host, and resolves it there when the session resolves it.
   */
  fix: boolean;
  createdAt: number;
  messages: Message[];
  /**
   * Set on a review thread of a code host in a Changes view: true when a reply now would be the
   * first one that the session it goes to gets. That reply carries the reviewer's comment
   * and can be empty.
   */
  firstReply?: boolean;
  askedAt?: number;
  /**
   * True for a private thread of a review session whose lines no longer match the code at the
   * pinned head. Its lines are those of an earlier head.
   */
  outdated?: boolean;
  /** Set on a discussion of a review session about a comment. The comment then has the lines. */
  about?: ThreadAbout;
  /** When the agent last updated the comment that the discussion is about. */
  appliedAt?: number;
}

export interface LauncherEntry {
  path: string;
  name: string;
  kind: 'repo' | 'pinned' | 'folder';
  detail: string;
}

/** A folder that setup lists, with what the launcher finds in it. */
export interface SetupFolder {
  /** As in `roots` of the configuration, or with ~ for a suggestion. */
  path: string;
  /** False for a common folder that the launcher does not search yet. */
  configured: boolean;
  exists: boolean;
  repositories: number;
  /** Those of `repositories` that no folder before this one in the list holds. */
  added: number;
}

/** Whether sessionhub can read GitHub through the gh command line tool. */
export interface GithubReady {
  state: 'ready' | 'missing' | 'signed_out' | 'unreachable';
  /** The login of the user when ready, else why not. */
  detail: string;
}

/** A repository in the Repositories settings tab. */
export interface RepositoryRow {
  /** The folder name of the main checkout. */
  name: string;
  /** The real path of the main checkout, the key of its entry in `worktrees.repositories`. */
  path: string;
  /** The parent folder for display, with ~ for home. Older daemons omit it. */
  parentLabel?: string;
  /**
   * False for a repository that the launcher's scan does not find, and that is in the list
   * only because it has an entry in the configuration.
   */
  found: boolean;
  /** Local means Git reported no remotes. Absent when the check was unavailable. */
  provider?: 'github' | 'gitlab' | 'bitbucket' | 'other' | 'local';
}

export interface RestartStatus {
  safe: boolean;
  midTurn: Session[];
  /** Idle sessions whose agent still runs commands that it started. Missing from an older daemon. */
  background?: Session[];
  live: Session[];
  needsReopen: Session[];
}

export function integrationConfigured(status: InstallStatus): boolean {
  return (
    !status.problem &&
    status.hooks &&
    status.mcp &&
    (status.skills ?? (status.agent === undefined || status.agent === 'claude'))
  );
}

export function geminiSignInHint(status: InstallStatus): string | undefined {
  if (status.agent !== 'gemini') return;
  const command = status.loginCommand ?? 'agy';
  if (status.available === false)
    return status.loginCommand
      ? `Antigravity CLI is unavailable at ${command}.`
      : 'Antigravity CLI (agy) is not on your PATH.';
  const home = status.loginHome;
  const where = home ? ` in a shell with ${home.variable} set to “${home.path}”` : '';
  if (status.auth === 'signed-out') return `Run ${command} login${where} to sign in to Google.`;
  if (status.auth === 'unknown')
    return `Google sign-in status is unknown. Run ${command} login --status${where} to check.`;
  if (status.auth === 'signed-in') return 'Signed in to Google.';
}

export interface InstallStatus {
  managed?: boolean;
  available?: boolean;
  agent?: 'claude' | 'codex' | 'gemini';
  auth?: 'signed-in' | 'signed-out' | 'unknown';
  loginCommand?: string;
  loginHome?: { variable: 'HOME' | 'USERPROFILE'; path: string };
  skills?: boolean;
  problem?: string;
  configDir: string;
  hooks: boolean;
  mcp: boolean;
}

/** The pull request that a review session reviews, as the sidebar shows it. */
export interface SessionReview {
  /** "owner/repo". */
  slug: string;
  number: number;
  title: string;
  author: string;
  /** How the pull request ended. Absent while it is open. */
  ended?: 'merged' | 'closed';
  /**
   * Whose turn it is in a review that sessionhub follows. Absent while the session needs the
   * owner, and before the first review.
   */
  turn?: ReviewTurn;
}

/**
 * `agent` checks a change. `stopped` needs a restart for that check. `author` must act.
 * `verifying` waits for the target, `discussion` for fresh feedback. `approved` ends the wait.
 */
export type ReviewTurn = 'agent' | 'stopped' | 'author' | 'approved' | 'verifying' | 'discussion';

/**
 * Where a comment of a review is: `proposed` waits for the owner to accept it, `draft` goes out
 * with the next Submit, and `submitted` went out in a GitHub review.
 */
export type ReviewCommentState = 'proposed' | 'draft' | 'rejected' | 'submitted';
/** Who wrote a comment of a review: the owner, an answer of the review session, or its proposal. */
export type ReviewCommentOrigin = 'you' | 'answer' | 'agent';

/** A line comment of a review, before or after it went out. */
export interface ReviewComment {
  id: number;
  path: string;
  /** The first line of a range, or null for a comment on the one line `toLine`. */
  fromLine: number | null;
  /**
   * Lines are on the new side of the file at the pinned head, from 1. Null only for a reply to a
   * host thread that has no current line.
   */
  toLine: number | null;
  /** The id of a host thread that the comment answers; its path and lines then copy the thread's. */
  replyTo: string | null;
  /** Markdown source. */
  body: string;
  /** The text from before the agent updated the comment after a discussion. */
  previous?: string | null;
  origin: ReviewCommentOrigin;
  state: ReviewCommentState;
  /** True when a push changed or removed its lines. Submit does not send it. */
  outdated: boolean;
  createdAt: number;
  updatedAt: number;
}

/** The pull request of a review, as the review view shows it. */
export interface ReviewPullRequest {
  /** "owner/repo". */
  slug: string;
  number: number;
  url: string;
  title: string;
  author: string;
  baseRefName: string;
  headRefName: string;
  state: PullRequestStatus['state'];
  /** True when the owner wrote the pull request. GitHub then takes only a Comment review. */
  isOwn: boolean;
}

/** What the review view of a review session shows. */
export interface ReviewView {
  sessionId: string;
  pullRequest: ReviewPullRequest;
  /** The pinned head commit. */
  head: string;
  /** The merge base of the pinned head and the base branch. */
  base: string;
  /**
   * The commit the owner last reviewed on GitHub or in sessionhub, or null before the first
   * review. Replies alone do not count.
   */
  reviewedHead: string | null;
  /** While the daemon verifies the target, only replies to existing threads can go out. */
  verifyingTarget?: true;
  /** The owner can finish this review without sending anything to the host. */
  canFinishSelfReview?: true;
  /** Return this with Finish self-review so new feedback requires another look. */
  selfReviewFeedback?: string;
  /**
   * The files that the pull request itself changed since `reviewedHead`, without what a merge of
   * the base branch brought. Null without an earlier review, or when its commit is gone.
   */
  changedSinceReview: string[] | null;
  /** Its root is the review worktree, and its files are the diff between `base` and `head`. */
  workspace: Workspace;
  /** The private threads of the review session. */
  threads: Thread[];
  hostThreads: HostReviewThread[];
  /**
   * Every comment of the review. A rejected one stays until the next Submit, so that `undo` can
   * restore it.
   */
  comments: ReviewComment[];
  /** True once the owner asked the review session to propose comments. */
  proposedOnce: boolean;
  /** True when the owner has a review on GitHub that is not submitted. Submit then fails. */
  pendingReview: boolean;
  /**
   * The overall text and verdict that the review session proposes for the next Submit. Null when
   * the pinned diff is not the diff that the proposal reviewed.
   */
  proposedReview?: ProposedReview | null;
  /**
   * The overall comment that the owner wrote or changed. A push does not remove it. A
   * `proposedReview` beside it is a newer proposal, which does not replace it. Null when the owner
   * wrote none: the `proposedReview` is then the overall comment. An empty body means that the
   * owner removed the text: the `proposedReview` does not take its place. An older daemon leaves
   * it out, and cannot store one.
   */
  overall?: ReviewOverall | null;
  /** True when the daemon keeps discussions about comments. An older daemon leaves it out. */
  discussions?: true;
  /**
   * True when the daemon takes `reviews.discard`, and `undecided` in `reviews.submit`. An older
   * daemon leaves it out.
   */
  discards?: true;
  /** True when the daemon takes `settle` in `reviews.reply`. An older daemon leaves it out. */
  settlesReplies?: true;
  /**
   * True when the daemon can save a changed proposal and leave it a proposal, with `proposed` in
   * `reviews.updateComment` and `reviews.setOverall`. An older daemon leaves it out, and puts the
   * text into the review.
   */
  savesSuggestions?: true;
  /** The newest request for comments of the review session, or null when none is open or answered. */
  suggestions: SuggestionRequest | null;
  /** The pull request on the code host, outside its files. An older daemon leaves it out. */
  host?: ReviewHostData;
  /**
   * The ids of the comments and reviews on the code host that are new to the owner, until
   * `reviews.markSeen`. An older daemon leaves it out.
   */
  newComments?: string[];
  /** The version of each new comment by id, for `reviews.markSeen`. Older daemons omit it. */
  newCommentVersions?: Record<string, string>;
  /** The concerns of the owner in all their sent reviews. An older daemon leaves it out. */
  concerns?: ReviewConcern[];
  /** The points of the owner's comments, also a removed one. An older daemon leaves it out. */
  points?: ReviewPoint[];
  /**
   * The ids of the owner's comments on the whole pull request that the agent did not go through
   * yet. An older daemon leaves it out.
   */
  unreadComments?: string[];
  /**
   * What the owner must do about the pull request after a change. Null while nothing is left to
   * do, and before the author is done. A daemon before 0.13 omits it.
   */
  advice?: ReviewAdvice | null;
  /** The approval that sessionhub can send. An older daemon leaves it out. */
  approval?: ReviewApproval;
  /** Absent from an older daemon. */
  reminder?: ReviewReminder;
  /** The comments that tell the author what is open. An older daemon leaves it out. */
  update?: ReviewUpdate;
}

/**
 * What sessionhub can do on the host on its own in a review: nothing with `ask`, and approve and
 * resolve settled threads from the owner's first review on with `after_review`. With
 * `without_review` it can also approve before that. With `autoreview` it also posts the comments
 * of the agent, which nobody reads first.
 */
export type ReviewPermission = 'ask' | 'after_review' | 'without_review' | 'autoreview';

/** The first thing that an approval by sessionhub waits on. */
export type ApprovalWait =
  /** The owner wrote the pull request. */
  | 'own'
  | 'ended'
  /** An approval of the owner counts already. */
  | 'approved'
  | 'verifying'
  | 'discussion'
  | 'confirming'
  /** The owner did not submit a review. */
  | 'review'
  | 'draft'
  /** A concern is not settled. */
  | 'concerns'
  /** The agent has to look at a change. */
  | 'agent'
  /** The same, while the agent does not run. */
  | 'stopped'
  | 'author'
  /** The agent asks the owner something. */
  | 'decision'
  /** The owner has to review a change. */
  | 'review_again'
  /** The owner has comments that are not sent, or suggestions to decide. */
  | 'unfinished'
  /** The owner has a review on the host that is not submitted. */
  | 'pending'
  /** The host refused the approval. */
  | 'failed'
  | 'permission';

export interface ReviewApproval {
  permission: ReviewPermission;
  /** Whether the choice of Submit to approve later starts turned on. */
  onSubmit: boolean;
  /** Null while nothing holds the approval back. */
  waitsOn: ApprovalWait | null;
  /** The approvals that sessionhub sent, oldest first. */
  sent: SentApproval[];
}

/** An approval that sessionhub sent for the owner. */
export interface SentApproval {
  /** Its id in `ReviewHostData.sentReviews`. */
  reviewId: string;
  /** Why the agent found nothing left. Only the owner sees it. */
  reason: string;
}

/** The reminders of open concerns to an author who requests a review of the owner too early. */
export interface ReviewReminder {
  on: boolean;
  /** Whether the choice of Submit to remind the author starts turned on. */
  onSubmit: boolean;
  /** The ids in `ReviewHostData.sentReviews` of the reminders that sessionhub sent, oldest first. */
  sent: string[];
}

/** The updates for the author about the open concerns, and the draft of the next one. */
export interface ReviewUpdate {
  draft: {
    /** `asked` until the agent wrote it. */
    state: 'asked' | 'ready';
    /** When the owner asked for it. It names the draft. */
    at: number;
    /** Markdown. Empty in a draft that is ready when nothing is left for the author. */
    body: string;
    /** The line about what waits for the owner, which the update can end with, or null. */
    decisions: string | null;
    /** True when something happened since the owner asked for it. */
    outdated: boolean;
  } | null;
  /** True when the author acted on some concerns since the last one, and not on others. */
  suggested: boolean;
  /** The ids in `ReviewHostData.comments` of the ones that went out. */
  sent: string[];
}

/** Whose turn a concern is: the owner, the author of the pull request, or nobody any more. */
export type ConcernGroup = 'needs_you' | 'waiting' | 'settled';

/** Something that the owner asked for in a review, which the author must act on or answer. */
export interface ReviewConcern {
  /** The id of the host thread that holds it, or of the `ReviewPoint`. */
  id: string;
  kind: 'thread' | 'point';
  group: ConcernGroup;
  /** True while the agent has to look at it again. Until then, it stays in its group. */
  checking?: boolean;
  /** What the agent found, in plain words. */
  note?: string;
  /** When the agent found it. */
  assessedAt?: number;
  /** Where the agent found the fix. */
  fix?: ConcernFix;
  /** A reply to the author that the agent suggests. Only the owner can send it. */
  suggestedReply?: string;
  /** Who settled it, for a settled concern. */
  settledBy?: 'you' | 'agent';
  /** The owner has to decide on it once the author is done. An older daemon leaves it out. */
  held?: true;
}

/** The commit of a fix, or its lines on the new side of the diff at the pinned head. */
export interface ConcernFix {
  commit?: string;
  path?: string;
  fromLine?: number;
  line?: number;
}

/** A request that the owner made in a comment on the whole pull request. */
export interface ReviewPoint {
  id: string;
  /** The comment, or the sent review, of the owner that it is from. */
  commentId: string;
  /** The request in one sentence. For a comment that the owner marked, the whole comment. */
  text: string;
  /** The words of the comment that ask for it. */
  quote: string;
  /** Who found it. */
  by: 'you' | 'agent';
  /** The owner said that it is no concern. */
  removed?: boolean;
  /** What the agent or the owner matched to it, oldest first. */
  since: PointMatch[];
}

/** A comment on the pull request, or a commit in it, that belongs to a point. */
export type PointMatch =
  { kind: 'comment'; id: string } | { kind: 'commit'; oid: string; subject: string; at: number };

/** What the agent of a review session says about the whole pull request after a change. */
export type ReviewOutcome = 'approve' | 'ask_owner' | 'review_again' | 'wait';

/** What the owner must do about the pull request, as its review session found. */
export interface ReviewAdvice {
  /** `finish_review` when only a review that the owner did not send holds the approval back. */
  outcome: Exclude<ReviewOutcome, 'wait'> | 'finish_review';
  /** In plain words. */
  reason: string;
  at: number;
}

/** An entry of the list in the Reviews tab. `id` is the id of a sent review. */
export type ReviewEntry = { kind: 'others' } | { kind: 'sent'; id: string };

/** Where a public reply of a review session goes. */
export type ReviewReplyTarget =
  | { kind: 'thread'; threadId: string }
  | { kind: 'comment'; commentId: string }
  /** The point `id`. The reply is a comment that quotes the words of the owner. */
  | { kind: 'point'; id: string }
  | { kind: 'pullRequest' };

interface ReviewTarget {
  name: string;
  mergeBase: string | null;
  tip?: string | null;
  /** When the host first reported this branch and tip, before fetching the commits. */
  observedAt?: number;
}

/** What the code host holds of a pull request under review, beside its threads. */
export interface ReviewHostData {
  /** The login of the owner, or null before a read gave it. */
  viewer: string | null;
  /** The latest head reported by the host. A closed PR can be pinned to an earlier commit. */
  headRefOid?: string;
  /** The target of the open PR. A null merge base still needs verification. */
  openTarget?: ReviewTarget;
  /** Approval needs a fresh discussion for this target after a concurrent write. */
  discussionPending?: true;
  /** The first target and first known head at closure. Approval requires a verified merge base. */
  baseAtClosure?: ReviewTarget & { head?: string | null };
  /** The first resolution seen for each thread while the pull request was closed. */
  threadResolutionsAtClosure?: Record<string, Pick<HostReviewThread, 'resolved' | 'resolvedBy'>>;
  /** The comments on the whole pull request, oldest first. */
  comments: HostComment[];
  /** The reviews of other people that have a text, oldest first. */
  reviews: HostReview[];
  /** IDs of owner reviews, approvals and change requests in host order, even without text. */
  verdictOrder?: string[];
  /** Other reviewers' verdicts without a body, for detecting changes during self-review. */
  textlessVerdicts?: (Pick<HostReview, 'id' | 'state'> & {
    author?: HostUser;
    submittedAt?: number;
  })[];
  /** The submitted reviews of the owner, oldest first, as `PullRequestDetail.viewerReviews`. */
  sentReviews: HostReview[];
  /** The last approval listed by the host. A local submission also appears in `sentReviews`. */
  confirmedApprovalId?: string;
  /** The open request for a review of the owner, as `PullRequestDetail.viewerReviewRequest`. */
  reviewRequest?: { by: string | null; at: number } | null;
  /** When a draft last became ready for review, or null for never. */
  readyAt?: number | null;
  /** When it merged or closed, as `PullRequestDetail.closedAt`. */
  closedAt?: number | null;
  /** True while an approval of an earlier commit does not count, because of the last push. */
  headNeedsApproval?: boolean;
  changesRequested?: true;
}

/** The overall comment of a review in progress, as the owner keeps it. */
export interface ReviewOverall {
  /** Markdown. */
  body: string;
  /** The text from before the agent updated it after a discussion, with its author. */
  previous?: { body: string; by: 'you' | 'agent' };
  /**
   * True while the text is a proposal that the owner discussed or changed, and did not decide on.
   * It does not go out before the owner adds it to the review.
   */
  proposed?: true;
  /** The verdict that the review session proposed with the text, or null. */
  event: ReviewEvent | null;
  /** Who wrote the text as it is now. */
  by: 'you' | 'agent';
  at: number;
  /** The pinned head when the text was last written. */
  head: string;
  /** The pinned merge base when the text was last written. */
  base: string;
  baseRefName?: string;
}

/** A request of the owner for comments of the review session. */
export interface SuggestionRequest {
  /** `asked` until the turn of the agent that reads the pull request ends. */
  state: 'asked' | 'done';
  at: number;
  /** The comments that the review session proposed since the request, with the overall one. */
  found: number;
}

/** The overall text and verdict of a review, as the review session proposes them. */
export interface ProposedReview {
  /** Markdown. */
  body: string;
  event: ReviewEvent;
  at: number;
  /** The commit that the review session reviewed. */
  head: string;
  /** The base of the diff that the review session reviewed. */
  base: string;
  baseRefName?: string;
}

/** A pull request that the owner can start a review of. */
export interface ReviewCandidate {
  /** "owner/repo". */
  slug: string;
  number: number;
  url: string;
  title: string;
  author: string;
  headRefName: string;
  baseRefName: string;
  /** Always open or a draft, but for one that a link names. */
  state: PullRequestStatus['state'];
  /** True when someone asked the owner to review it. */
  reviewRequested: boolean;
  /** True when the owner wrote the pull request. Missing in older daemons. */
  isOwn?: boolean;
  /** The real path of the main checkout of its repository, or null when it is not on this machine. */
  repoPath: string | null;
}

/** The pull requests that ask the owner for a review. */
export interface RequestedReviews {
  pullRequests: ReviewCandidate[];
  /**
   * Why the code host left some out, such as an organization that the login has no access to.
   * Null when it gave all of them.
   */
  incomplete: string | null;
}

/** A repository on this machine whose pull requests the owner can review. */
export interface ReviewRepository {
  /** "owner/repo", as its `origin` names it. The code host can have a newer name for it. */
  slug: string;
  name: string;
  /** The real path of its main checkout. */
  path: string;
}

/** The verdict of a GitHub review: Approve, Request changes or Comment. */
export type ReviewEvent = 'approve' | 'request_changes' | 'comment';
