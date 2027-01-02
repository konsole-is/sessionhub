import { DesignReader } from '../projects/design-reader.ts';
import { designCommand, designTools, wireKeys } from './design-tools.ts';
import { existsSync, statSync } from 'node:fs';
import { isAbsolute, join, posix, resolve } from 'node:path';
import type { z } from 'zod';
import type {
  Artifact,
  DoneReport,
  McpCaller,
  PendingPlanChange,
  PhaseItem,
  PhaseState,
  ProposedReview,
} from '@sessionhub/protocol';
import {
  firstPullRequest,
  isReadyStep,
  phaseLinks,
  RpcError,
  stopText,
} from '@sessionhub/protocol';
import type { ChangesService, PullRequestFile, RootRef } from '../changes/changes-service.ts';
import { pullRequestBase } from '../changes/changes-service.ts';
import { readRegularFile, readRegularFileAsync } from '../fs/regular-file.ts';
import { detectFormat, parseCoverage } from '../coverage/parse.ts';
import { addedLines } from '../git/diff-parser.ts';
import { fileInCommit, gitEntryAbove, repoFiles } from '../git/git.ts';
import type { PullRequestHead } from '../hosts/code-host.ts';
import { changesChanged, gitChanged, overviewChanged, type Notifier } from '../notifier.ts';
import { PROMPT_LIMIT_BYTES, type SessionService } from '../sessions/session-service.ts';
import type { ThreadService } from '../sessions/thread-service.ts';
import type { SessionRecord, Store } from '../store/store.ts';
import { toBriefing, toBriefingArgs } from '../review-sessions/briefing.ts';
import { isReviewSession } from '../review-sessions/is-review-session.ts';
import type { ReviewService } from '../review/review-service.ts';
import { hearsOfMerges } from '../review/takes-input.ts';
import { proposeComments, type ProposalRow } from '../review-sessions/proposals.ts';
import type { ProjectService } from '../projects/project-service.ts';
import { linkPhases } from '../projects/step-links.ts';
import { reviewProject } from '../projects/project-review.ts';
import {
  changedDocuments,
  documentsChangedInGit,
  type SharedDocument,
} from '../projects/shared-documents.ts';
import { stepWaits, type StepWaitRow } from '../projects/step-waits.ts';
import { inCallOrder, type AgentPlanChange } from './plan-change-order.ts';
import { keepPhaseHistory } from './phase-history.ts';
import {
  type DoneBlocker,
  endDoneForPullRequest,
  findDoneBlockers,
  openStatus,
  unexcused,
} from './done-check.ts';
import { isSourceFile, omitSourceLinks, phaseLinkText, readPhaseLink } from './phase-links.ts';
import type { UpdateEntry } from '../review-sessions/author-update.ts';
import type { AssessmentInput } from '../review-sessions/review-follower.ts';
import type { ThemeProposals } from '../themes/theme-proposals.ts';
import { toolSchemas, type ToolName } from './tool-schemas.ts';
import { pathInRepository } from '../fs/folders.ts';

export interface McpToolsOptions {
  store: Store;
  sessions: SessionService;
  threads: ThreadService;
  changes: ChangesService;
  notifier: Notifier;
  projects: ProjectService;
  themes: Pick<ThemeProposals, 'read' | 'propose'>;
  /** Drops the "done" choice that the turn of the session recorded. */
  dropDone?: (sessionId: string) => void;
  /** Whether sessionhub reads pull requests, so that it can find a merge. */
  readsPullRequests?: () => boolean;
  /** The open pull requests of the session whose news goes to another session. */
  toldToOthers?: ReviewService['toldToOthers'];
  /**
   * The states that the code hosts give now for the unmerged pull requests of the session, by URL.
   * The check of "done" uses the stored state of a pull request without an entry.
   */
  pullRequestStates?: (sessionId: string) => Promise<Map<string, PullRequestHead>>;
  /**
   * Stores the proposals of a review session in order with the other changes of its review.
   * Without it, `propose_review_comments` stores them at once.
   */
  storeProposals?: (
    sessionId: string,
    rows: ProposalRow[],
    overall: ProposedReview | null,
    points?: string[],
  ) => Promise<boolean>;
  /** Runs `update_review_comment`, and answers the agent. */
  updateDiscussed?: (
    sessionId: string,
    threadId: number,
    readId: string,
    body: string,
  ) => Promise<string>;
  /** Runs `write_update`, and answers the agent. */
  writeUpdate?: (sessionId: string, entries: UpdateEntry[]) => Promise<string>;
  /** Runs `assess_review`, and answers the agent. */
  assessReview?: (sessionId: string, input: AssessmentInput) => Promise<string>;
}

const MAX_COVERAGE_BYTES = 16 * 1024 * 1024;

function readModulePath(root: string): string | null {
  const start = readRegularFile(join(root, 'go.mod'), 64 * 1024, { followSymlinks: true });
  return start?.bytes.toString('utf8').match(/^module\s+(\S+)/m)?.[1] ?? null;
}

/** Reads a coverage report. Refuses a file that is not a regular file or is too large. */
async function readCoverage(root: string, path: string) {
  const start = await readRegularFileAsync(path, MAX_COVERAGE_BYTES, { followSymlinks: true });
  if (!start) throw new RpcError(`${path} is not a file that sessionhub can read`, 'invalid');
  if (start.truncated) throw new RpcError(`${path} is larger than 16 MiB`, 'invalid');
  const text = start.bytes.toString('utf8');
  return parseCoverage(
    text,
    root,
    readModulePath(root),
    detectFormat(text) === 'go' ? await repoFiles(root) : [],
  );
}

/**
 * The parent and the direct children of a session that the owner still keeps: archived and
 * ended sessions are left out.
 */
function familyOf(
  store: Store,
  session: SessionRecord,
): { parent: SessionRecord | null; children: SessionRecord[] } {
  const live = (candidate: SessionRecord | null | undefined): candidate is SessionRecord =>
    !!candidate && candidate.state !== 'archived' && candidate.state !== 'ended';
  const parent = session.parentId ? store.getSession(session.parentId) : null;
  return {
    parent: live(parent) ? parent : null,
    children: store.childrenOf(session.id).filter(live),
  };
}

/** The first of `entries` in progress, else the first that waits for the owner. */
function currentOf<T extends { state: PhaseState }>(entries: T[] = []): T | undefined {
  return (
    entries.find((entry) => entry.state === 'doing') ??
    entries.find((entry) => entry.state === 'waiting')
  );
}

/** The titles of the phase and the step that a session works on, each left out without one. */
function progressFields(store: Store, session: SessionRecord) {
  const phase = currentOf(store.getStatus(session.id)?.phases);
  const step = currentOf(phase?.items);
  return {
    ...(phase ? { current_phase: phase.title } : {}),
    ...(step ? { current_step: step.title } : {}),
  };
}

/**
 * The `parent` and `children` fields of read_status, each left out when empty, so that an
 * agent finds the sessions that send_to_session reaches, and sees how far its children are.
 */
function familyFields(store: Store, session: SessionRecord) {
  const { parent, children } = familyOf(store, session);
  const brief = ({ id, title, state }: SessionRecord) => ({ id, title, state });
  return {
    ...(parent ? { parent: brief(parent) } : {}),
    ...(children.length > 0
      ? {
          children: children.map((child) => ({
            ...brief(child),
            ...progressFields(store, child),
          })),
        }
      : {}),
  };
}

/** The title without double quotes, so that it reads as one quoted string. */
function plainTitle(session: SessionRecord): string {
  return session.title.replaceAll('"', '');
}

function sessionLabel(session: SessionRecord): string {
  return `${session.id} "${plainTitle(session)}"`;
}

