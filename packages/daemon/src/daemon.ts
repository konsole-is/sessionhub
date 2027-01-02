import { reviewRequest } from './agents/design-tools.ts';
import { isUtf8 } from 'node:buffer';
import { realPathOrSame } from './fs/folders.ts';
import { installGitHooks } from './worktrees/hooks.ts';
import {
  accessSync,
  constants,
  existsSync,
  readFileSync,
  statSync,
  unwatchFile,
  watchFile,
} from 'node:fs';
import { readRegularFile, readRegularFileAsync } from './fs/regular-file.ts';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type {
  Config,
  HookAnswer,
  HookEventParams,
  McpCallParams,
  Overview,
  ParamsOf,
  Session,
} from '@sessionhub/protocol';
import {
  applyConfigChanges,
  availableAgents,
  type CliCommand,
  type Paths,
} from '@sessionhub/protocol/node';
import { windowsPathEntries, windowsSearchPath } from '@sessionhub/protocol/windows';
import { closeOwnFolders } from './private-dir.ts';
import {
  agyCommand,
  isAgyExecutableName,
  claudeCommand,
  configSchema,
  FEATURES,
  RpcError,
  VERSION,
  type InstallStatus,
} from '@sessionhub/protocol';
import { KEPT_THEME, saveTheme } from '@sessionhub/protocol/themes';
import { DrawingStore } from './themes/drawings.ts';
import { ThemeProposals } from './themes/theme-proposals.ts';
import {
  ClaudeAdapter,
  collectTranscriptReplies,
  cancelGeminiReply,
  recoverGeminiReplies,
} from './agents/claude-adapter.ts';
import { geminiHome } from './agents/gemini-command.ts';
import { injectGeminiInstructions } from './agents/gemini-adapter.ts';
import { inboxOf } from './agents/inbox-of.ts';
import { listAgentModels } from './agents/agent-models.ts';
import { HostedMcp } from './agents/hosted-mcp.ts';
import { McpTools } from './agents/mcp-tools.ts';
import { resolveOverviewLinks } from './agents/phase-links.ts';
import { END_TURN_CHOICES, TurnReports } from './agents/turn-reports.ts';
import { lastAssistantMessage } from './agents/transcript.ts';
import { ChangesService } from './changes/changes-service.ts';
import { expandHome, literalFolder, loadConfig, nativeShellPath, saveConfig } from './config.ts';
import { fetchBranch } from './git/git.ts';
import { GithubHost } from './hosts/github/github-host.ts';
import { githubReady } from './hosts/github/github-ready.ts';
import { HostRegistry } from './hosts/registry.ts';
import { loadIdentity } from './projects/identity.ts';
import { ChangeNotes } from './projects/change-notes.ts';
import { ProjectService } from './projects/project-service.ts';
import { Autopilot } from './projects/autopilot.ts';
import { ReviewService } from './review/review-service.ts';
import type { AutomaticReviewDeps } from './review-sessions/automatic-review.ts';
import { isReviewSession } from './review-sessions/is-review-session.ts';
import { ReviewApprover } from './review-sessions/review-approver.ts';
import { ReviewFollower } from './review-sessions/review-follower.ts';
import { ReviewPoller } from './review-sessions/review-poller.ts';
import { ReviewReminder } from './review-sessions/review-reminder.ts';
import { RoundSender } from './review-sessions/round-sender.ts';
import {
  ReviewSessionService,
  ReviewTargetChanged,
} from './review-sessions/review-session-service.ts';
import { WorktreeService } from './worktrees/worktree-service.ts';
import { MainCheckoutWatch, type MainCheckoutState } from './worktrees/main-checkout-watch.ts';
import {
  codexStatus,
  installCodex,
  managedCodexHomes,
  uninstallCodex,
} from './install/codex-install.ts';
import {
  geminiAvailability,
  geminiInstallKey,
  geminiSearchPath,
  geminiSetup,
} from './install/gemini-install.ts';
import { install, installStatus, uninstall } from './install/claude-install.ts';
import { Launcher } from './launcher/launcher.ts';
import { setupFolders } from './launcher/setup-folders.ts';
import {
  changesChanged,
  gitChanged,
  Notifier,
  overviewChanged,
  reviewedChanged,
} from './notifier.ts';
import { readProcesses, type ProcessRow } from './pty/background-commands.ts';
import { TerminalHost } from './pty/terminal-host.ts';
import type { Handlers } from './server/socket-server.ts';
import { SocketServer } from './server/socket-server.ts';
import { launchEditor } from './sessions/editor.ts';
import { publicSession, SessionService } from './sessions/session-service.ts';
import { Alerts } from './review/alerts.ts';
import { AutoFix, takesAutoFix } from './review/auto-fix.ts';
import { CiSender } from './review/ci-sender.ts';
import { ThreadService } from './sessions/thread-service.ts';
import { hookEventSchema } from './hook-event.ts';
import { drainSpool } from './spool.ts';
import { openDatabase } from './store/db.ts';
import { Store, type SessionRecord } from './store/store.ts';

async function processesByPid(): Promise<Map<number, ProcessRow>> {
  return new Map((await readProcesses()).map((row) => [row.pid, row]));
}

/** How often the daemon reads hook events that hooks spooled while it was busy. */
const SPOOL_DRAIN_MS = 30_000;
/** How often the daemon looks for agents that did not report after their start. */
const START_CHECK_MS = 10_000;
/** How often to look for permission requests that the owner answered in the terminal. */
const ANSWER_CHECK_MS = 1000;
/** The number of hook event ids that the daemon remembers. */
const HANDLED_HOOKS_KEPT = 1000;

/**
 * How long the reminder at the end of a turn may take. The hook waits STOP_ANSWER_MS for
 * the answer, so a slow git must give up before the hook does.
 */
const REMINDER_TIMEOUT_MS = 1800;

/**
 * How long after its arrival the first hook event of a session can wait for the first snapshot
 * of its main checkout. The start of a session in a new worktree waits as long. It must stay
 * below HOOK_ANSWER_MS of the CLI hook, which gives up on the answer of an event other than Stop.
 */
export const FIRST_SNAPSHOT_WAIT_MS = 1200;

export interface DaemonOptions {
  paths: Paths;
  env?: NodeJS.ProcessEnv;
  /** The code hosts to reach. Without it, GitHub through gh, or none when `pollHosts` is false. */
  hosts?: HostRegistry;
  /** The command that runs the sessionhub CLI, written into Claude's hooks. */
  cliCommand?: CliCommand;
  /** Starts the poll of the code hosts. Tests turn it off. */
  pollHosts?: boolean;
  /** How often the daemon reads the spool while it runs. Tests make it short. */
  spoolDrainMs?: number;
  /** Lists the current folder of each process, or rejects. Tests replace it. */
  processFolders?: () => Promise<string[]>;
  /** Reads the main checkout of a session in a linked worktree. Tests make it slow. */
  readMainCheckout?: (main: string) => Promise<MainCheckoutState>;
  /** How long the reminder at the end of a turn may take. Tests on a busy computer raise it. */
  reminderTimeoutMs?: number;
}