/**
 * A path relative to `root`, in the form the diff uses: no `./`, no trailing slash.
 * Throws for a path outside `root`.
 */
function repoPath(root: string, path: string): string {
  // An agent on Windows can write a path with either slash.
  const relativePath = pathInRepository(root, isAbsolute(path) ? path : join(root, path));
  const normalized = posix
    .normalize(relativePath)
    .replace(/^(\.\/)+/, '')
    .replace(/\/$/, '');
  if (normalized === '..' || normalized.startsWith('../') || isAbsolute(normalized))
    throw new RpcError(`${path} is outside ${root}`, 'invalid');
  return normalized;
}

/**
 * How long the check of end_turn "done" may take before it stores nothing. The MCP client
 * gives up on a call after 120 seconds.
 */
const DONE_CHECK_MS = 90_000;
const MESSAGE_TIMEOUT_MS = 100_000;
/** How long that check waits for the code hosts before it uses the stored states. */
const STATES_MS = 20_000;
const TOO_LONG = 'the check of the work took too long. Call end_turn again';

type GeminiTurn = ReturnType<SessionService['gemini']['activeTurn']>;

export class McpTools {
  private readonly store: Store;
  private readonly sessions: SessionService;
  private readonly threads: ThreadService;
  private readonly changes: ChangesService;
  private readonly notifier: Notifier;
  private readonly projects: ProjectService;
  private readonly themes: McpToolsOptions['themes'];
  private readonly dropDone: (sessionId: string) => void;
  private readonly readsPullRequests: () => boolean;
  private readonly toldToOthers: ReviewService['toldToOthers'];
  private readonly pullRequestStates: NonNullable<McpToolsOptions['pullRequestStates']>;
  private readonly storeProposals: McpToolsOptions['storeProposals'];
  private readonly updateDiscussed: McpToolsOptions['updateDiscussed'];
  private readonly writeUpdate: McpToolsOptions['writeUpdate'];
  private readonly assessReview: McpToolsOptions['assessReview'];
  /** The number of the last end_turn call of each session, to drop a call that a later one replaced. */
  private readonly endTurns = new Map<string, number>();
  /** Null until the first question. If CI blocks Stop, the agent can repeat that question and its options. */
  private readonly pendingArtifactFollowUps = new Map<string, string | null>();

  constructor(options: McpToolsOptions) {
    this.store = options.store;
    this.sessions = options.sessions;
    this.threads = options.threads;
    this.changes = options.changes;
    this.notifier = options.notifier;
    this.projects = options.projects;
    this.themes = options.themes;
    this.dropDone = options.dropDone ?? (() => {});
    this.readsPullRequests = options.readsPullRequests ?? (() => true);
    this.toldToOthers = options.toldToOthers ?? (() => []);
    this.pullRequestStates = options.pullRequestStates ?? (async () => new Map());
    this.storeProposals = options.storeProposals;
    this.updateDiscussed = options.updateDiscussed;
    this.writeUpdate = options.writeUpdate;
    this.assessReview = options.assessReview;
  }

  private canReport(session: SessionRecord): boolean {
    return (
      session.state !== 'ended' &&
      session.state !== 'archived' &&
      !this.sessions.isStopping(session.id)
    );
  }

  /**
   * Checks what the agent said with end_turn. The daemon keeps the choice and applies it when
   * the turn ends, because the tools that the agent runs after this call show it as working.
   * Gemini waits for a final idle Stop. Other agents store a "done" report at once.
   */
  private async endTurn(
    session: SessionRecord,
    args: z.infer<typeof toolSchemas.end_turn>,
  ): Promise<string> {
    // A late call of an agent that stopped must not change the report of the session.
    if (!this.canReport(session)) throw new RpcError('the session has stopped', 'invalid');
    const nativeGemini = session.agent === 'gemini' && this.sessions.gemini.ownsSession(session.id);
    const turn = nativeGemini ? this.sessions.gemini.current(session.id)?.turn : undefined;
    if (nativeGemini && !turn)
      throw new RpcError('Gemini has no active turn for this report.', 'invalid');
    const question = args.question ?? '';
    const waitingOn = args.waiting_on ?? '';
    if ((args.waiting_for === 'answer') !== Boolean(question))
      throw new RpcError(
        'waiting_for "answer" needs the question, and only it takes one',
        'invalid',
      );
    if ((args.waiting_for === 'external') !== Boolean(waitingOn))
      throw new RpcError(
        'waiting_for "external" needs waiting_on, and only it takes one',
        'invalid',
      );
    if (this.projects.reviews.isReviewer(session.id) && args.waiting_for !== 'nothing')
      throw new RpcError('A decision reviewer must end its turn with "nothing".', 'invalid');
    if (args.delegated_decision_id !== undefined) {
      if (!this.projects.reviews.canWait(session))
        throw new RpcError(
          'Sessionhub cannot resume this session automatically. Omit delegated_decision_id and check read_decision for the verdict.',
          'invalid',
        );
      const decision = this.projects
        .get(this.projectIdOf(session))
        .design?.decisions.find((d) => d.id === args.delegated_decision_id);
      if (
        args.waiting_for !== 'external' ||
        args.dependency_step_id ||
        decision?.sessionId !== session.id ||
        (!decision.reviewing && decision.outcome?.mode !== 'delegated')
      )
        throw new RpcError(
          'Read the decision again. Use delegated_decision_id only to wait for a delegated review of your own proposal.',
          'invalid',
        );
    }
    if (args.decision_id !== undefined) {
      const decision = this.store
        .projectDesign(this.projectIdOf(session))
        ?.decisions.find((d) => d.id === args.decision_id);
      if (
        args.waiting_for !== 'answer' ||
        decision?.sessionId !== session.id ||
        !decision.affected.includes(session.id)
      )
        throw new RpcError(
          'Use decision_id only with "answer" for your own proposal that affects this session.',
          'invalid',
        );
      if (decision.reviewing)
        throw new RpcError(
          'An agent is reviewing this proposal. Follow the proposal receipt or check read_decision for the verdict.',
          'invalid',
        );
      if (decision.status !== 'pending')
        throw new RpcError(
          decision.status === 'accepted'
            ? `Already accepted. Call read_change({change_id: "${decision.outcome!.changeId}"}) before continuing.`
            : 'Already rejected. The current design stays.',
          'invalid',
        );
      if (session.outside)
        throw new RpcError(
          'This session started outside sessionhub and cannot receive approval notices. Omit decision_id and ask the owner to reply after approval.',
          'invalid',
        );
      if (
        !this.sessions.tracksTurns(session.id) ||
        (nativeGemini && !this.sessions.supportsGeminiAnswers(session.id))
      )
        throw new RpcError(
          'This agent cannot receive approval notices. Omit decision_id and ask the owner to reply after approval.',
          'invalid',
        );
    }
    if (args.dependency_step_id !== undefined) {
      const step = this.projects
        .get(this.projectIdOf(session))
        .steps.find((step) => step.id === args.dependency_step_id);
      if (
        args.waiting_for !== 'external' ||
        step?.sessionId !== session.id ||
        step.state === 'done' ||
        !step.dependenciesDeclared ||
        !step.waits?.length
      )
        throw new RpcError(
          'Use dependency_step_id with an external wait on an unfinished step you hold. Declare its prerequisites first.',
          'invalid',
        );
    }
    const options = args.options ?? [];
    if (options.length > 0 && args.waiting_for !== 'answer')
      throw new RpcError('only waiting_for "answer" takes options', 'invalid');
    if (new Set(options).size !== options.length)
      throw new RpcError('the options must differ from each other', 'invalid');
    if (
      question &&
      this.store.pendingQuestions(session.id).some((q) => q.question.trim() === question)
    )
      throw new RpcError(
        'This question already waits in Git. Use end_turn with waiting_for "nothing" to avoid a second prompt.',
        'invalid',
      );
    const done = args.waiting_for === 'done';
    if (done !== Boolean(args.delivered) || done !== Boolean(args.summary))
      throw new RpcError(
        'waiting_for "done" needs delivered and summary, and only it takes them',
        'invalid',
      );
    if (args.left_out && !done)
      throw new RpcError('only waiting_for "done" takes left_out', 'invalid');
    if (args.project_review && !done)
      throw new RpcError('only waiting_for "done" takes project_review', 'invalid');
    const call = (this.endTurns.get(session.id) ?? 0) + 1;
    this.endTurns.set(session.id, call);
    if (args.waiting_for !== 'answer') this.clearArtifactFollowUp(session.id);
    if (done) return this.markDone(session, args, call, turn);
    if (session.done) {
      this.store.updateSession(session.id, { done: null });
      this.notifier.changed('sessions');
    }
    if (args.waiting_for === 'answer') {
      const previous = this.pendingArtifactFollowUps.get(session.id);
      if (previous !== undefined) {
        const key = JSON.stringify([question, options]);
        if (previous === null) this.pendingArtifactFollowUps.set(session.id, key);
        else if (previous !== key) this.clearArtifactFollowUp(session.id);
      }
      return `When the turn ends, the session waits for the owner: ${question}${
        options.length > 0 && (!nativeGemini || this.sessions.supportsGeminiAnswers(session.id))
          ? ` The owner can answer with a button: ${options.join(' / ')}.`
          : ''
      }`;
    }
    if (args.waiting_for === 'external')
      return `When the turn ends, the session waits on ${waitingOn} until your next turn.${this.mergeWarning(session)}`;
    return 'When the turn ends, the session is idle.';
  }

  /** What to add to the answer to a wait when no merge message reaches the session, or ''. */
  private mergeWarning(session: SessionRecord): string {
    const askInstead =
      'and nothing else wakes you up, call end_turn again with "answer" and ask the owner to tell you.';
    if (!this.readsPullRequests() || !hearsOfMerges(this.store, this.sessions, session))
      return ` sessionhub cannot tell this session when a pull request merges. If you wait for a merge ${askInstead}`;
    const others = this.toldToOthers(session.id);
    // Only a direct child can send this session a message.
    const reports = ({ sessionId: id, hears }: (typeof others)[number]) => {
      const owner = this.store.getSession(id);
      return (
        hears && owner?.parentId === session.id && hearsOfMerges(this.store, this.sessions, owner)
      );
    };
    const labels = (ofChild: boolean) =>
      others
        .filter((other) => reports(other) === ofChild)
        .map(({ label }) => label)
        .join(', ');
    const [children, rest] = [labels(true), labels(false)];
    return [
      children &&
        ` A child session works on ${children}, and sessionhub tells only that session about a merge. It sends you a message when its work is finished.`,
      rest &&
        ` Another session also has ${rest}, and sessionhub tells only that session about a merge. If you wait for that merge ${askInstead}`,
    ].join('');
  }

  /**
   * Makes each end_turn call of the session that still runs stale, for a new prompt: its
   * check then stores no report and clears none.
   */
  newTurn(sessionId: string): void {
    this.clearArtifactFollowUp(sessionId);
    this.endTurns.set(sessionId, (this.endTurns.get(sessionId) ?? 0) + 1);
  }

  clearArtifactFollowUp(sessionId: string): void {
    this.pendingArtifactFollowUps.delete(sessionId);
  }

  interruptArtifactFollowUp(sessionId: string): void {
    if (this.pendingArtifactFollowUps.get(sessionId) === null)
      this.clearArtifactFollowUp(sessionId);
  }

  canPairWithQuestion(sessionId: string): boolean {
    return this.pendingArtifactFollowUps.get(sessionId) != null;
  }

  private takeProjectNote(sessionId: string): string | null {
    const note = this.projects.takeNote(sessionId, Date.now());
    if (note) this.interruptArtifactFollowUp(sessionId);
    return note;
  }

  /** The agent terminal of the session, which a reopen replaces, or null. */
  private agentRun(sessionId: string): string | null {
    return (
      this.store.terminalsOf(sessionId).find((terminal) => terminal.kind === 'agent')?.id ?? null
    );
  }

  /**
   * Stores the report once all pull requests have merged and the report accounts for other open work.
   */
  private async markDone(
    session: SessionRecord,
    args: z.infer<typeof toolSchemas.end_turn>,
    call: number,
    turn: GeminiTurn,
  ): Promise<string> {
    const run = this.agentRun(session.id);
    try {
      return await this.checkDone(session, args, call, run, turn);
    } catch (error) {
      // A failed check of the current call leaves no earlier "done" of the turn standing. A
      // call that a later one or a new run of the agent replaced leaves their state alone.
      const now = this.store.getSession(session.id);
      if (
        this.endTurns.get(session.id) === call &&
        (!turn || this.sessions.gemini.current(session.id)?.turn === turn) &&
        this.agentRun(session.id) === run &&
        now &&
        this.canReport(now)
      ) {
        this.dropDone(session.id);
        if (now.done) {
          this.store.updateSession(session.id, { done: null });
          this.notifier.changed('sessions');
        }
      }
      throw error;
    }
  }

  /** The project of the session, and whether the session holds a step of it. */
  private projectWork(sessionId: string): { projectId: string | null; holdsSteps: boolean } {
    const projectId = this.projects.projectOf(sessionId);
    const steps = projectId === null ? [] : this.projects.get(projectId).steps;
    return { projectId, holdsSteps: steps.some((step) => step.sessionId === sessionId) };
  }

  /**
   * The shared documents of the project that the session changed and did not share. Empty for
   * a session without a step, which accounts for nothing at Done.
   */
  private async unsharedDocuments(
    sessionId: string,
    roots: RootRef[],
    states: Promise<ReadonlyMap<string, PullRequestHead>>,
  ): Promise<SharedDocument[]> {
    const documents = this.projects.sharedDocuments(sessionId);
    if (!documents || documents.length === 0 || !this.projectWork(sessionId).holdsSteps) return [];
    const current = await states;
    const changed: SharedDocument[] = [];
    for (const { root, isGit } of roots) {
      const explained = this.store
        .explanationsOf(sessionId, root)
        .flatMap((change) => change.files.map((file) => join(root, file.path)));
      for (const { documents: found } of await changedDocuments(explained, documents))
        changed.push(...found);
      if (!isGit) continue;
      const files = await this.changes.pullRequestFiles(sessionId, root, current);
      const read = (file: PullRequestFile) => fileInCommit(root, file.commit, file.path);
      changed.push(...(await documentsChangedInGit(files, read, documents)));
    }
    return changed;
  }

  /**
   * The open work of the session for end_turn "done", the shared documents that it did not
   * share again, and the session record whose folders it read.
   */
  private async blockersOf(
    session: SessionRecord,
  ): Promise<{ blockers: DoneBlocker[]; documents: SharedDocument[]; current: SessionRecord }> {
    // ownRoots adds the worktrees that the session made to its folders: the check reads the
    // folders of the record that it returns.
    const own = await this.changes.ownRoots(session);
    const current = own.session;
    // A folder in or below a .git entry that git did not take as a repository is in a
    // repository whose metadata git cannot read: the check reports that repository.
    const roots = own.roots.flatMap((ref) => {
      if (ref.isGit) return [ref.root];
      const above = gitEntryAbove(ref.root);
      return above ? [above] : [];
    });
    const missing = [current.cwd, ...current.workspaces].filter((dir) => !existsSync(dir));
    const states = this.currentStates(session.id);
    const documents = await this.unsharedDocuments(session.id, own.roots, states);
    return {
      documents,
      blockers: await findDoneBlockers(this.store, this.changes, current, roots, missing, states),
      current,
    };
  }