function isExecutable(file: string) {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/** Builds every service of the daemon and serves them on the socket. */
export class Daemon {
  readonly store: Store;
  readonly host = new TerminalHost();
  readonly notifier = new Notifier();
  readonly sessions: SessionService;
  readonly threads: ThreadService;
  private readonly autoFix: AutoFix;
  private readonly ciSender: CiSender;
  private readonly alerts: Alerts;
  private prompts: Map<string, Set<string>> | undefined;
  readonly changes: ChangesService;
  readonly reviews: ReviewService;
  readonly reviewSessions: ReviewSessionService;
  readonly reviewFollower: ReviewFollower;
  readonly reviewPoller: ReviewPoller;
  readonly reviewApprover: ReviewApprover;
  readonly reviewReminder: ReviewReminder;
  readonly roundSender: RoundSender;
  readonly projects: ProjectService;
  private readonly changeNotes: ChangeNotes;
  private readonly autopilot: Autopilot;
  readonly worktrees: WorktreeService;
  readonly mcp: McpTools;
  private readonly hostedMcp = new HostedMcp(
    (token) => this.sessions.mcpSession(token),
    (params) => this.callMcp(params),
  );
  readonly claude: ClaudeAdapter;
  private readonly turns: TurnReports;
  private readonly checkoutWatch: MainCheckoutWatch;
  readonly launcher: Launcher;
  private readonly server: SocketServer;
  private readonly themes: ThemeProposals;
  private readonly paths: Paths;
  private readonly env: NodeJS.ProcessEnv;
  private readonly cliCommand: CliCommand;
  private readonly geminiCallback: CliCommand;
  private readonly pollHosts: boolean;
  private readonly spoolDrainMs: number;
  private readonly reminderTimeoutMs: number;
  private config: Config;
  private stopping: Promise<void> | null = null;
  private readonly finishingSelfReviews = new Set<Promise<null>>();
  private startedAt = -Infinity;
  /** The reopen of the sessions that the last stop cut off. */
  private resuming: Promise<void> = Promise.resolve();
  private spoolTimer: NodeJS.Timeout | null = null;
  private drainingSpool = false;
  private startTimer: NodeJS.Timeout | null = null;
  private answerTimer: NodeJS.Timeout | null = null;
  private readonly pendingStops = new Map<string, HookEventParams>();
  private readonly pendingGeminiReplies = new Map<
    string,
    | {
        version: string;
        idle: boolean;
        identity: string;
        size: number;
        tail: Buffer;
        idleSize: number;
      }
    | undefined
  >();
  private readonly toolTurns = new Map<string, { id?: string; tools: Set<string> }>();
  /** Ids of recent hook events, oldest first. */
  private readonly handledHooks = new Set<string>();
  private markStopped: () => void = () => {};
  /** Resolves once the daemon has stopped, also when a client asked it to stop. */
  readonly stopped = new Promise<void>((resolve) => (this.markStopped = resolve));
  private readonly onConfigFileChange = () => this.reloadConfig();

  constructor(options: DaemonOptions) {
    this.paths = options.paths;
    this.env = options.env ?? process.env;
    this.cliCommand = options.cliCommand ?? { command: 'sessionhub', args: [] };
    this.geminiCallback = {
      ...this.cliCommand,
      env: {
        ...this.cliCommand.env,
        SESSIONHUB_RUNTIME_DIR: this.paths.runtimeDir,
        SESSIONHUB_CONFIG_DIR: this.paths.configDir,
        SESSIONHUB_STATE_DIR: this.paths.stateDir,
      },
    };
    this.pollHosts = options.pollHosts ?? true;
    this.spoolDrainMs = options.spoolDrainMs ?? SPOOL_DRAIN_MS;
    this.reminderTimeoutMs = options.reminderTimeoutMs ?? REMINDER_TIMEOUT_MS;
    this.config = loadConfig(this.paths.config);
    const config = () => this.config;
    closeOwnFolders(this.paths, this.env);
    this.store = new Store(openDatabase(this.paths.database));
    const gitHooksDir = join(this.paths.stateDir, 'git-hooks');
    installGitHooks(gitHooksDir);
    this.sessions = new SessionService({
      codexReconnected: (id, threadId) => this.turns.restoreDependencyWait(id, threadId),
      confirmComment: (id, pending) => this.threads.confirmComment(id, pending),
      geminiCommentAccepted: (id) => this.recoverReplies(id),
      hasReadItem: (key) => this.reviews.hasReadItem(key),
      geminiNews: {
        current: (news) => this.reviews.currentNews(news),
        confirm: (news) => this.ciSender.confirmNews(news),
      },
      canRetryFeedback: (id, requests) => this.reviews.canRetryFeedback(id, requests),
      projectWakes: () => this.autopilot,
      mcpUrl: () => this.hostedMcp.url,
      recordPermissionAnswer: (session, allow) =>
        this.claude.recordPermissionAnswer(session, allow),
      store: this.store,
      host: this.host,
      notifier: this.notifier,
      config,
      env: this.env,
      gitHooksDir,
      seeMainCheckout: this.seeMainCheckout,
      ...(options.processFolders ? { processFolders: options.processFolders } : {}),
      forgetMainCheckout: (sessionId) => this.checkoutWatch.forget(sessionId),
      forgetFeedback: () => this.reviews.sessionArchived(),
      claimWorktrees: (session) => this.worktrees.claim(session),
      unpinReview: (sessionId) => this.reviewSessions.unpin(sessionId),
      isReviewWaitOver: (session) => this.reviewSessions.isOver(session),
      instructionsDir: join(this.paths.stateDir, 'agent-instructions'),
      shellStateDir: join(this.paths.runtimeDir, 'shells'),
      cliCommand: this.cliCommand,
      geminiCallback: this.geminiCallback,
    });
    this.projects = new ProjectService({
      prepareDecisionAnswer: (projectId, decision) => {
        const answer = this.turns.prepareDecisionAnswer(projectId, decision);
        if (!answer) return;
        const { id } = answer;
        const clearQuestion = this.sessions.gemini.prepareDecisionAnswer(id);
        return () => {
          answer.commit();
          clearQuestion?.();
          this.notifier.changed('sessions', id);
          this.sessions.statusChanged(id);
        };
      },
      store: this.store,
      identity: loadIdentity(this.store, this.paths.stateDir),
      stateDir: this.paths.stateDir,
      sessions: this.sessions,
      notify: (topic) => this.notifier.changed(topic),
      stepsLost: (sessionId) => this.reviewSessions.reviewChanged(sessionId, this.projects),
      alert: (alert) => {
        if (this.config.reviews.notifications.enabled)
          this.server.broadcast('project.alert', alert);
      },
    });
    this.changeNotes = new ChangeNotes({
      waitsForDependencies: (id) => this.turns.waitsForDependencies(id),
      store: this.store,
      projects: this.projects,
      sessions: this.sessions,
      notifier: this.notifier,
    });
    this.sessions.setProjects(this.projects);
    // The base branches that the poll fetches, one bare repository per code host repository.
    const mirrors = join(this.paths.stateDir, 'mirrors');
    const hosts = options.hosts ?? new HostRegistry(this.pollHosts ? [new GithubHost()] : []);
    this.reviews = new ReviewService({
      store: this.store,
      notifier: this.notifier,
      config,
      hosts,
      fetchBase: (root, branch, slug) => fetchBranch(root, branch, mirrors, slug),
      getsCiResults: (id) =>
        this.sessions.agentRunning(id) &&
        this.sessions.tracksTurns(id) &&
        (!this.sessions.gemini.ownsSession(id) || !!this.sessions.geminiDeliveryStatus(id)),
      // Without turn reports, nothing tells when the agent takes a message, so the owner must
      // see what waits.
      getsAutoFix: (id) =>
        this.sessions.tracksTurns(id) && takesAutoFix(this.store, this.sessions, id),
    });
    this.threads = new ThreadService({
      store: this.store,
      sessions: this.sessions,
      reviews: this.reviews,
      notifier: this.notifier,
      ownerAnswered: (sessionId, commentId) => this.turns.ownerAnswered(sessionId, commentId),
      holdBack: (id) => this.reviewSessions.holdBack(id),
    });
    this.autoFix = new AutoFix({
      store: this.store,
      reviews: this.reviews,
      threads: this.threads,
      sessions: this.sessions,
      notifier: this.notifier,
      config: () => this.config,
    });
    this.alerts = new Alerts({
      store: this.store,
      reviews: this.reviews,
      notifier: this.notifier,
      config: () => this.config,
      send: (alert) => this.server.broadcast('git.alert', alert),
    });
    this.worktrees = new WorktreeService({
      store: this.store,
      notifier: this.notifier,
      config,
      hosts: options.hosts ?? (this.pollHosts ? hosts : null),
      env: this.env,
      pollPullRequests: (sessionId) => void this.reviews.poll(true, sessionId),
      sessions: this.sessions,
      dropDone: (sessionId) => void this.turns.dropDone(sessionId),
      ...(options.processFolders ? { processFolders: options.processFolders } : {}),
    });
    this.changes = new ChangesService(
      this.store,
      (id) => this.sessions.agentRunning(id),
      mirrors,
      (session, ownOnly) => this.worktrees.claim(session, ownOnly),
    );
    const drawings = new DrawingStore(join(this.paths.stateDir, 'drawings'));
    // The text also names the drawings of a theme that this version cannot read.
    if (existsSync(this.paths.config)) drawings.keepOnly(readFileSync(this.paths.config, 'utf8'));
    this.themes = new ThemeProposals({
      drawings,
      settings: () => this.config.theme,
      keep: (theme) => {
        const settings = this.config.theme;
        const saved = settings.saved.some(({ id }) => id === theme.id);
        if (!saved && theme.id !== KEPT_THEME)
          throw new RpcError('The owner deleted the saved theme.', 'gone');
        this.setConfig({
          ...this.config,
          theme: saved
            ? saveTheme(settings, theme, { apply: true })
            : { ...settings, use: KEPT_THEME, kept: { ...theme } },
        });
      },
      send: (name, params) => this.server.broadcast(name, params),
    });
    this.mcp = new McpTools({
      themes: this.themes,
      storeProposals: (sessionId, rows, overall, points) =>
        this.reviewSessions.storeProposals(sessionId, rows, overall, points),
      updateDiscussed: (sessionId, threadId, readId, body) =>
        this.reviewSessions.updateDiscussed(sessionId, threadId, readId, body),
      writeUpdate: (sessionId, entries) => this.reviewSessions.writeUpdate(sessionId, entries),
      assessReview: (sessionId, input) => this.reviewFollower.assess(sessionId, input),
      reviewPhases: (sessionId, reported) => this.reviewSessions.phasesOf(sessionId, reported),
      store: this.store,
      sessions: this.sessions,
      threads: this.threads,
      changes: this.changes,
      notifier: this.notifier,
      projects: this.projects,
      dropDone: (sessionId) => this.turns.dropDone(sessionId),
      readsPullRequests: () => this.config.hosts.github.enabled,
      toldToOthers: (sessionId) => this.reviews.toldToOthers(sessionId),
      pullRequestStates: (sessionId) => this.reviews.pullRequestStates(sessionId),
    });
    this.turns = new TurnReports({
      store: this.store,
      roots: async (sessionId) => {
        const session = this.store.getSession(sessionId);
        if (!session) return [];
        const roots = await this.changes.roots(session);
        return roots
          .filter((ref) => ref.isGit && ref.sessionId === sessionId)
          .map((ref) => ref.root);
      },
      earlierWork: async (sessionId) => {
        const session = this.store.getSession(sessionId);
        return session ? this.changes.unexplainedWork(session) : new Map();
      },
      earlierWorkMs: options.reminderTimeoutMs,
      covered: (sessionId, root) =>
        new Set([
          // The explanations of child sessions count, as a child can work in this folder.
          ...[sessionId, ...this.store.descendantsOf(sessionId).map((child) => child.id)].flatMap(
            (id) =>
              this.store
                .explanationsOf(id, root)
                .flatMap((change) => change.files.map((file) => file.path)),
          ),
          ...this.store.testLinksOf(sessionId, root).map((link) => link.testPath),
        ]),
      linkedTests: (sessionId, root) =>
        new Set(this.store.testLinksOf(sessionId, root).map((link) => link.testPath)),
      readsOnly: (sessionId) => isReviewSession(this.store, sessionId),
      sharedDocuments: (sessionId) => this.projects.sharedDocuments(sessionId),
    });
    this.checkoutWatch = new MainCheckoutWatch({
      store: this.store,
      notifier: this.notifier,
      ...(options.readMainCheckout ? { readMainCheckout: options.readMainCheckout } : {}),
    });
    this.autopilot = new Autopilot({
      retryNotes: () => this.changeNotes.schedule(),
      sessions: this.sessions,
      projects: this.projects,
      store: this.store,
      notifier: this.notifier,
      turns: this.turns,
      config,
      pendingStop: (id) => this.pendingStops.has(id),
    });
    this.ciSender = new CiSender({
      store: this.store,
      reviews: this.reviews,
      sessions: this.sessions,
      notifier: this.notifier,
      config,
      hosts,
      autopilot: this.autopilot,
    });
    this.claude = new ClaudeAdapter({
      turns: this.turns,
      store: this.store,
      notifier: this.notifier,
      savedCopiesDir: this.paths.savedCopies,
      hasIndependentSlot: (origin) => this.sessions.hasIndependentSlot(origin),
      agentProcessRunning: (id) => this.sessions.agentProcessRunning(id),
      shutdown: (id, event) => {
        const reason = this.sessions.stopReason(id);
        if (reason) return reason;
        if (event.event !== 'SessionEnd') return undefined;
        if (this.sessions.hasFailedStop(id)) return 'failed';
        const scan = this.sessions.stopScan(id);
        if (!scan) return undefined;
        void scan
          .then((result) => {
            if (result !== 'skipped' || this.stopping) return;
            if (this.claude.handle(event, true)?.state === 'ended') {
              this.sessions.revokeMcp(id);
              this.projects.discussionEnded(id, true);
              this.pendingStops.delete(id);
              this.mcp.newTurn(id);
            }
          })
          .catch((error: Error) => {
            process.stderr.write(`could not apply SessionEnd for ${id}: ${error.message}\n`);
          });
        return 'scanning';
      },
      isCodex: (agent) => this.sessions.isCodex(agent),
      isGemini: (session) => this.sessions.isGeminiSession(session),
      agentShellPid: (id) => this.sessions.agentShellPid(id),
      inboxOf: (session, event, hook) => {
        const launch = this.sessions.launchOf(session.id);
        return launch && inboxOf(session, launch, event, hook, this.env);
      },
      setInbox: (id, inbox) => this.sessions.setInbox(id, inbox),
      startedAt: () => this.startedAt,
    });
    this.launcher = new Launcher(config);
    this.reviewSessions = new ReviewSessionService({
      store: this.store,
      sessions: this.sessions,
      notifier: this.notifier,
      hosts,
      repositories: () => this.launcher.repositories(),
      settings: () => config().reviews,
    });
    this.reviewFollower = new ReviewFollower({
      store: this.store,
      sessions: this.sessions,
      notifier: this.notifier,
      reviews: this.reviewSessions,
      config,
      alert: (alert) => this.server.broadcast('session.alert', alert),
    });
    const automatic: AutomaticReviewDeps = {
      store: this.store,
      notifier: this.notifier,
      reviews: this.reviewSessions,
      refresh: (sessionId) => this.reviewPoller.refresh(sessionId),
      announce: (sessionId) => this.reviewFollower.announce(sessionId),
    };
    this.roundSender = new RoundSender(automatic);
    this.reviewApprover = new ReviewApprover(automatic);
    this.reviewReminder = new ReviewReminder(automatic, () => this.config.reviews.follow.reminder);
    this.reviewPoller = new ReviewPoller({
      store: this.store,
      sessions: this.sessions,
      notifier: this.notifier,
      hosts,
      reviews: this.reviewSessions,
      follower: this.reviewFollower,
      senders: [this.roundSender, this.reviewApprover, this.reviewReminder],
      config,
    });
    this.server = new SocketServer(this.handlers());

    this.notifier.on('changed', (event) => {
      this.server.broadcast('changed', event);
      if (this.stopping) return;
      if (event.topic === 'sessions' && this.prompts) this.alertPrompts();
      if (
        event.topic === 'git' &&
        event.sessionId &&
        this.sessions.gemini.ownsSession(event.sessionId)
      )
        this.sessions.geminiMessages.wake(event.sessionId);
      if ((event.topic === 'reviews' || event.topic === 'terminals') && event.sessionId)
        this.reviewSessions.reviewChanged(event.sessionId, this.projects);
      if (event.topic === 'reviews' && event.sessionId) {
        void this.roundSender.run(event.sessionId);
        void this.reviewApprover.run(event.sessionId);
        void this.reviewReminder.run(event.sessionId);
      }
    });
    this.host.on('data', (terminalId, data, start, generation) =>
      this.server.sendToAttached(terminalId, 'terminal.data', {
        terminalId,
        data,
        start,
        generation,
      }),
    );
    this.host.on('exit', (terminalId, code, generation) =>
      this.server.sendToAttached(terminalId, 'terminal.exit', { terminalId, code, generation }),
    );
  }

  async start(): Promise<void> {
    // listen() fails when another daemon serves the socket. That daemon owns the
    // database, so nothing may write to it before this point.
    await this.server.listen(this.paths);
    await this.hostedMcp.listen();
    this.startedAt = Date.now();
    this.claude.restoreOutsidePrompts();
    for (const session of this.store.listSessions()) this.turns.restoreDecisionWait(session);
    await this.drainSpool(true);
    const interrupted = this.sessions.recoverAfterStart(
      (id) => !!this.turns.turnEnd(id)?.decisionQuestion,
    );
    for (const session of this.store.listSessions()) {
      if (session.review && session.state !== 'archived')
        this.reviewSessions.reviewChanged(session.id, this.projects);
      if (!session.needsReopen) continue;
      if (this.sessions.isCodexSession(session))
        collectTranscriptReplies(this.store, session, null, 'codex');
      else if (session.agent === 'gemini') this.recoverReplies(session.id);
    }
    this.alertPrompts();
    this.resuming = this.sessions.resumeAfterStart(interrupted);
    this.spoolTimer = setInterval(() => void this.drainSpool(), this.spoolDrainMs);
    this.spoolTimer.unref();
    this.startTimer = setInterval(
      () => void this.sessions.expireStarts(Date.now()),
      START_CHECK_MS,
    );
    this.startTimer.unref();
    this.answerTimer = setInterval(() => this.claude.checkAnsweredPermissions(), ANSWER_CHECK_MS);
    this.answerTimer.unref();
    this.projects.start();
    this.autopilot.start();
    this.changeNotes.start();
    if (this.pollHosts) {
      this.reviews.start();
      this.reviewPoller.start();
      this.autoFix.start();
      this.ciSender.start();
      this.alerts.start();
    }
    watchFile(this.paths.config, { interval: 1000 }, this.onConfigFileChange);
  }

  /** Remember existing prompts at startup and while alerts are off so they never replay. */
  private alertPrompts(): void {
    const previous = this.prompts;
    this.prompts = new Map();
    for (const session of [...this.store.sessionPrompts(), ...this.sessions.overdueStarts()]) {
      const { id, title, attention, attentionKind, attentionOptions } = session;
      if (this.pendingStops.has(id)) continue;
      // The tool prompts of a session whose new agent did not report are from its last agent.
      const prompts =
        attentionKind === 'startup'
          ? new Map<string, string | null>()
          : this.claude.pendingToolPrompts(id);
      if (!prompts.size) {
        const key = JSON.stringify([attentionKind, attention, attentionOptions]);
        prompts.set(key, attentionKind === 'permission' ? null : (attention ?? ''));
      }
      // A session can have a prompt and also an agent that did not report.
      this.prompts.set(id, new Set([...(this.prompts.get(id) ?? []), ...prompts.keys()]));
      if (!previous || !this.config.reviews.notifications.enabled) continue;
      const before = previous.get(id);
      for (const [key, preview] of prompts) {
        if (before?.has(key)) continue;
        this.server.broadcast('session.alert', {
          sessionId: id,
          title: `${title} needs you`,
          body:
            preview === null
              ? 'The agent needs permission.'
              : preview || 'Check the session terminal.',
          prompt: true,
        });
      }
    }
    if (!previous) return;
    for (const id of new Set([...previous.keys(), ...this.prompts.keys()])) {
      if (!isDeepStrictEqual(previous.get(id), this.prompts.get(id)))
        this.reviewSessions.reviewChanged(id, this.projects);
    }
  }

  /** Reads the configuration file again. A file that does not parse leaves the current configuration. */
  reloadConfig(): void {
    try {
      this.config = loadConfig(this.paths.config);
      this.launcher.invalidate();
      this.notifier.changed('sessions');
      this.notifier.changed('git');
    } catch (error) {
      process.stderr.write(`kept the previous configuration: ${(error as Error).message}\n`);
    }
  }

  /** Makes the choices of a Submit the ones that the next Submit starts with. */
  private keepSubmitChoices({ approveWhenSettled, remindEarly }: ParamsOf<'reviews.submit'>): void {
    const { reviews } = this.config;
    const { approve, remind } = reviews.follow;
    const next = { approve: approveWhenSettled ?? approve, remind: remindEarly ?? remind };
    if (next.approve === approve && next.remind === remind) return;
    this.setConfig({
      ...this.config,
      reviews: { ...reviews, follow: { ...reviews.follow, ...next } },
    });
  }

  private setConfig(config: Config): Config {
    this.config = saveConfig(this.paths.config, config);
    this.launcher.invalidate();
    // The file watch notices the write too, but only after its next poll. What waits in
    // the Git tab follows the Review alerts.
    this.notifier.changed('sessions');
    this.notifier.changed('git');
    return this.config;
  }

  stop(): Promise<void> {
    this.stopping ??= (async () => {
      try {
        unwatchFile(this.paths.config, this.onConfigFileChange);
        if (this.spoolTimer) clearInterval(this.spoolTimer);
        if (this.startTimer) clearInterval(this.startTimer);
        if (this.answerTimer) clearInterval(this.answerTimer);
        this.themes.stop();
        this.changeNotes.stop();
        this.ciSender.stop();
        this.reviews.stop();
        const polling = Promise.all([
          this.autopilot.stop(),
          this.reviewPoller.stop(),
          Promise.allSettled(this.finishingSelfReviews),
          this.roundSender.stop(),
          this.reviewApprover.stop(),
          this.reviewReminder.stop(),
        ]);
        this.sessions.beginStop();
        await this.hostedMcp.close();
        await this.sessions.settleStarts();
        // A reopen that runs on would start a terminal after killAll.
        await this.resuming;
        await this.sessions.shutdownTerminals(polling);
        await this.server.close();
        await this.projects.stop();
        this.store.db.close();
      } finally {
        this.markStopped();
      }
    })();
    return this.stopping;
  }

  overview(sessionId: string, pagedActivity = false): Overview {
    const session = this.sessions.get(sessionId);
    const children = this.store.childrenOf(sessionId);
    const status = this.store.getReport(sessionId);
    const artifacts = this.store.artifactsOf([sessionId]);
    const artifactRequest = this.store.artifactRequest(sessionId);
    if (artifactRequest)
      artifactRequest.canPairWithQuestion = this.mcp.canPairWithQuestion(sessionId);
    resolveOverviewLinks(
      session.cwd,
      status?.phases ?? [],
      session.done?.delivered ?? [],
      artifacts,
      artifactRequest?.artifactIds ?? [],
    );
    const shown = this.shown([publicSession(session)])[0]!;
    return {
      session: shown,
      ...(session.agent === 'gemini' && {
        pendingDelivery: this.sessions.geminiMessages.pending(sessionId),
      }),
      canAnswerPermission:
        !session.outside &&
        !this.sessions.isCodexSession(session) &&
        !this.sessions.gemini.ownsSession(sessionId),
      status,
      ...(!status &&
        session.review && { reviewPhases: this.reviewSessions.phasesOf(sessionId, []) }),
      lastMessage:
        !status && session.transcriptPath
          ? (lastAssistantMessage(
              session.transcriptPath,
              this.sessions.isCodexSession(session)
                ? 'codex'
                : this.sessions.gemini.ownsTranscript(session)
                  ? 'gemini'
                  : 'claude',
            )?.text ?? null)
          : null,
      children: this.shown(children.map(publicSession)),
      artifacts,
      artifactRequest,
      ...(pagedActivity
        ? { activity: [], activitySummary: this.store.activitySummary(sessionId, shown.attention) }
        : {
            activity: this.store.activityShown(
              sessionId,
              this.store.descendantsOf(sessionId).map((child) => child.id),
            ),
          }),
    };
  }

  /** Hook events that a hook spools while the daemon cannot answer it, such as during a restart. */
  private async drainSpool(recovering = false): Promise<void> {
    if (this.drainingSpool) return;
    this.drainingSpool = true;
    try {
      let processes: Map<number, ProcessRow> | undefined;
      if (!recovering && existsSync(this.paths.spool)) {
        await this.sessions.refreshAgents();
        processes = await processesByPid();
      }
      if (this.stopping) return;
      drainSpool(this.paths.spool, (event) => {
        if (processes) {
          const shell = this.missingShell(event);
          if (shell !== null && !this.completeAncestry(event, shell, processes)) return;
        }
        this.handleHook(event, true, recovering);
      });
    } catch (error) {
      process.stderr.write(`could not read the spool: ${(error as Error).message}\n`);
    } finally {
      this.drainingSpool = false;
    }
  }

  private readonly seeMainCheckout = (session: SessionRecord, arrivedAt = performance.now()) => {
    // The hook's deadline includes the time spent handling the event before this wait.
    const left = Math.max(0, arrivedAt + FIRST_SNAPSHOT_WAIT_MS - performance.now());
    // An edit that the agent makes before the first snapshot would not warn.
    return Promise.race([
      this.checkoutWatch.see(session),
      new Promise<void>((done) => setTimeout(done, left).unref()),
    ]);
  };

  private recoverReplies(id: string, trigger: 'connect' | 'status' | number = 'connect') {
    const session = this.store.getSession(id);
    if (session?.agent === 'gemini' && typeof trigger === 'number')
      this.store.recordGeminiStop(id, trigger);
    if (!session || !this.sessions.gemini.ownsTranscript(session)) return;
    const idle = this.sessions.gemini.idleForReplyRecovery(session);
    let snapshot;
    let maxBytes;
    if (session.transcriptPath && typeof trigger !== 'number') {
      const path = session.transcriptPath;
      const previous = this.pendingGeminiReplies.get(id);
      try {
        const file = statSync(path, { bigint: true });
        const identity = file.dev + '/' + file.ino;
        const size = Number(file.size);
        const version = [identity, size, file.mtimeNs, file.ctimeNs].join('/');
        const tailAt = (endAt: number) =>
          readRegularFile(path, 256, { followSymlinks: true, fromEnd: true, endAt })?.bytes;
        let idleSize = 0;
        if (trigger === 'status') {
          if (previous?.version === version && previous.idle === idle) return;
          if (!idle && !this.store.recoveredGeminiReplies(id).some((r) => !r.withdrawn)) return;
          // The CLI waits 500 ms. Read new rows since the last check, revisiting busy rows at idle.
          if (
            previous &&
            (previous.version === version ||
              (identity === previous.identity &&
                size > previous.size &&
                previous.tail.at(-1) === 10 &&
                tailAt(previous.size)?.equals(previous.tail)))
          ) {
            idleSize = previous.idleSize;
            const window = Math.max(512_000, size - (idle ? idleSize : previous.size) + 1);
            if (window < size) maxBytes = window;
          }
        }
        const tail = tailAt(size);
        if (tail)
          snapshot = { version, idle, identity, size, tail, idleSize: idle ? size : idleSize };
      } catch {
        this.pendingGeminiReplies.set(id, undefined);
        return;
      }
    }
    const { saved, needsIdle, answeredPrivate } = recoverGeminiReplies(
      this.store,
      session,
      idle && typeof trigger !== 'number',
      this.sessions.geminiMessages.pendingCommentDeliveries(id),
      typeof trigger === 'number' ? trigger : undefined,
      maxBytes,
    );
    for (const threadId of answeredPrivate) this.threads.privateReplyRecovered(threadId);
    if (needsIdle) this.pendingGeminiReplies.set(id, snapshot);
    else this.pendingGeminiReplies.delete(id);
    if (saved) {
      changesChanged(this.notifier, this.store, id);
      gitChanged(this.notifier, this.store, id);
    }
  }

  private readonly resetGeminiTurn = (id: string, startedAt: number | 'canceled') => {
    this.sessions.clearInitialPrompt(id);
    this.pendingStops.delete(id);
    this.mcp.newTurn(id);
    if (startedAt === 'canceled') this.turns.forget(id);
    else void this.turns.start(id, startedAt);
  };

  private readonly cancelReply = (session: SessionRecord, at: number) => {
    this.pendingGeminiReplies.set(session.id, undefined);
    if (cancelGeminiReply(this.store, session, at)) {
      changesChanged(this.notifier, this.store, session.id);
      gitChanged(this.notifier, this.store, session.id);
    }
  };

  /**
   * Applies a hook event that came over the socket. At the end of a turn that left work
   * unreported or changed the main checkout, the answer asks Claude Code to keep the agent
   * going with a reminder.
   */
  private async answerHook(params: unknown): Promise<HookAnswer | null> {
    const arrivedAt = performance.now();
    const parsed = hookEventSchema.safeParse(params);
    if (!parsed.success)
      throw new RpcError('the hook event does not have the expected form', 'invalid');
    const event = parsed.data;
    if (this.stopping && event.agent === 'gemini') return null;
    const gemini =
      event.agent === 'gemini'
        ? await this.sessions.gemini.handle(
            event,
            this.turns,
            this.resetGeminiTurn,
            this.cancelReply,
          )
        : undefined;
    if (event.agent === 'gemini') {
      if (!gemini) return null;
      const { session } = gemini;
      if (event.event !== 'Stop') {
        if (gemini.turn?.prompt?.at === event.at) {
          this.reviewSessions.promptStarted(session.id, gemini.turn.prompt.text);
          this.threads.promptStarted(session.id, gemini.turn.prompt.text);
        }
        await this.seeMainCheckout(session, arrivedAt);
        if (!gemini.takeInstructions()) return null;
        return injectGeminiInstructions(
          this.sessions.launchInstructions(!!this.projects.projectOf(session.id), true),
        );
      }
      if (gemini.lateStop) {
        this.recoverReplies(session.id, event.at);
        return null;
      }
      if (!gemini.turn) {
        this.threads.turnEnded(session.id);
        this.projects.discussionEnded(session.id);
        this.reviewSessions.turnEnded(session.id, true);
        return null;
      }
    }
    if (
      event.event === 'SessionStart' ||
      (event.agent === 'claude' &&
        event.sessionEnv &&
        this.store.getSession(event.sessionEnv)?.hooksSeen === false)
    )
      await this.sessions.refreshAgents();
    const shell = this.missingShell(event);
    if (shell !== null) {
      const processes = await processesByPid();
      if (
        this.stopping ||
        this.missingShell(event) !== shell ||
        !this.completeAncestry(event, shell, processes)
      )
        return null;
    }
    const session = gemini?.session ?? this.handleHook(event);
    // A done check of the turn before must not store its report in the new turn.
    if (session && ['UserPromptSubmit', 'Interrupt', 'SessionEnd'].includes(event.event)) {
      this.pendingStops.delete(session.id);
      this.mcp.newTurn(session.id);
    }
    // A session outside sessionhub, such as a scripted `claude -p` run, gets no reminder.
    if (!session || session.outside) return null;
    const agentRun = () => this.sessions.agentTerminal(session.id)?.id;
    const turn = this.toolTurns.get(session.id);
    if (event.event !== 'Stop') {
      if (event.event === 'PostToolUse') {
        const { turn_id, tool_use_id } = event.payload;
        const started = typeof tool_use_id === 'string' && turn?.tools.delete(tool_use_id);
        const current = turn?.id && turn_id ? turn.id === turn_id : started;
        if (!current) return null;
      }
      const run = event.event === 'PostToolUse' ? agentRun() : undefined;
      await this.seeMainCheckout(session, arrivedAt);
      if (event.agent === 'codex' && event.event === 'SessionStart') {
        const additionalContext = this.sessions.launchInstructions(
          !!this.projects.projectOf(session.id),
          true,
        );
        return additionalContext
          ? {
              stdout: JSON.stringify({
                hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext },
              }),
            }
          : null;
      }
      // An interrupted tool never reads its reply, even if a new turn is already working.
      if (!run || this.toolTurns.get(session.id) !== turn) return null;
      if (this.stopping || agentRun() !== run || !this.sessions.agentRunning(session.id))
        return null;
      const note = joinNotes(
        session.state === 'working' && this.store.getSession(session.id)?.state === 'working'
          ? this.ciSender.take(session.id)
          : null,
        this.projects.takeNote(session.id, Date.now()),
      );
      if (!note) return null;
      this.mcp.interruptArtifactFollowUp(session.id);
      // The form that Claude Code reads from the output of a PostToolUse hook.
      return {
        stdout: JSON.stringify({
          hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: note },
        }),
      };
    }
    // The state that the Stop set shows only once the answer is known: a blocked stop goes on
    // with the turn, and the sender must not type into it meanwhile.
    this.ciSender.hold(session.id);
    this.changeNotes.hold(session.id);
    this.toolTurns.delete(session.id);
    const run = agentRun();
    this.pendingStops.set(session.id, event);
    try {
      const again = gemini
        ? gemini.turn?.reminder !== undefined ||
          event.payload.continuationActive === true ||
          Number(event.payload.executionNum) > 0
        : event.payload.stop_hook_active === true;
      const skipReminder =
        again || !this.config.remindToReport || gemini?.turn?.hooksSeen === false;
      const [warning, reminder] = await Promise.all([
        this.checkoutWatch.check(session, this.reminderTimeoutMs),
        Promise.race([
          this.turns.end(session.id, skipReminder, event),
          new Promise<null>((done) => setTimeout(done, this.reminderTimeoutMs, null).unref()),
        ]).catch(() => null),
      ]);
      const geminiStop = gemini?.stopStatus?.();
      // An interrupt, another turn or a replacement terminal makes this answer stale.
      if (
        this.pendingStops.get(session.id) !== event ||
        (gemini && geminiStop !== 'current') ||
        agentRun() !== run ||
        this.sessions.isStopping(session.id)
      ) {
        if (warning) this.checkoutWatch.takeBack(session.id, warning);
        if (
          gemini &&
          geminiStop !== 'newerWork' &&
          !this.stopping &&
          this.store.getSession(session.id)?.agentSessionId === session.agentSessionId
        )
          this.recoverReplies(session.id, event.at);
        return null;
      }
      // Taking a result marks it sent, so a stale Stop must leave it for the next turn.
      const ci = gemini ? null : this.ciSender.take(session.id);
      if (ci || warning) this.mcp.interruptArtifactFollowUp(session.id);
      if (
        (!reminder && !warning && !ci) ||
        (gemini && (again || !this.sessions.geminiStatus(session.id)))
      ) {
        if (warning) this.checkoutWatch.takeBack(session.id, warning);
        if (gemini) {
          this.sessions.gemini.finish(session.id, this.turns, event.at);
          this.recoverReplies(session.id, event.at);
        }
        this.turns.saveDependencyWait(session.id);
        this.projects.discussionEnded(session.id);
        this.reviewSessions.turnEnded(session.id, false);
        this.threads.turnEnded(session.id);
        return null;
      }
      if (reminder) {
        this.turns.reminderSent(session.id);
        this.store.addActivity(session.id, 'Reminded the agent to report its work');
      }
      // The owner can stop or archive the session while the answer is computed.
      const now = this.store.getSession(session.id)?.state;
      // The agent goes on with its work, so a done report of this turn no longer holds. A
      // session that stopped meanwhile keeps its report.
      let redo: string | null = null;
      if (now !== undefined && now !== 'ended' && now !== 'archived') {
        if (this.turns.dropDone(session.id))
          redo = `sessionhub: When you are done, call end_turn again: ${END_TURN_CHOICES}`;
        if (gemini?.turn) gemini.turn.reminder = 'pending';
        else this.claude.recordBlockedStop(session.id, event.at);
        if (turn?.id) this.toolTurns.set(session.id, { id: turn.id, tools: new Set() });
        this.store.updateSession(session.id, { state: 'working', attention: null, done: null });
        this.notifier.changed('sessions');
        overviewChanged(this.notifier, this.store, session.id);
      }
      const reason = [warning, reminder, ci, redo].filter(Boolean).join('\n\n');
      return { stdout: JSON.stringify({ decision: gemini ? 'continue' : 'block', reason }) };
    } finally {
      if (this.pendingStops.get(session.id) === event) {
        this.pendingStops.delete(session.id);
        if (!this.stopping) this.alertPrompts();
      }
      if (!this.pendingStops.has(session.id)) {
        this.ciSender.release(session.id);
        this.changeNotes.release(session.id);
        if (!this.stopping) this.autoFix.wake();
        this.autopilot.wake();
      }
    }
  }

  /** The sessions as the apps show them, whatever their stored state says. */
  private shown<T extends Session>(sessions: T[]): T[] {
    return this.sessions.asShown(this.reviewSessions.asShown(this.reviews.asShown(sessions)));
  }

  private missingShell(event: HookEventParams): number | null {
    if (!event.sessionEnv || event.ancestorNames?.at(-1) !== '') return null;
    const shell = this.sessions.agentShellPid(event.sessionEnv);
    return shell !== null && event.ancestors.length && !event.ancestors.includes(shell)
      ? shell
      : null;
  }

  private completeAncestry(
    event: HookEventParams,
    shell: number,
    processes: Map<number, ProcessRow>,
  ): boolean {
    while (event.ancestors.at(-1) !== shell) {
      const parent = processes.get(event.ancestors.at(-1)!)?.ppid;
      if (!parent || parent <= 1 || event.ancestors.includes(parent)) return false;
      event.ancestors.push(parent);
    }
    const names = event.ancestorNames;
    event.ancestorNames = event.ancestors.map(
      (pid, index) => names?.[index] || processes.get(pid)?.name || '',
    );
    return true;
  }

  /** Applies a hook event, and returns the session that it applied to, or null. */
  private handleHook(
    event: HookEventParams,
    spooled = false,
    recovering = false,
  ): SessionRecord | null {
    // The agents that the stop kills report their end. The hook spools such an event, and
    // the next start reads it.
    if (this.stopping) throw new RpcError('the daemon is stopping', 'stopping');
    if (event.agent !== 'claude' && event.agent !== 'codex')
      throw new RpcError(`no adapter for the agent ${event.agent}`, 'invalid');
    if (event.id !== undefined) {
      // A hook spools an event when the daemon did not answer in time, also when the
      // daemon got it, so the same event can come twice.
      if (this.handledHooks.has(event.id)) return null;
      this.handledHooks.add(event.id);
      if (this.handledHooks.size > HANDLED_HOOKS_KEPT)
        this.handledHooks.delete(this.handledHooks.values().next().value!);
    }
    const session = this.claude.handle(event, spooled, recovering);
    if (session && !session.outside) {
      if (
        event.event === 'Notification' &&
        event.payload.notification_type === 'idle_prompt' &&
        session.state === 'idle' &&
        this.sessions.hasUnsentContinuation(session)
      )
        return session;
      const keepPrompt =
        event.event === 'SessionStart' &&
        (recovering || !spooled || event.at >= this.startedAt) &&
        this.sessions.rememberInitialPrompt(session, event.payload.session_id);
      if (
        !spooled &&
        event.agent === 'claude' &&
        event.event === 'SessionEnd' &&
        event.payload.reason === 'other' &&
        event.payload.session_id === session.agentSessionId &&
        session.state === 'ended'
      )
        this.sessions.failUnsentReopen(session);
      if (
        ['UserPromptSubmit', 'Stop', 'Interrupt'].includes(event.event) ||
        (event.event === 'SessionEnd' &&
          (!spooled || event.at > this.startedAt || event.payload.reason === 'clear')) ||
        (event.event === 'PreToolUse' && session.state === 'working') ||
        (session.state === 'needs_you' && event.event !== 'SessionEnd' && !keepPrompt) ||
        (event.event === 'Notification' && event.payload.notification_type === 'idle_prompt')
      )
        this.sessions.clearInitialPrompt(session.id);
      if (event.event === 'SessionStart' && (!spooled || event.at >= this.startedAt)) {
        this.turns.restoreDependencyWait(session.id, event.payload.session_id);
      }
      const { turn_id, tool_use_id } = event.payload;
      if (event.event === 'UserPromptSubmit') {
        this.toolTurns.set(session.id, {
          id: typeof turn_id === 'string' ? turn_id : undefined,
          tools: new Set(),
        });
      } else if (
        ['SessionStart', 'Interrupt', 'SessionEnd'].includes(event.event) ||
        (spooled && event.event === 'Stop')
      ) {
        this.toolTurns.delete(session.id);
      } else if (
        !spooled &&
        event.event === 'PreToolUse' &&
        typeof tool_use_id === 'string' &&
        tool_use_id
      ) {
        const turn = this.toolTurns.get(session.id) ?? { tools: new Set<string>() };
        turn.tools.add(tool_use_id);
        this.toolTurns.set(session.id, turn);
      }
    }
    if (session && event.event === 'UserPromptSubmit') {
      this.reviewSessions.promptStarted(session.id, event.payload.prompt);
      this.threads.promptStarted(session.id, event.payload.prompt);
    }
    if (
      session &&
      (event.event === 'Interrupt' ||
        event.event === 'SessionEnd' ||
        (event.event === 'SessionStart' && event.payload.source !== 'compact'))
    ) {
      this.reviewSessions.turnEnded(session.id, true);
      this.threads.turnEnded(session.id);
    }
    if (session && spooled && event.event === 'Stop') {
      this.reviewSessions.turnEnded(session.id, false);
      this.threads.turnEnded(session.id);
    }
    if (spooled && session && ['UserPromptSubmit', 'Interrupt', 'SessionEnd'].includes(event.event))
      this.mcp.clearArtifactFollowUp(session.id);
    if (session?.state === 'ended') this.sessions.revokeMcp(session.id);
    if (session && (event.event === 'Interrupt' || (spooled && event.event === 'Stop')))
      this.projects.discussionEnded(session.id);
    if (session && event.event === 'SessionEnd' && session.state === 'ended')
      this.projects.discussionEnded(session.id, true);
    if (session && spooled && event.event === 'SessionStart') {
      const shell = this.sessions.agentShellPid(session.id);
      if (recovering || shell === null || !event.ancestors.includes(shell)) return session;
    }
    if (session && (!spooled || event.at >= this.startedAt))
      void this.sessions.continueAfterRestart(session, event).catch((error: Error) => {
        process.stderr.write(`could not continue session ${session.id}: ${error.message}\n`);
      });
    return session;
  }

  private async openInEditor(
    sessionId: string,
    root: string,
    path: string,
    line: number,
  ): Promise<void> {
    await this.sessions.withFolderInUse(root, async () => {
      const file = await this.changes.resolveFile(this.sessions.get(sessionId), root, path);
      await launchEditor(this.config.editor, file, line, root, this.env);
    });
  }

  private handlers(): Handlers {
    return {
      hello: () => ({ version: VERSION, pid: process.pid, features: [...FEATURES] }),
      'sessions.list': () => this.shown(this.sessions.list()),
      'sessions.create': (params) => this.sessions.create(params),
      'sessions.rename': ({ sessionId, title }) => (this.sessions.rename(sessionId, title), null),
      'sessions.archive': async ({ sessionId, running }) => (
        await this.sessions.archive(sessionId, running),
        null
      ),
      'sessions.archiveEnded': ({ sessionIds }) => this.sessions.archiveEnded(sessionIds),
      'sessions.clearDone': ({ sessionIds }) => this.sessions.clearDone(sessionIds),
      'sessions.retryDelivery': ({ sessionId, id }) => {
        this.sessions.geminiMessages.retry(sessionId, id);
        return null;
      },
      'sessions.stop': async ({ sessionId }) => (await this.sessions.stop(sessionId), null),
      'sessions.reopen': ({ sessionId, restartServer }) =>
        this.sessions.reopen(sessionId, undefined, restartServer),
      'sessions.reopenAll': () => this.sessions.reopenAll(),
      'sessions.takeOver': ({ sessionId }) => this.sessions.takeOver(sessionId),
      'sessions.answer': ({ sessionId, allow }) => this.sessions.answerPermission(sessionId, allow),
      'sessions.choose': ({ sessionId, option, questionId }) =>
        this.sessions.chooseOption(sessionId, option, questionId),
      'sessions.sendPrompt': ({ sessionId, text, submit }) =>
        this.sessions.sendPrompt(sessionId, text, submit),
      'artifacts.readCopy': async ({ sessionId, id }) => {
        const file = this.store.artifactsOf([sessionId]).find((a) => a.id === id);
        if (!file?.savedCopy || !file.path || dirname(file.path) !== this.paths.savedCopies)
          throw new RpcError('No saved copy', 'not_found');
        const copy = await readRegularFileAsync(file.path, 512000);
        if (!copy || copy.truncated) throw new RpcError('Saved copy unavailable', 'not_found');
        if (!isUtf8(copy.bytes))
          throw new RpcError('Preview requires a UTF-8 text file.', 'invalid');
        return { content: copy.bytes.toString('utf8') };
      },
      'artifacts.dismissRequest': ({ sessionId, requestId }) => {
        const ended = this.store.endArtifactRequest(sessionId, requestId);
        if (ended) this.notifier.changed('overview', sessionId);
        return ended;
      },
      'terminals.list': ({ sessionId }) => this.sessions.terminals(sessionId),
      'terminals.openShell': ({ sessionId }) => this.sessions.openShell(sessionId),
      'terminals.close': ({ terminalId }) => (this.sessions.closeTerminal(terminalId), null),
      'terminals.attach': ({ terminalId, paged, latest }, connection) => {
        const snapshot = this.host.snapshot(
          terminalId,
          paged ? connection.replays : undefined,
          latest,
        );
        connection.attached.add(terminalId);
        return snapshot;
      },
      'terminals.older': ({ terminalId, before }) => this.host.older(terminalId, before),
      'terminals.replay': ({ terminalId, replayId, cancel }, connection) =>
        connection.replays.read(terminalId, replayId, cancel),
      'terminals.detach': ({ terminalId }, connection) => (
        connection.replays.detach(terminalId),
        connection.attached.delete(terminalId),
        null
      ),
      'terminals.write': ({ terminalId, data, parsed }) => {
        if (!parsed || this.host.acknowledge(terminalId, parsed))
          this.sessions.ownerTypes(terminalId, data);
        return null;
      },
      'terminals.resize': ({ terminalId, cols, rows }) => (
        this.host.resize(terminalId, cols, rows),
        null
      ),
      'terminals.openExternal': async ({ sessionId }) => (
        await this.sessions.openExternal(sessionId),
        null
      ),
      'sessions.openInEditor': async ({ sessionId }) => (
        await this.sessions.openInEditor(sessionId),
        null
      ),
      'overview.get': ({ sessionId, pagedActivity }) => this.overview(sessionId, pagedActivity),
      'activity.list': ({ sessionId, filter, before }) => {
        this.sessions.get(sessionId);
        const below =
          filter === 'mine' ? [] : this.store.descendantsOf(sessionId).map((child) => child.id);
        return this.store.activityPage(sessionId, below, filter, before);
      },
      'worktrees.list': ({ sessionId }) => this.worktrees.list(this.sessions.get(sessionId)),
      'worktrees.openInEditor': async ({ sessionId, path }) => (
        await this.sessions.withFolderInUse(path, () =>
          this.worktrees.openInEditor(this.sessions.get(sessionId), path),
        ),
        null
      ),
      'worktrees.remove': ({ sessionId, path }) =>
        this.worktrees.remove(this.sessions.get(sessionId), path),
      'changes.get': ({ sessionId, mode, roots }) => {
        const session = this.sessions.get(sessionId);
        if (roots && mode !== 'folders') return this.changes.folders(session, roots, mode);
        return this.changes.view(session, mode);
      },
      'changes.patch': ({ sessionId, root, path, version }) =>
        this.changes.patch(this.sessions.get(sessionId), root, path, version),
      'git.waiting': ({ keys }) =>
        this.reviews.ownedWaiting(new Set(keys)).map(({ key, entries, offline }) => ({
          key,
          offline,
          waiting: entries.map(({ kind, id, threadId, askedAt }) => ({
            kind,
            id,
            threadId,
            askedAt,
          })),
        })),
      'git.get': ({ sessionId }) => this.reviews.gitView(sessionId),
      'git.reply': async ({ key, target, body }) => {
        await this.reviews.reply(key, target, body);
        return null;
      },
      'git.resolve': async ({ key, threadId, resolved, askedAt }) => {
        await this.reviews.resolve(key, threadId, resolved, askedAt);
        return null;
      },
      'git.reviewFix': async ({ key, id, reopen }) => {
        await this.reviews.reviewFix(key, id, reopen);
        return null;
      },
      'git.ask': (params) => this.threads.ask(params),
      'git.updateDescription': async ({ key, body, expectedBody }) => {
        await this.reviews.updateDescription(key, body, expectedBody);
        return null;
      },
      'git.resolveDiscussion': ({ key, ref, askedAt }) => {
        this.reviews.resolveDiscussion(key, ref, askedAt);
        return null;
      },
      'git.markRead': ({ key, ids }) => {
        this.reviews.markRead(key, ids);
        return null;
      },
      'files.read': async ({ sessionId, root, path, requireUtf8, version }) => ({
        content: await this.changes.readFile(
          this.sessions.get(sessionId),
          root,
          path,
          requireUtf8,
          version,
        ),
      }),
      'files.locate': async (params) => {
        if ('sessionId' in params) {
          const session = this.sessions.get(params.sessionId);
          const root = await this.changes.rootOf(session);
          return this.changes.locate(session, root, params.paths, params.outside);
        }
        const { terminalId, paths, outside } = params;
        const terminal = this.store.getTerminal(terminalId);
        if (!terminal) throw new RpcError(`no terminal ${terminalId}`, 'not_found');
        const session = this.sessions.get(terminal.sessionId);
        return this.changes.locate(session, terminal.cwd, paths, outside);
      },
      'files.readOutside': async ({ sessionId, path }) => ({
        content: await this.changes.readOutside(this.sessions.get(sessionId), path),
      }),
      'files.trustedFolders': ({ sessionId, path }) =>
        this.changes.trustedFolders(this.sessions.get(sessionId), path, this.paths.savedCopies),
      'files.openInEditor': async ({ sessionId, root, path, line }) => (
        await this.openInEditor(sessionId, root, path, line),
        null
      ),
      'files.setReviewed': async (params) => {
        await this.reviewSessions.setReviewed(params);
        reviewedChanged(this.notifier, this.store, params.sessionId, params.root);
        return null;
      },
      'threads.create': (params) => this.threads.create(params),
      'threads.reply': ({ threadId, body, sessionId }) =>
        this.threads.reply(threadId, body, sessionId),
      'threads.resolve': ({ threadId, resolved, askedAt }) =>
        this.threads.resolve(threadId, resolved, askedAt),
      'threads.postToHost': ({ messageId }) => this.threads.postToHost(messageId),
      // The name before the rename, for an app of the older release.
      'threads.postToGithub': ({ messageId }) => this.threads.postToHost(messageId),
      'reviews.repositories': () => this.reviewSessions.localRepositories(),
      'reviews.openPullRequests': (params) => this.reviewSessions.openPullRequests(params),
      'reviews.requested': () => this.reviewSessions.requested(),
      'reviews.resolveLink': (params) => this.reviewSessions.resolveLink(params),
      'reviews.start': (params) =>
        this.sessions.whileOpening(() => this.reviewSessions.start(params)),
      'reviews.get': ({ sessionId }) => this.reviewSessions.get(sessionId),
      'reviews.readFile': ({ sessionId, path, side, at }) =>
        this.reviewSessions.readFile(sessionId, path, side, at),
      'reviews.readCommitFile': ({ sessionId, path, commit }) =>
        this.reviewSessions.readCommitFile(sessionId, path, commit),
      'reviews.reply': (params) => this.reviewSessions.reply(params),
      'reviews.resolveThread': (params) => this.reviewSessions.resolveThread(params),
      'reviews.settle': (params) => this.reviewSessions.settle(params),
      'reviews.editPoint': (params) => this.reviewSessions.editPoint(params),
      'reviews.markConcern': (params) => this.reviewSessions.markConcern(params),
      'reviews.newComments': ({ sessionIds }) => this.reviewSessions.newComments(sessionIds),
      'reviews.markSeen': ({ sessionId, ids, versions }) =>
        this.reviewSessions.markSeen(sessionId, ids, versions),
      'reviews.addDraft': (params) => this.reviewSessions.addDraft(params),
      'reviews.updateComment': (params) => this.reviewSessions.updateComment(params),
      'reviews.propose': ({ sessionId }) => this.reviewSessions.propose(sessionId),
      'reviews.askUpdate': ({ sessionId }) => this.reviewSessions.askUpdate(sessionId),
      'reviews.postUpdate': (params) => this.reviewSessions.postUpdate(params),
      'reviews.discardUpdate': ({ sessionId }) => this.reviewSessions.discardUpdate(sessionId),
      'reviews.setOverall': (params) => this.reviewSessions.setOverall(params),
      'reviews.useProposedOverall': (params) => this.reviewSessions.useProposedOverall(params),
      'reviews.discard': ({ sessionId }) => this.reviewSessions.discard(sessionId),
      'reviews.finishSelfReview': (params) => {
        if (this.stopping) throw new RpcError('the daemon is stopping', 'stopping');
        const finish = this.reviewPoller.refreshWithRevision(params.sessionId).then((read) => {
          if (!read) throw new ReviewTargetChanged();
          return this.reviewSessions.finishSelfReview(params, read.isCurrent);
        });
        this.finishingSelfReviews.add(finish);
        return finish.finally(() => this.finishingSelfReviews.delete(finish));
      },
      'reviews.setPermission': async (params) => {
        const result = await this.reviewSessions.setPermission(params);
        // The next poll tries again when the agent does not take the message now.
        if (params.permission === 'autoreview')
          void this.reviewFollower.tell(params.sessionId).catch(() => {});
        return result;
      },
      'reviews.setReminder': (params) => this.reviewSessions.setReminder(params),
      'reviews.setWriting': (params) => this.reviewSessions.setWriting(params),
      'reviews.submit': async (params) => {
        // What the agent sent already must not go out again with the comments of the owner.
        if (this.reviewSessions.hasOpenRound(params.sessionId))
          await this.reviewPoller.refresh(params.sessionId);
        const sent = await this.reviewSessions.submit(params).catch(async (error: unknown) => {
          if (error instanceof ReviewTargetChanged) await this.reviewPoller.read(params.sessionId);
          throw error;
        });
        this.keepSubmitChoices(params);
        // The owner allows it with an approval of their own.
        if (params.event === 'approve') await this.reviewApprover.resolveForOwner(params.sessionId);
        // The app opens the sent review, with the threads that the host made of its comments.
        await this.reviewPoller.read(params.sessionId);
        return sent;
      },
      'projects.review': ({ projectId, command }) => {
        this.projects.review(projectId, reviewRequest.parse(command));
        return null;
      },
      'projects.share': (params) => this.projects.share(params, null),
      'projects.file': (params) => this.projects.readFile(params),
      'projects.list': () => this.projects.list(),
      'projects.get': ({ projectId }) => this.projects.get(projectId),
      'projects.setAutopilot': (params) => this.projects.setAutopilot(params),
      'projects.waiting': ({ projectIds }) => this.projects.waiting(projectIds),
      'projects.create': (params) => this.projects.create(params),
      'projects.rename': ({ projectId, name }) => (this.projects.rename(projectId, name), null),
      'projects.changePlan': (params) => this.projects.changePlan(params),
      'projects.confirmChange': ({ changeId, reason }) =>
        this.projects.confirmChange(changeId, reason),
      'projects.dropChange': async ({ changeId }) => (
        await this.projects.dropChange(changeId),
        null
      ),
      'projects.delete': async ({ projectId }) => (
        await this.projects.deleteProject(projectId),
        null
      ),
      'projects.addSession': ({ projectId, sessionId }) => (
        this.projects.addSession(projectId, sessionId),
        null
      ),
      'projects.removeSession': async ({ sessionId }) => (
        await this.projects.removeSession(sessionId),
        null
      ),
      'restart.status': () => this.sessions.restartStatus(),
      'launcher.search': ({ query }) => this.launcher.search(query),
      'repositories.list': () => this.launcher.settingsRepositories(),
      'setup.folders': () => setupFolders(this.config),
      'setup.github': () => githubReady(),
      'agents.models': ({ agent }) => {
        if (agent !== 'claude' && agent !== 'codex' && agent !== 'gemini')
          throw new RpcError('Unknown model provider', 'invalid');
        const settings = this.config.agents[agent];
        if (!settings) throw new RpcError('Unknown agent', 'invalid');
        return listAgentModels(agent, this.env, {
          command: settings.command,
          shell: this.sessions.shellName(),
        });
      },
      'config.get': () => this.config,
      'config.set': ({ config, base }) =>
        this.setConfig(
          base
            ? applyConfigChanges(configSchema.parse(base), configSchema.parse(config), this.config)
            : config,
        ),
      'theme.answer': (params) => (this.themes.answer(params), null),
      'theme.drawing': ({ name }) => ({ svg: this.themes.drawing(name) }),
      'install.status': ({ configDir, agent, profile }) => {
        if (profile !== undefined) return this.profileStatus(profile || this.config.defaultAgent);
        if (agent === 'gemini') return this.geminiStatuses(configDir);
        const dirs = configDir ? [configDir] : this.knownConfigDirs();
        const statuses =
          agent === 'codex' ? [] : dirs.map((dir) => installStatus(dir, this.cliCommand));
        if (agent === 'codex' || agent === 'both') {
          const homes = new Set([
            resolve(expandHome(configDir || this.env.CODEX_HOME || '~/.codex', this.env.HOME)),
          ]);
          if (!configDir) {
            for (const home of managedCodexHomes(this.env.HOME)) homes.add(resolve(home));
            for (const name of Object.keys(this.config.agents)) {
              const home = this.sessions.codexHome(name);
              if (home) homes.add(home);
            }
            for (const session of this.store.listSessions()) {
              const dir = session.configDir;
              if (dir && isAbsolute(dir) && this.sessions.isCodexSession(session))
                homes.add(resolve(dir));
            }
            for (const dir of this.config.codexConfigDirs)
              homes.add(resolve(expandHome(dir, this.env.HOME)));
          }
          const seen = new Set<string>();
          for (const home of homes) {
            const path = realPathOrSame(home);
            if (seen.has(path)) continue;
            seen.add(path);
            statuses.push(codexStatus(home, this.cliCommand, this.env.HOME));
          }
        }
        if (agent !== 'both') return statuses;
        const found = availableAgents(this.env);
        return statuses.map((status) => ({
          ...status,
          available: found.includes(status.agent ?? 'claude'),
        }));
      },
      'install.run': ({ configDir, agent }) => {
        if (agent === 'gemini')
          return geminiSetup(configDir, this.geminiCallback, 'install', { env: this.env });
        return agent === 'codex'
          ? installCodex(expandHome(configDir, this.env.HOME), this.cliCommand, this.env.HOME)
          : install(configDir, this.cliCommand);
      },
      'install.remove': async ({ configDir, agent }) => {
        if (agent === 'gemini')
          return geminiSetup(configDir, this.geminiCallback, 'remove', { env: this.env });
        if (agent === 'codex')
          return uninstallCodex(
            expandHome(configDir, this.env.HOME),
            this.cliCommand,
            this.env.HOME,
          );
        const removed = await uninstall(configDir);
        const status = installStatus(configDir, this.cliCommand);
        if (removed.mcpLeftIn)
          status.problem =
            removed.mcpError ?? `Remove sessionhub from ${removed.mcpLeftIn} manually.`;
        return status;
      },
      'gemini.status': async (params) => {
        const { sessionId } = params;
        const previous = this.sessions.geminiStatus(sessionId)?.transcriptPath;
        const status = await this.sessions.gemini.report(params, this.resetGeminiTurn);
        if (!status || this.sessions.geminiStatus(sessionId) !== status) return null;
        if (this.turns.restoreDependencyWait(sessionId, status.conversationId))
          this.autopilot.wake();
        if (status.transcriptPath && status.transcriptPath !== previous)
          this.recoverReplies(sessionId);
        else if (this.pendingGeminiReplies.has(sessionId)) this.recoverReplies(sessionId, 'status');
        this.sessions.geminiMessages.wake(sessionId);
        return null;
      },
      'hooks.event': (event) => this.answerHook(event),
      'mcp.call': (params) => this.callMcp(params),
      'daemon.stop': () => {
        setImmediate(() => void this.stop());
        return null;
      },
      'daemon.stopIfIdle': () => {
        const stops = this.sessions.beginStopIfIdle();
        if (stops) setImmediate(() => void this.stop());
        return stops;
      },
    };
  }

  private async callMcp({ caller, tool, args }: McpCallParams) {
    let sameTurn = () => true;
    if (caller.gemini) {
      const { rootConversationId, conversationId } = caller.gemini;
      const { gemini } = this.sessions;
      const revision = gemini.turnRevision;
      const launch = await gemini.waitFor(rootConversationId, conversationId);
      if (
        !launch ||
        launch.turnRevision > revision ||
        (launch.turn?.statusStartRevision ?? 0) > revision ||
        gemini.find(rootConversationId) !== launch
      )
        throw new RpcError(
          'Sessionhub cannot identify a live Gemini turn for this call.',
          'unknown_session',
        );
      gemini.beginToolCall(launch, this.resetGeminiTurn);
      const turn = launch.turn;
      sameTurn = () => gemini.find(rootConversationId) === launch && launch.turn === turn;
    }
    let session: SessionRecord | null = null;
    try {
      session = this.mcp.resolveCaller(caller);
    } catch {
      // The call itself reports an unknown caller.
    }
    const text = await this.mcp.call(caller, tool, args);
    if (!session || !sameTurn()) return { text };
    this.turns.noteCall(session.id, tool, args);
    const warning = await this.checkoutWatch.check(session, this.reminderTimeoutMs);
    if (warning && sameTurn()) this.mcp.interruptArtifactFollowUp(session.id);
    return { text: warning ? `${text}\n\n${warning}` : text };
  }

  private claudeHome(home: string | null | undefined): string | null {
    if (home === null) return null;
    return literalFolder(home ?? (this.env.CLAUDE_CONFIG_DIR || '~/.claude'), this.env.HOME);
  }

  private geminiProfile(command: string) {
    const variable = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
    const agy = agyCommand(command, this.sessions.shellName(), variable, (target, path) => {
      const windows = process.platform === 'win32';
      const extensions =
        windows && !/\.(exe|cmd|bat|com)$/i.test(target)
          ? ['', '.exe', '.cmd', '.bat', '.com']
          : [''];
      const runnable = (file: string) => extensions.some((ext) => isExecutable(file + ext));
      const file = nativeShellPath(target);
      if (isAbsolute(file)) return runnable(file);
      if (path === null || /[\\/]/.test(target)) return undefined;
      const search =
        path === undefined
          ? windows
            ? windowsSearchPath(this.env)
            : this.env.PATH
          : geminiSearchPath(path);
      if (!search) return undefined;
      const dirs = windows ? windowsPathEntries(search) : search.split(delimiter);
      for (const dir of dirs) {
        if (!isAbsolute(dir)) return undefined;
        if (runnable(join(dir, target))) return true;
      }
      return false;
    });
    if (!agy) return undefined;
    const home =
      agy.home === undefined
        ? geminiHome(this.env)
        : agy.home && literalFolder(agy.home, this.env.HOME);
    if (!home) return null;
    let executable = agy.executable;
    if (executable && !isAgyExecutableName(executable)) {
      executable = nativeShellPath(executable);
      if (!isAbsolute(executable) || /[$`]/.test(executable)) executable = null;
    }
    return {
      configDir: resolve(home, '.gemini', 'config'),
      executable,
      searchPath: agy.searchPath,
    };
  }

  private async geminiStatuses(dir?: string): Promise<InstallStatus[]> {
    const profiles = Object.values(this.config.agents)
      .map(({ command }) => this.geminiProfile(command))
      .filter((profile) => profile !== undefined);
    const base = resolve(expandHome(dir ?? '~/.gemini/config', geminiHome(this.env)));
    const folderKey = (folder: string) =>
      process.platform === 'win32' ? folder.toLowerCase() : folder;
    const installKey = (folder: string) => geminiInstallKey(folder, this.env);
    const configured = profiles.filter((profile) => profile !== null);
    const byInstall = Map.groupBy(configured, (profile) => installKey(profile.configDir));
    const byFolder = Map.groupBy(configured, (profile) =>
      folderKey(realPathOrSame(profile.configDir)),
    );
    const folders = new Map([[installKey(base), base]]);
    if (dir === undefined)
      for (const [key, matches] of byInstall) folders.set(key, matches[0]!.configDir);
    const statuses = [];
    for (const [key, configDir] of folders) {
      const status = geminiSetup(configDir, this.geminiCallback, 'status', { env: this.env });
      const configKey = folderKey(realPathOrSame(configDir));
      const matches =
        byInstall.get(key) ?? (dir === undefined ? undefined : byFolder.get(configKey));
      if (
        dir === undefined &&
        profiles.length &&
        !matches &&
        (!status.managed || byFolder.has(configKey)) &&
        !status.problem
      )
        continue;
      const first = matches?.[0];
      const ambiguous =
        first &&
        matches?.some(
          (profile) =>
            folderKey(profile.configDir) !== folderKey(first.configDir) ||
            profile.executable !== first.executable ||
            profile.searchPath !== first.searchPath,
        );
      statuses.push(this.geminiStatus(status, ambiguous ? null : first));
    }
    return Promise.all(statuses);
  }

  private async geminiStatus(
    status: InstallStatus,
    profile?: ReturnType<Daemon['geminiProfile']>,
  ): Promise<InstallStatus> {
    if (profile === null) return status;
    const availability = await geminiAvailability(
      this.env,
      profile?.configDir ?? status.configDir,
      profile?.executable,
      profile?.searchPath,
    );
    return { ...status, ...availability };
  }

  private unknownConfigDir(agent: NonNullable<InstallStatus['agent']>): InstallStatus[] {
    return [
      {
        agent,
        configDir: '',
        hooks: false,
        mcp: false,
        problem:
          'This profile chooses its configuration folder at launch. Run sessionhub install --agent ' +
          agent +
          ' --config-dir <folder> in a terminal.',
      },
    ];
  }

  private async profileStatus(profile: string): Promise<InstallStatus[]> {
    const agents = this.config.agents;
    if (!Object.hasOwn(agents, profile)) return [];
    const gemini = this.geminiProfile(agents[profile]!.command);
    if (gemini === null) return this.unknownConfigDir('gemini');
    if (gemini) {
      const status = geminiSetup(gemini.configDir, this.geminiCallback, 'status', {
        env: this.env,
      });
      return [await this.geminiStatus(status, gemini)];
    }
    const codex = this.sessions.isCodex(profile);
    const claude = claudeCommand(agents[profile]!.command, this.sessions.shellName());
    if (!codex && !claude.matches && profile !== 'claude') return [];
    const agent = codex ? 'codex' : 'claude';
    const dir = codex ? this.sessions.codexHome(profile) : this.claudeHome(claude.home);
    if (!dir) return this.unknownConfigDir(agent);
    return [
      codex
        ? codexStatus(dir, this.cliCommand, this.env.HOME)
        : { ...installStatus(dir, this.cliCommand), agent: 'claude' },
    ];
  }

  /**
   * Configuration folders from the settings, and folders that sessions reported. A
   * reported folder counts only when it is absolute and holds a Claude configuration,
   * since any hook caller can report one.
   */
  private knownConfigDirs(): string[] {
    const dirs = new Set(this.config.claudeConfigDirs.map((dir) => expandHome(dir, this.env.HOME)));
    for (const { command } of Object.values(this.config.agents)) {
      const claude = claudeCommand(command, this.sessions.shellName());
      if (!claude.matches || (!this.env.CLAUDE_CONFIG_DIR && claude.home === undefined)) continue;
      const dir = this.claudeHome(claude.home);
      if (dir) dirs.add(dir);
    }
    for (const { configDir } of this.store.listSessions())
      if (configDir && isAbsolute(configDir) && holdsClaudeConfig(configDir)) dirs.add(configDir);
    return [...dirs];
  }
}

/** Whether `dir` holds a Claude settings file or Claude state file. */
function holdsClaudeConfig(dir: string): boolean {
  return existsSync(join(dir, 'settings.json')) || existsSync(join(dir, '.claude.json'));
}

/** The CI text and the project change note of one hook answer, with a blank line between. */
function joinNotes(ci: string | null, note: string | null): string | null {
  const parts = [ci, note].filter((part) => part !== null);
  return parts.length > 0 ? parts.join('\n\n') : null;
}