  /**
   * The states of the unmerged pull requests of the session now: an agent often ends its turn right
   * after a merge, before the next poll. Empty when the code hosts do not answer in time.
   * Never rejects.
   */
  private async currentStates(sessionId: string): Promise<Map<string, PullRequestHead>> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<Map<string, PullRequestHead>>((resolve) => {
      timer = setTimeout(() => resolve(new Map()), STATES_MS);
      timer.unref();
    });
    const states = this.pullRequestStates(sessionId).catch((error: Error) => {
      process.stderr.write(`read of pull request states failed: ${error.message}\n`);
      return new Map<string, PullRequestHead>();
    });
    return Promise.race([states, late]).finally(() => clearTimeout(timer));
  }

  private async checkDone(
    session: SessionRecord,
    args: z.infer<typeof toolSchemas.end_turn>,
    call: number,
    run: string | null,
    turn: GeminiTurn,
  ): Promise<string> {
    const deadline = Date.now() + DONE_CHECK_MS;
    const folders = (record: SessionRecord | null) =>
      record ? JSON.stringify([record.cwd, ...record.workspaces]) : null;
    const leftOut = args.left_out ?? [];
    const { projectId, holdsSteps } = this.projectWork(session.id);
    const check = this.blockersOf(session).then(({ blockers, documents, current }) => ({
      blockers,
      documents,
      checked: folders(current),
    }));
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new RpcError(TOO_LONG, 'invalid')), DONE_CHECK_MS);
      timer.unref();
    });
    // The check can fail after the call gave up on it.
    check.catch(() => {});
    const { blockers, documents, checked } = await Promise.race([check, late]).finally(() =>
      clearTimeout(timer),
    );
    const refersTo = (item: (typeof leftOut)[number]) =>
      item.refers_to === undefined ? [] : [item.refers_to].flat();
    // Things that changed while git ran make this call stale.
    if (this.endTurns.get(session.id) !== call)
      throw new RpcError('a later end_turn call replaced this one', 'invalid');
    if (Date.now() > deadline) throw new RpcError(TOO_LONG, 'invalid');
    const now = this.store.getSession(session.id);
    if (!now || !this.canReport(now) || this.agentRun(session.id) !== run)
      throw new RpcError('the session stopped while the check ran', 'invalid');
    if (folders(now) !== checked)
      throw new RpcError(
        'the folders of the session changed while the check ran. Call end_turn again',
        'invalid',
      );
    const work = this.projectWork(session.id);
    if (work.projectId !== projectId || work.holdsSteps !== holdsSteps)
      throw new RpcError(
        'the project of the session changed while the check ran. Call end_turn again',
        'invalid',
      );
    const open = unexcused(blockers, leftOut.flatMap(refersTo));
    const { missing, answers } =
      projectId === null
        ? { missing: [], answers: [] }
        : reviewProject(
            this.projects.get(projectId),
            session.id,
            documents,
            args.project_review ?? [],
          );
    if (open.length > 0 || missing.length > 0)
      throw new RpcError(
        [
          'The work is not done:',
          ...open.map((blocker) =>
            blocker.requiredAction
              ? `- ${blocker.why} ${blocker.requiredAction}`
              : `- ${blocker.why} Finish it, or list it under left_out with refers_to "${blocker.key}".`,
          ),
          ...missing,
        ].join('\n'),
        'invalid',
      );
    const artifacts = this.store.artifactsOf([session.id]);
    const done: DoneReport = {
      delivered: (args.delivered ?? []).map(({ item, delivered, links }) => ({
        item,
        delivered,
        ...(links && links.length > 0
          ? { links: links.map((text) => readPhaseLink(text, artifacts)) }
          : {}),
      })),
      leftOut: leftOut.map((entry) => ({
        item: entry.item,
        reason: entry.reason,
        ...(entry.refers_to === undefined ? {} : { refersTo: refersTo(entry) }),
      })),
      ...(projectId !== null && answers.length > 0
        ? { projectReview: { projectId, answers } }
        : {}),
      summary: args.summary ?? '',
      at: Date.now(),
      clearedAt: null,
    };
    if (turn) {
      if (this.sessions.gemini.current(session.id)?.turn !== turn)
        throw new RpcError('Gemini has no active turn for this report.', 'invalid');
      turn.done = done;
    } else {
      this.store.updateSession(session.id, { done });
      this.notifier.changed('sessions');
    }
    return 'When the turn ends, the session shows as done with your report, until a new prompt starts the next turn.';
  }

  /** Antigravity shares both process and environment across unrelated conversations. */
  resolveCaller(caller: McpCaller): SessionRecord {
    if (caller.gemini) {
      const { rootConversationId, conversationId } = caller.gemini;
      const launch =
        rootConversationId === conversationId && this.sessions.gemini.find(rootConversationId);
      if (!launch)
        throw new RpcError(
          'Sessionhub cannot identify a live Gemini conversation.',
          'unknown_session',
        );
      return this.sessions.get(launch.sessionId);
    }
    if (caller.sessionEnv) {
      const session = this.store.getSession(caller.sessionEnv);
      if (session && this.sessions.gemini.ownsSession(session.id))
        throw new RpcError('Gemini requests need a conversation ID.', 'unknown_session');
      if (session) return session;
    }
    const match = this.store
      .listSessions()
      .filter(
        (session) =>
          session.state !== 'ended' &&
          session.state !== 'archived' &&
          session.ancestors.includes(caller.parentPid) &&
          !this.sessions.gemini.ownsSession(session.id),
      )
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (!match) {
      throw new RpcError(
        'sessionhub does not know this session yet. Its hooks report it after the first prompt; try again then.',
        'unknown_session',
      );
    }
    return match;
  }

  async call(caller: McpCaller, tool: string, rawArgs: unknown): Promise<string> {
    if (!(tool in toolSchemas)) throw new RpcError(`unknown tool ${tool}`, 'invalid');
    const name = tool as ToolName;
    const parsed = toolSchemas[name].safeParse(rawArgs ?? {});
    if (!parsed.success) throw new RpcError(parsed.error.message, 'invalid');
    const session = this.resolveCaller(caller);
    this.projects.reviews.observeConversation(session.id, session.agentSessionId);
    if (
      this.projects.reviews.isReviewer(session.id) &&
      ![
        'read_status',
        'read_project',
        'read_step',
        'read_design',
        'read_decision',
        'search_project',
        'review_decision',
        'end_turn',
      ].includes(name)
    )
      throw new RpcError(
        'A decision reviewer can only read the project and return its verdict.',
        'invalid',
      );
    if (Object.hasOwn(designTools, name)) {
      const data = await this.designTool(
        session,
        name as keyof typeof designTools,
        parsed.data as never,
      );
      const note =
        name === 'read_change' || name === 'publish_project'
          ? null
          : this.takeProjectNote(session.id);
      const wire = wireKeys(data);
      return JSON.stringify(note ? { ...(wire as object), notice: note } : wire, null, 2);
    }
    const result = await this.run(
      name as Exclude<ToolName, keyof typeof designTools>,
      session,
      parsed.data as never,
    );
    if (
      name === 'end_turn' &&
      this.projects.reviews.isReviewer(session.id) &&
      (!session.hooksSeen || !this.sessions.tracksTurns(session.id))
    )
      this.projects.reviews.end(session.id);
    // read_project reads the change itself, and clears the mark.
    if (name === 'read_project') return result;
    const note = this.takeProjectNote(session.id);
    return note === null ? result : `${result}\n${note}`;
  }

  private async designTool(session: SessionRecord, name: keyof typeof designTools, args: never) {
    const id = this.projectIdOf(session);
    const view = this.projects.get(id);
    const reader = new DesignReader(view);
    const a = args as {
      step_id: string;
      section_id: string;
      decision_id: string;
      revision?: number;
      change_id: string;
      query: string;
      path: string;
      file_id?: string;
      expected_version?: number;
    };
    switch (name) {
      case 'read_step':
        return reader.step(a.step_id);
      case 'read_design':
        return reader.section(a.section_id, a.revision);
      case 'read_decision':
        return reader.decision(a.decision_id, a.revision);
      case 'search_project':
        return { matches: reader.search(a.query) };
      case 'read_change':
        return this.projects.updates.read(id, session.id, a.change_id);
      case 'share_project_file':
        return this.projects.share(
          { projectId: id, path: a.path, fileId: a.file_id, expectedVersion: a.expected_version },
          session.id,
        );
      default: {
        const result = this.projects.review(id, designCommand(name, args), session.id);
        if (result?.status === 'pending' || result?.outcome?.mode === 'autonomous')
          this.clearArtifactFollowUp(session.id);
        if (result)
          return {
            decisionId: result.id,
            revision: result.revision,
            status: result.status,
            affected: result.affected,
            ...(result.reviewing && {
              reviewing: true,
              ...(result.sessionId === session.id && {
                next: !this.projects.reviews.canWait(session)
                  ? 'Sessionhub cannot resume this session automatically. Keep to the current design and check read_decision for the verdict.'
                  : 'Keep to the current design. If blocked, call end_turn with waiting_for "external", waiting_on and this decision ID in delegated_decision_id. Autopilot resumes you after the verdict.',
              }),
            }),
            ...(result.outcome?.mode && { outcome: result.outcome }),
          };
        const published = name === 'publish_project' && view.design?.publicationId;
        return new DesignReader(
          published ? this.projects.publication(id) : this.projects.get(id),
        ).overview();
      }
    }
  }

  private async run(
    name: Exclude<ToolName, keyof typeof designTools>,
    session: SessionRecord,
    args: never,
  ): Promise<string> {
    switch (name) {
      case 'read_status': {
        const review = this.projects.reviews.of(session.id);
        if (review)
          return `You are the decision reviewer for ${review.decisionId}, revision ${review.revision}. Read the proposal and return a verdict with review_decision. You have no project step to report.`;
        if (this.projects.reviews.isReviewer(session.id)) return 'This decision review has ended.';
        return this.readStatus(session);
      }
      case 'report_status':
        return this.reportStatus(session, args);
      case 'read_project':
        return this.readProject(session);
      case 'propose_plan_change':
        return this.proposePlanChange(session, args);
      case 'read_explanations':
        return this.readExplanations(session, args);
      case 'explain_changes':
        return this.explainChanges(session, args);
      case 'link_tests':
        return this.linkTests(session, args);
      case 'report_coverage':
        return this.reportCoverage(session, args);
      case 'add_artifact':
        return this.addArtifact(session, args);
      case 'show_artifacts':
        return this.showArtifacts(session, args);
      case 'reply_to_comment':
        return this.replyToComment(session, args);
      case 'propose_review_comments':
        return proposeComments(
          this.store,
          this.notifier,
          session,
          args as z.infer<typeof toolSchemas.propose_review_comments>,
          this.storeProposals,
        );
      case 'update_review_comment': {
        const { comment_id, text_id, body } = args as z.infer<
          typeof toolSchemas.update_review_comment
        >;
        if (!this.updateDiscussed)
          throw new RpcError('This tool works only in a review session.', 'invalid');
        return this.updateDiscussed(session.id, comment_id, text_id, body);
      }
      case 'write_update': {
        const { entries } = args as z.infer<typeof toolSchemas.write_update>;
        if (!this.writeUpdate)
          throw new RpcError('This tool works only in a review session.', 'invalid');
        return this.writeUpdate(session.id, entries);
      }
      case 'assess_review':
        if (!this.assessReview)
          throw new RpcError('This tool works only in a review session.', 'invalid');
        return this.assessReview(session.id, args as z.infer<typeof toolSchemas.assess_review>);
      case 'resolve_owner_question':
        return this.resolveOwnerQuestion(session, args);
      case 'ask_owner':
        return this.askOwner(session, args);
      case 'spawn_session':
        return this.spawnSession(session, 'child', args);
      case 'spawn_independent_session':
        return this.spawnSession(session, 'independent', args);
      case 'send_to_session':
        return this.sendToSession(session, args);
      case 'declare_workspace':
        return this.declareWorkspace(session, args);
      case 'name_session':
        return this.nameSession(session, args);
      case 'read_theme':
        return this.themes.read();
      case 'propose_theme':
        return this.themes.propose(session, args);
      case 'end_turn':
        return this.endTurn(session, args);
    }
  }

  /**
   * The current report as JSON, in the shape that report_status takes, with the project of a
   * project session and the sessions that send_to_session reaches.
   */
  private readStatus(session: SessionRecord): string {
    const status = this.store.getStatus(session.id);
    const pending = this.store
      .pendingQuestions(session.id)
      .map(({ key, ref, commentId, question, askedAt }) => ({
        key,
        ref,
        comment_id: commentId,
        question,
        asked_at: askedAt,
      }));
    const context = {
      ...this.projectField(session),
      ...familyFields(this.store, session),
      ...(pending.length ? { pending_questions: pending } : {}),
    };
    if (!status) {
      const none = 'No status yet. report_status writes the first one.';
      return Object.keys(context).length > 0
        ? `${none}\n${JSON.stringify(context, null, 2)}`
        : none;
    }
    const artifacts = this.store.artifactsOf([session.id]);
    omitSourceLinks(status.phases, artifacts);
    return JSON.stringify(
      {
        summary: status.summary,
        phases: status.phases.map((phase) => ({
          ...toolStep(phase, artifacts),
          ...(phase.items ? { items: phase.items.map((item) => toolStep(item, artifacts)) } : {}),
        })),
        ...(status.diagram === null ? {} : { diagram: status.diagram }),
        ...(status.briefing ? { briefing: toBriefingArgs(status.briefing) } : {}),
        reportedAt: new Date(status.at).toISOString(),
        ...context,
      },
      null,
      2,
    );
  }

  private reportStatus(
    session: SessionRecord,
    args: z.infer<typeof toolSchemas.report_status>,
  ): string {
    const artifacts = this.store.artifactsOf([session.id]);
    const linkable = artifacts.filter((a) => !a.path || !isSourceFile(a.path));
    const reported = (args.phases ?? []).map((phase) => ({
      ...modelStep(phase, linkable),
      ...(phase.items ? { items: phase.items.map((item) => modelStep(item, linkable)) } : {}),
    }));
    const previous = this.store.getStatus(session.id);
    const history = keepPhaseHistory(previous?.phases ?? [], reported);
    const kept = history.kept;
    const omittedSource = omitSourceLinks(history.phases, artifacts);
    const { phases, refused } = linkPhases(this.projects, this.store, session, history.phases);
    const review = isReviewSession(this.store, session.id);
    const briefing = args.briefing && review ? toBriefing(args.briefing) : null;
    this.store.setStatus(session.id, args.summary, phases, args.diagram ?? null, briefing);
    overviewChanged(this.notifier, this.store, session.id);
    // Open work that the done report does not account for ends the done state.
    const current = this.store.getSession(session.id);
    const done =
      current?.done ??
      (current?.agent === 'gemini' ? this.sessions.gemini.activeTurn(session.id)?.done : undefined);
    if (
      current &&
      done &&
      this.canReport(current) &&
      done.clearedAt === null &&
      unexcused(
        openStatus(this.store, session),
        done.leftOut.flatMap((item) => item.refersTo ?? []),
      ).length > 0
    ) {
      this.dropDone(session.id);
      this.store.updateSession(session.id, { done: null });
      this.notifier.changed('sessions');
    }
    const linked = new Set(
      phases
        .flatMap((phase) => [phase, ...(phase.items ?? [])])
        .flatMap((step) => phaseLinks(step).map((link) => ('url' in link ? link.url : null))),
    );
    const unlinked = artifacts
      // Only those added since the last report, so that the note comes once, when the
      // pull request is new, and not in each reply of a long session.
      .filter(
        (artifact) =>
          artifact.kind === 'pr' &&
          artifact.url &&
          !linked.has(artifact.url) &&
          (previous === null || artifact.createdAt > previous.at),
      )
      .map((artifact) => artifact.url);
    return [
      'Status recorded.',
      ...(omittedSource
        ? [
            'Skipped source file links. Use explain_changes for code and link only results the owner needs to open.',
          ]
        : []),
      ...(kept.length > 0
        ? [
            `Kept from the earlier report, because this one left them out: ${kept.join('; ')}. Send them in your next report.`,
          ]
        : []),
      ...(unlinked.length > 0
        ? [
            `No phase or step links these pull requests of the session: ${unlinked.join(', ')}. Put each in the links of the phase or step that holds the work.`,
          ]
        : []),
      ...(args.briefing && !review
        ? [
            'The briefing was not recorded: only a review session reports one. Put what matters in the summary.',
          ]
        : []),
      ...refused,
    ].join('\n');
  }

  /** The project of the session as JSON. Counts as a read for the change note. */
  private readProject(session: SessionRecord): string {
    const projectId = this.projectIdOf(session);
    const view = this.projects.get(projectId);
    this.projects.markRead(session.id);
    // A step keeps the artifact links of a session that held it before.
    const writers = this.store.projectWriters(projectId);
    const artifacts = this.store.artifactsOf([...new Set([...view.sessionIds, ...writers])]);
    const titleOf = (sessionId: string | null) =>
      sessionId === null ? null : (this.store.getSession(sessionId)?.title ?? sessionId);
    const waitText = ({ stepId, title, open, reason, by }: StepWaitRow) => ({
      step_id: stepId,
      step: title,
      open,
      reason,
      by: by === null ? 'the owner' : titleOf(by),
    });
    return JSON.stringify(
      {
        project: { name: view.project.name, summary: view.project.summary },
        ...(view.autopilot?.enabled && { decision_mode: view.autopilot.decisionMode ?? 'manual' }),
        ...(wireKeys(new DesignReader(view).overview()) as object),
        ...(view.design &&
          (this.projects.mirror?.searchLocation(projectId) ?? { directory_status: 'unavailable' })),
        unread_changes: this.projects.updates.unread(session.id),
        steps: view.steps.map((step) => ({
          id: step.id,
          title: step.title,
          state: step.state,
          session: titleOf(step.sessionId),
          mine: step.sessionId === session.id,
          ...(isReadyStep(step, view.steps) && !view.starting?.includes(step.id)
            ? { ready: true }
            : {}),
          ...(step.waits ? { waits_for: stepWaits(step, view.steps).map(waitText) } : {}),
          dependencies_declared: step.dependenciesDeclared,
          repository: step.repository,
          links: step.links.flatMap((link) => phaseLinkText(link, artifacts) ?? []),
        })),
        ...(view.recommended?.length
          ? {
              recommended: view.recommended.map(({ stepIds, reason, by }) => ({
                step_ids: stepIds,
                reason,
                by: by === null ? 'the owner' : titleOf(by),
              })),
            }
          : {}),
        sessions: view.sessionIds.flatMap((id) => {
          const member = this.store.getSession(id);
          return member
            ? [{ id, title: member.title, state: member.state, mine: id === session.id }]
            : [];
        }),
        repositories: view.repositories,
        pending: view.pending.map((pending) => pendingText(pending, titleOf)),
      },
      null,
      2,
    );
  }

  private proposePlanChange(
    session: SessionRecord,
    args: z.infer<typeof toolSchemas.propose_plan_change>,
  ): string {
    const projectId = this.projectIdOf(session);
    const view = this.projects.get(projectId);
    if (this.projects.discussions.of(session.id))
      throw new RpcError('Discussion sessions can only read the plan.', 'invalid');
    const result = this.projects.changePlan({
      projectId,
      changes: inCallOrder(
        args.changes.map((change) => agentPlanChange(change, args.reason)),
        view.steps.map((step) => step.id),
      ),
      reason: args.reason,
      sessionId: session.id,
    });
    if (!result.applied) {
      this.clearArtifactFollowUp(session.id);
      return stopText(result.pending);
    }
    const known = new Set(view.steps.map((step) => step.id));
    const added = this.projects.get(projectId).steps.filter((step) => !known.has(step.id));
    return [
      'The plan changed.',
      ...added.map((step) => `Added step ${step.id}: ${step.title}`),
      ...result.skipped,
    ].join('\n');
  }

  private visibleProject(session: SessionRecord): string | null {
    if (session.state === 'archived') return null;
    return (
      this.projects.projectOf(session.id) ??
      this.projects.reviews.of(session.id)?.projectId ??
      this.projects.discussions.of(session.id)?.projectId ??
      null
    );
  }

  /** The `project` field of read_status, with the id and name, left out outside a project. */
  private projectField(session: SessionRecord): { project?: { id: string; name: string } } {
    const projectId = this.visibleProject(session);
    const project = projectId === null ? null : this.store.project(projectId);
    return project ? { project: { id: project.id, name: project.name } } : {};
  }

  /** The project of the session. Fails for a session outside a project. */
  private projectIdOf(session: SessionRecord): string {
    const projectId = this.visibleProject(session);
    if (projectId === null) throw new RpcError('This session is not in a project.', 'invalid');
    return projectId;
  }

  private async readExplanations(
    session: SessionRecord,
    args: z.infer<typeof toolSchemas.read_explanations>,
  ): Promise<string> {
    const root = await this.changes.rootOf(session, args.root);
    const explanations = this.store.explanationsOf(session.id, root);
    if (explanations.length === 0)
      return `No explanation yet for ${root}. explain_changes writes the first one.`;
    const changes: z.infer<typeof toolSchemas.explain_changes>['changes'] = explanations.map(
      ({ title, summary, files }) => ({
        title,
        summary,
        files: files.map(({ path, readOrder, note }) => ({ path, read_order: readOrder, note })),
      }),
    );
    return JSON.stringify({ root, changes }, null, 2);
  }

  private async explainChanges(
    session: SessionRecord,
    args: z.infer<typeof toolSchemas.explain_changes>,
  ): Promise<string> {
    const root = await this.changes.rootOf(session, args.root);
    this.store.replaceExplanations(
      session.id,
      root,
      args.changes.map((change) => ({
        title: change.title,
        summary: change.summary,
        files: change.files.map((file) => ({
          path: repoPath(root, file.path),
          readOrder: file.read_order,
          note: file.note,
        })),
      })),
    );
    changesChanged(this.notifier, this.store, session.id);
    const files = args.changes.reduce((count, change) => count + change.files.length, 0);
    return `Recorded ${args.changes.length} changes covering ${files} files.${this.titleQuestion(session.id)}`;
  }

  private async linkTests(
    session: SessionRecord,
    args: z.infer<typeof toolSchemas.link_tests>,
  ): Promise<string> {
    const root = await this.changes.rootOf(session, args.root);
    const coveragePath = args.coverage_file ? resolve(root, args.coverage_file) : null;
    const codePath = repoPath(root, args.code_path);
    const testPath = repoPath(root, args.test_path);
    this.store.upsertTestLink(session.id, {
      root,
      codePath,
      testPath,
      notes: args.tests.map((test) => ({ line: test.line, text: test.text })),
      coveragePath,
    });
    let result = `Linked ${testPath} to ${codePath}.`;
    if (coveragePath) {
      const { coverage } = await readCoverage(root, coveragePath);
      const { files } = await this.changes.workspaceDiff(
        root,
        await pullRequestBase(this.store, session.id, root),
      );
      const file = files.find((candidate) => candidate.path === codePath);
      const changed = file ? addedLines(file) : [];
      const ran = new Set(coverage[codePath]?.ran ?? []);
      const confirmed = changed.length === 0 ? ran.size > 0 : changed.some((line) => ran.has(line));
      this.store.setTestLinkCheck(
        session.id,
        root,
        codePath,
        testPath,
        confirmed ? 'confirmed' : 'missed',
      );
      result += confirmed
        ? ' The coverage report shows that the tests run the changed code.'
        : ' The coverage report shows that the tests do not run the changed lines of this file.';
    }
    changesChanged(this.notifier, this.store, session.id);
    return result;
  }

  private async reportCoverage(
    session: SessionRecord,
    args: z.infer<typeof toolSchemas.report_coverage>,
  ): Promise<string> {
    const root = await this.changes.rootOf(session, args.root);
    const path = resolve(root, args.path);
    const { format, coverage } = await readCoverage(root, path);
    const fileTimes: Record<string, number> = {};
    for (const file of Object.keys(coverage)) {
      try {
        fileTimes[file] = statSync(join(root, file)).mtimeMs;
      } catch {
        // A file in the report that no longer exists cannot turn stale.
      }
    }
    this.store.addCoverage(session.id, { root, path, format, fileTimes, lines: coverage });
    changesChanged(this.notifier, this.store, session.id);
    return `Read a ${format} report with ${Object.keys(coverage).length} files.`;
  }

  private addArtifact(
    session: SessionRecord,
    args: z.infer<typeof toolSchemas.add_artifact>,
  ): string {
    if (!args.url && !args.path) throw new RpcError('give a url or a path', 'invalid');
    if (args.url && !/^https?:\/\//i.test(args.url))
      throw new RpcError('give an http or https link as the url', 'invalid');
    const { created } = this.store.addArtifact(session.id, {
      ...args,
      ...(args.path ? { path: resolve(session.cwd, args.path) } : {}),
    });
    if (created) this.store.addActivity(session.id, `Added ${args.title}`);
    if (
      created &&
      args.kind === 'pr' &&
      args.url &&
      this.sessions.stopReason(session.id) !== 'Stopped' &&
      endDoneForPullRequest(this.store, session.id, (id) => this.dropDone(id))
    )
      this.notifier.changed('sessions');
    overviewChanged(this.notifier, this.store, session.id);
    if (args.kind === 'pr' || args.kind === 'issue')
      gitChanged(this.notifier, this.store, session.id);
    const reply = created ? 'Artifact added.' : 'The artifact is already registered.';
    return args.kind === 'pr' ? `${reply}${this.titleQuestion(session.id)}` : reply;
  }

  /**
   * A line for the end of a reply that asks if the title still names the work. A session gets
   * it once. Empty when the title is settled, when the owner chose it, or in a review session.
   */
  private titleQuestion(sessionId: string): string {
    const session = this.store.getSession(sessionId);
    if (
      !session ||
      session.titleSettled ||
      session.titleBy === 'owner' ||
      isReviewSession(this.store, sessionId)
    )
      return '';
    this.store.updateSession(sessionId, { titleSettled: true });
    return `\nThis session is still named "${plainTitle(session)}". If that no longer names the work, call name_session.`;
  }

  private showArtifacts(
    session: SessionRecord,
    args: z.infer<typeof toolSchemas.show_artifacts>,
  ): string {
    const registered = this.store.artifactsOf([session.id]);
    const find = (name: string) =>
      registered.find(({ url }) => url === name) ??
      registered.find(({ path }) => path !== null && path === resolve(session.cwd, name));
    const unknown = args.artifacts.filter((name) => !find(name));
    if (unknown.length > 0)
      throw new RpcError(
        `this session has no artifact ${unknown.join(', ')}. Add it with add_artifact first.`,
        'invalid',
      );
    const ids = new Set(args.artifacts.map((name) => find(name)!.id));
    this.store.setArtifactRequest(session.id, [...ids], args.note ?? null);
    this.pendingArtifactFollowUps.set(session.id, null);
    this.notifier.changed('overview', session.id);
    return 'The artifacts stay marked until the owner marks the request as read or you replace it.';
  }

  private replyToComment(
    session: SessionRecord,
    args: z.infer<typeof toolSchemas.reply_to_comment>,
  ): Promise<string> {
    return this.threads.agentReply(session.id, args.comment_id, args.text, args.resolved ?? false);
  }

  private askOwner(session: SessionRecord, args: z.infer<typeof toolSchemas.ask_owner>): string {
    this.threads.askOwner(session.id, args.comment_id, args.question);
    return 'The owner sees your question in the Git tab. Do not repeat it with end_turn. If the owner answers in the terminal, use read_status and resolve_owner_question.';
  }

  private resolveOwnerQuestion(
    session: SessionRecord,
    args: z.infer<typeof toolSchemas.resolve_owner_question>,
  ): string {
    this.threads.resolveOwnerQuestion(session.id, args.comment_id, args.asked_at);
    return 'The terminal answer cleared the question. Nothing was posted or resolved on the code host.';
  }

  private async spawnSession(
    session: SessionRecord,
    relation: 'child' | 'independent',
    args: z.infer<typeof toolSchemas.spawn_session>,
  ): Promise<string> {
    const agent = this.sessions.agentForSpawn(session, args.agent);
    const copyWarnings: string[] = [];
    const started = await this.sessions.create(
      {
        cwd: args.cwd,
        agent,
        prompt: args.prompt,
        ...(relation === 'child'
          ? {
              parentId: session.id,
              ...(session.projectId ? { projectId: session.projectId } : {}),
            }
          : {}),
        ...(args.title ? { title: args.title } : {}),
        ...(args.model !== undefined ? { model: args.model } : {}),
        warnIfWorktreeInUse: relation === 'independent',
      },
      'agent',
      relation === 'child' ? {} : { siblingOf: session.id, copyWarnings },
    );
    const model = started.model ? ` and the model ${started.model}` : '';
    return [
      `Started session ${started.id} in ${started.cwd} with ${started.agent}${model}.`,
      ...copyWarnings,
    ].join('\n');
  }

  private async sendToSession(
    session: SessionRecord,
    args: z.infer<typeof toolSchemas.send_to_session>,
  ): Promise<string> {
    if (!args.text.trim()) throw new RpcError('the message is empty', 'invalid');
    if (Buffer.byteLength(args.text) > PROMPT_LIMIT_BYTES)
      throw new RpcError(
        `the message must not be larger than ${PROMPT_LIMIT_BYTES} bytes`,
        'invalid',
      );
    const { parent, children } = familyOf(this.store, session);
    const targets = parent ? [parent, ...children] : children;
    const target = args.session_id
      ? targets.find((candidate) => candidate.id === args.session_id)
      : parent;
    if (!target) {
      const list = targets.map(sessionLabel).join(', ') || 'none';
      const reason = args.session_id
        ? `${args.session_id} is not your parent or one of your direct child sessions`
        : 'this session has no parent that runs';
      throw new RpcError(`${reason}. Sessions you can reach: ${list}.`, 'invalid');
    }
    const deadline = Date.now() + MESSAGE_TIMEOUT_MS;
    const controller = new AbortController();
    const ready = () => !controller.signal.aborted && Date.now() < deadline;
    const result = Promise.withResolvers<boolean>();
    let submitting = false;
    const timer = setTimeout(() => {
      controller.abort();
      result.resolve(false);
    }, MESSAGE_TIMEOUT_MS).unref();
    const deliver = async () => {
      await this.sessions.refreshAgents();
      if (!ready()) return false;
      return this.sessions.deliverToAgent(
        target.id,
        `[sessionhub message from session ${sessionLabel(session)}]\n${args.text}`,
        {
          label: { from: 'session', purpose: 'a message between sessions' },
          signal: controller.signal,
          ready,
          canSubmit: ready,
          beforeSubmit: () => {
            submitting = true;
          },
          onInboxRejected: () => {
            submitting = false;
          },
          onSubmitted: () => result.resolve(true),
        },
      );
    };
    try {
      if (!(await Promise.race([deliver(), result.promise]))) {
        if (!submitting && !ready())
          throw new RpcError('The message expired before delivery. You can retry.', 'invalid');
        throw new RpcError(
          `Could not confirm delivery to session ${sessionLabel(target)}. Check the target before retrying.`,
          'invalid',
        );
      }
    } finally {
      clearTimeout(timer);
    }
    this.store.addActivity(session.id, `Sent a message to "${plainTitle(target)}"`);
    this.store.addActivity(target.id, `Message from "${plainTitle(session)}"`);
    overviewChanged(this.notifier, this.store, session.id);
    overviewChanged(this.notifier, this.store, target.id);
    return `Sent the message to session ${sessionLabel(target)}.`;
  }

  private nameSession(
    session: SessionRecord,
    args: z.infer<typeof toolSchemas.name_session>,
  ): string {
    return this.sessions.nameByAgent(session.id, args.title)
      ? `Named the session "${args.title.trim()}".`
      : `The owner named this session "${session.title}", so the title stays.`;
  }

  private async declareWorkspace(
    session: SessionRecord,
    args: z.infer<typeof toolSchemas.declare_workspace>,
  ): Promise<string> {
    // The record runs in the same step as the check of the cleanups, so a cleanup that
    // starts later sees the declared folder.
    return this.sessions.withFolderInUse(resolve(session.cwd, args.path), (path) => {
      const { workspaces } = this.store.getSession(session.id)!;
      if (!workspaces.includes(path)) {
        this.store.updateSession(session.id, { workspaces: [...workspaces, path] });
        this.store.addActivity(
          session.id,
          `Also works in ${path}${args.purpose ? `: ${args.purpose}` : ''}`,
        );
      }
      changesChanged(this.notifier, this.store, session.id);
      return `Recorded ${path}.`;
    });
  }
}

type ToolStep = {
  title: string;
  state: PhaseState;
  note?: string | undefined;
  pull_request?: string | undefined;
  links?: string[] | undefined;
  step_id?: string | undefined;
};

type ToolPlanChange = z.infer<typeof toolSchemas.propose_plan_change>['changes'][number];

/**
 * A change of propose_plan_change with the keys of the project. A wait or a recommendation
 * without its own reason gets the reason of the call.
 */
function agentPlanChange(change: ToolPlanChange, reason: string): AgentPlanChange {
  switch (change.kind) {
    case 'summary':
      return change;
    case 'add':
      return {
        kind: 'add',
        title: change.title,
        ...(change.after === undefined ? {} : { after: change.after }),
        sessionId: change.session_id ?? null,
      };
    case 'rename':
      return { kind: 'rename', stepId: change.step_id, title: change.title };
    case 'move':
      return { kind: 'move', stepId: change.step_id, after: change.after };
    case 'assign':
      return { kind: 'assign', stepId: change.step_id, sessionId: change.session_id };
    case 'remove':
      return { kind: 'remove', stepId: change.step_id };
    case 'declare':
      return {
        kind: 'declare',
        stepId: change.step_id,
        waitsFor: change.waits_for,
        repository: change.repository,
      };
    case 'wait':
      return {
        kind: 'wait',
        stepId: change.step_id,
        on: change.on,
        reason: change.reason ?? reason,
      };
    case 'unwait':
      return { kind: 'unwait', stepId: change.step_id, on: change.on };
    case 'recommend':
      return { kind: 'recommend', stepIds: change.step_ids, reason: change.reason ?? reason };
    case 'unrecommend':
      return { kind: 'unrecommend', stepId: change.step_id };
  }
}

/** A pending plan change as read_project shows it, with the changes in the shape that propose_plan_change takes. */
function pendingText(
  pending: PendingPlanChange,
  titleOf: (sessionId: string | null) => string | null,
) {
  return {
    id: pending.id,
    reason: pending.reason,
    requested_by: titleOf(pending.requestedBy),
    changes: pending.changes.map((change) => {
      switch (change.kind) {
        case 'summary':
          return change;
        case 'add':
          return {
            kind: 'add',
            title: change.title,
            after: change.after,
            session_id: change.sessionId,
          };
        case 'rename':
          return { kind: 'rename', step_id: change.stepId, title: change.title };
        case 'move':
          return { kind: 'move', step_id: change.stepId, after: change.after };
        case 'assign':
          return { kind: 'assign', step_id: change.stepId, session_id: change.sessionId };
        case 'remove':
          return { kind: 'remove', step_id: change.stepId };
        case 'declare':
          return {
            kind: 'declare',
            step_id: change.stepId,
            waits_for: change.waitsFor,
            repository: change.repository,
          };
        case 'wait':
          return {
            kind: 'wait',
            step_id: change.stepId,
            on: change.on,
            reason: change.reason,
          };
        case 'unwait':
          return { kind: 'unwait', step_id: change.stepId, on: change.on };
        case 'recommend':
          return { kind: 'recommend', step_ids: change.stepIds, reason: change.reason };
        case 'unrecommend':
          return { kind: 'unrecommend', step_id: change.stepId };
      }
    }),
    touches: pending.touches.map((touch) => ({
      step_id: touch.stepId,
      step: touch.stepTitle,
      session: touch.sessionTitle,
      state: touch.state,
      phases_done: touch.phasesDone,
      phases_total: touch.phasesTotal,
    })),
  };
}

/** A phase or step as report_status takes it, without its steps. */
function toolStep(step: PhaseItem, artifacts: Artifact[]): ToolStep {
  const links = phaseLinks(step).flatMap((link) => phaseLinkText(link, artifacts) ?? []);
  return {
    title: step.title,
    state: step.state,
    ...(step.note === undefined ? {} : { note: step.note }),
    ...(links.length > 0 ? { links } : {}),
    ...(step.stepId === undefined ? {} : { step_id: step.stepId }),
  };
}

/**
 * A phase or step as the store keeps it, without its steps. `pull_request` is one more
 * link, after `links`, unless `links` has it.
 */
function modelStep(
  { title, state, note, pull_request, links = [], step_id }: ToolStep,
  artifacts: Artifact[],
): PhaseItem {
  const texts = [...new Set([...links, ...(pull_request === undefined ? [] : [pull_request])])];
  const read = texts.map((text) => readPhaseLink(text, artifacts));
  const pullRequest = firstPullRequest(read);
  return {
    title,
    state,
    ...(note === undefined ? {} : { note }),
    ...(read.length > 0 ? { links: read } : {}),
    ...(pullRequest === undefined ? {} : { pullRequest }),
    ...(step_id === undefined ? {} : { stepId: step_id }),
  };
}
