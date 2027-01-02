import { isDeepStrictEqual } from 'node:util';
import { omitSourceLinks } from '../agents/phase-links.ts';
import { applyDesignCommand } from './design-rules.ts';
import { chooseSteps, waitRefusal, waitsOutside } from './start-steps.ts';
import { ProjectMirror } from './project-mirror.ts';
import { answerAlert, decisionAlert, planChangeAlert, waitingItems } from './project-alerts.ts';
import { ProjectUpdates } from './project-updates.ts';
import { ProposalNotes } from './proposal-notes.ts';
import { DecisionReviews } from './decision-reviews.ts';
import { asksAgent, DiscussionAgent } from './discussion-agent.ts';
import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import type {
  ParamsOf,
  DesignCommand,
  ProjectDecision,
  ProjectDesign,
  ProjectFile,
  PendingPlanChange,
  PlanChange,
  PlanChangeResult,
  Project,
  ProjectAlert,
  ProjectView,
  ResultOf,
} from '@sessionhub/protocol';
import {
  emptyProjectDesign,
  changeAnswerMessage,
  isFreeStep,
  phaseLinks,
  PROJECT_CHANGED_NOTE,
  RpcError,
} from '@sessionhub/protocol';
import type { SessionService } from '../sessions/session-service.ts';
import type { Store } from '../store/store.ts';
import type { Identity } from './identity.ts';
import {
  applyEvent,
  type AppliedPlanChange,
  type ProjectEvent,
  type ProjectEventBody,
  type ProjectState,
} from './project-events.ts';
import { decide, type Actor, type Decision, type ProjectRequest } from './project-rules.ts';
import { stepTitles, stillApplying, touchesOf } from './plan-changes.ts';

const MAX_NAME_LENGTH = 200;
/** A session gets at most one change note in this time. */
const NOTE_INTERVAL_MS = 60_000;

/** The actor of a change that the owner asks for in the app. */
const APP: Omit<Actor, 'memberId'> = { sessionId: null, confirmed: [] };

/** Free steps that one start of a session holds until the session exists. */
export interface StepReservation {
  title: string;
  prompt: string;
  /** Why the session can no longer take the steps, or null. */
  problem(): RpcError | null;
  /** Gives the steps to the session, which is in the project. Call only without a `problem`. */
  take(sessionId: string): void;
  /** Ends the reservation of a start that failed, and frees the steps that its session took. */
  cancel(): void;
}

export interface ProjectServiceOptions {
  store: Store;
  identity: Identity;
  sessions: SessionService;
  notify: (topic: 'projects' | 'sessions') => void;
  prepareDecisionAnswer?: (
    projectId: string,
    decision: ProjectDecision,
  ) => (() => void) | undefined;
  /** Takes each alert once, when an agent leaves something in a project that waits for the owner. */
  alert?: (alert: ProjectAlert) => void;
  now?: () => number;
  stateDir?: string;
}

/**
 * The projects of this daemon. Each project is a log of events. Each edit goes through
 * `request`, which tests it with `decide` and appends its event. A method that is not built
 * yet fails with the code `unavailable`.
 */
export class ProjectService {
  private readonly store: Store;
  private readonly identity: Identity;
  private readonly sessions: SessionService;
  private readonly notify: (topic: 'projects' | 'sessions') => void;
  private readonly prepareDecisionAnswer: ProjectServiceOptions['prepareDecisionAnswer'];
  private readonly alert: (alert: ProjectAlert) => void;
  private readonly now: () => number;
  /** The sessions whose project changed since their agent last read it. */
  private readonly changed = new Set<string>();
  private readonly deliveries = new Map<string, { at: number }>();
  /** The free steps on which a session starts now. A restart of the daemon ends each start. */
  private readonly startingSteps = new Set<string>();
  private readonly reservations = new Map<string, number>();

  readonly mirror?: ProjectMirror;
  readonly updates: ProjectUpdates;
  private readonly proposals: ProposalNotes;
  readonly discussions: DiscussionAgent;
  readonly reviews: DecisionReviews;
  constructor(options: ProjectServiceOptions) {
    this.reviews = new DecisionReviews(options.store, options.sessions, (id, d, r) =>
      this.returnToOwner(id, d, r),
    );
    this.updates = new ProjectUpdates(options.store);
    this.prepareDecisionAnswer = options.prepareDecisionAnswer;
    this.proposals = new ProposalNotes(options.store);
    this.discussions = new DiscussionAgent(options.store, options.sessions, (id, d, c) =>
      this.agentStatus(id, d, c, 'failed'),
    );
    if (options.stateDir)
      this.mirror = new ProjectMirror(options.stateDir, options.store, (id) => this.get(id));
    this.store = options.store;
    this.identity = options.identity;
    this.sessions = options.sessions;
    this.notify = options.notify;
    this.alert = options.alert ?? (() => {});
    this.now = options.now ?? Date.now;
  }

  start() {
    this.mirror?.start();
    for (const project of this.list()) {
      for (const decision of this.store.projectDesign(project.id)?.decisions ?? []) {
        if (decision.reviewing) this.returnToOwner(project.id, decision.id, decision.revision);
        for (const c of decision.comments) {
          if (c.agentStatus === 'pending')
            this.agentStatus(project.id, decision.id, c.id, 'failed');
        }
      }
    }
  }

  discussionEnded(sessionId: string, stopped = false) {
    this.reviews.end(sessionId);
    this.discussions.end(sessionId, stopped);
  }

  async stop() {
    await this.reviews.stop();
    await this.discussions.stop();
    await this.mirror?.stop();
  }

  private owner(id: string) {
    const view = this.get(id);
    if (view.project.ownerId !== this.identity.memberId)
      throw new RpcError('Only the owner can do this', 'not_owner');
    return view;
  }

  share(params: ParamsOf<'projects.share'>, sessionId: string | null) {
    if (!this.mirror) throw new RpcError('No file store', 'unavailable');
    const id = params.projectId;
    this.owner(id);
    return this.mirror.share(params, sessionId, (file: ProjectFile) => {
      this.store.transaction(() =>
        this.append(this.loadState(id), id, { kind: 'file.shared', file }, sessionId),
      );
      this.notify('projects');
    });
  }

  readFile(params: ParamsOf<'projects.file'>) {
    this.owner(params.projectId);
    if (!this.mirror) throw new RpcError('No file store', 'unavailable');
    return this.mirror.read(params);
  }

  private agentStatus(
    id: string,
    decisionId: string,
    commentId: string,
    status: 'pending' | 'failed',
  ) {
    const { decision, question } = this.store.transaction(() => {
      const view = this.owner(id);
      const decision = view.design?.decisions.find((d) => d.id === decisionId);
      const question = decision?.comments.find((c) => c.id === commentId);
      if (
        !decision ||
        !question ||
        !question.askAgent ||
        question.agentStatus !== (status === 'pending' ? 'failed' : 'pending')
      ) {
        if (status === 'failed') return {};
        throw new RpcError('Question is not awaiting retry', 'stale');
      }
      question.agentStatus = status;
      this.append(
        this.loadState(id),
        id,
        { kind: 'discussion.changed', decisionId, comments: [question] },
        null,
      );
      return { decision, question };
    });
    this.notify('projects');
    if (status === 'pending' && decision && question) this.discussions.ask(id, decision, question);
  }

  private returnToOwner(id: string, decisionId: string, revision: number) {
    const state = this.loadState(id);
    const decision = state.design?.decisions.find((d) => d.id === decisionId);
    if (!decision?.reviewing || decision.revision !== revision) return;
    this.reviews.cancel(id, decisionId);
    const pending = { ...decision, reviewing: false };
    this.store.transaction(() =>
      this.append(
        state,
        id,
        { kind: 'design.changed', patch: { decisions: [pending] }, changes: [] },
        null,
      ),
    );
    this.notify('projects');
    this.alert(decisionAlert(state.project, pending));
  }

  review(
    id: string,
    input: ParamsOf<'projects.review'>['command'] | DesignCommand,
    sessionId: string | null = null,
  ) {
    if (input.kind === 'retry') {
      if (sessionId !== null) throw new RpcError('Only the owner can retry', 'invalid');
      this.agentStatus(id, input.decisionId, input.commentId, 'pending');
      return;
    }
    const askAgent =
      sessionId === null &&
      ((input.kind === 'comment' && input.askAgent) ||
        ((input.kind === 'comment' || input.kind === 'accept' || input.kind === 'reject') &&
          asksAgent(input.text ?? '')));
    const command = askAgent ? { ...input, askAgent } : input;
    let afterCommit: (() => void) | undefined;
    const result = this.store.transaction(() => {
      const view = this.owner(id);
      const assignment = sessionId === null ? undefined : this.reviews.of(sessionId);
      const discussion = sessionId === null ? undefined : this.discussions.of(sessionId);
      if (sessionId !== null) {
        const session = this.store.getSession(sessionId);
        if (session?.state === 'archived') throw new RpcError('Session was archived', 'invalid');
        if (assignment) {
          if (
            assignment.projectId !== id ||
            (command.kind !== 'accept' && command.kind !== 'reject') ||
            command.decisionId !== assignment.decisionId ||
            command.revision !== assignment.revision
          )
            throw new RpcError('Review only the assigned decision revision.', 'invalid');
          const proposer = view.design?.decisions.find(
            (d) => d.id === assignment.decisionId,
          )?.sessionId;
          if (
            session?.agentSessionId &&
            proposer &&
            this.store.getSession(proposer)?.agentSessionId === session.agentSessionId
          )
            throw new RpcError('A decision reviewer must use a separate conversation.', 'invalid');
        } else if (discussion) {
          if (
            discussion.projectId !== id ||
            command.kind !== 'comment' ||
            command.decisionId !== discussion.decisionId ||
            !command.replyTo ||
            command.replyTo !== this.discussions.activeQuestion(id, discussion.decisionId)
          )
            throw new RpcError('Answer only the active question on this decision.', 'invalid');
          view.sessionIds.push(sessionId);
        } else if (
          !view.sessionIds.includes(sessionId) ||
          command.kind === 'accept' ||
          command.kind === 'reject' ||
          (command.kind === 'comment' && command.replyTo)
        ) {
          throw new RpcError('Not allowed for this session', 'invalid');
        }
      }
      const design = view.design ?? emptyProjectDesign();
      const seq = this.store.lastProjectSeq(id) + 1;
      const {
        design: next,
        changes,
        alerts,
        concerned,
      } = applyDesignCommand(view, design, command, {
        memberId: this.identity.memberId,
        sessionId,
        assignedReviewer: !!assignment,
        at: this.now(),
        changeId: String(seq),
      });
      if (isDeepStrictEqual(next, design) && !changes.length) return;
      if (command.kind === 'comment') {
        const decision = next.decisions.find((d) => d.id === command.decisionId)!;
        const comments = decision.comments.filter(
          (c) => c.id === String(seq) || c.id === command.replyTo,
        );
        this.append(
          this.loadState(id),
          id,
          { kind: 'discussion.changed', decisionId: decision.id, comments },
          sessionId,
        );
        return decision;
      }
      const patch: Partial<ProjectDesign> = {};
      if (next.publicationId !== design.publicationId) {
        patch.publicationId = next.publicationId;
        patch.publicationDigest = next.publicationDigest;
      }
      if (!isDeepStrictEqual(next.sections, design.sections)) patch.sections = next.sections;
      if (!isDeepStrictEqual(next.phases, design.phases)) patch.phases = next.phases;
      if (!isDeepStrictEqual(next.links, design.links)) patch.links = next.links;
      const decisions = next.decisions.filter((d, i) => !isDeepStrictEqual(d, design.decisions[i]));
      if (decisions.length) patch.decisions = decisions;
      this.append(this.loadState(id), id, { kind: 'design.changed', patch, changes }, sessionId);
      this.updates.add(id, alerts);
      if (concerned) this.proposals.proposed(id, decisions[0]!.id, concerned);
      const decision = decisions[0];
      if (decision && decision.status !== 'pending')
        this.proposals.settled(id, decision.id, decision.status, Object.keys(alerts));
      if (decision?.status === 'accepted') {
        afterCommit = this.prepareDecisionAnswer?.(id, decision);
        if (afterCommit && decision.sessionId)
          this.updates.markAnswer(decision.sessionId, id, String(seq));
      }
      return decision;
    });
    afterCommit?.();
    this.notify('projects');
    if (result && command.kind !== 'comment') this.reviews.cancel(id, result.id);
    if (result && sessionId !== null) this.alertDecision(id, result, command);
    if (result && askAgent) this.discussions.ask(id, result, result.comments.at(-1)!);
    if (result && command.kind === 'comment' && command.replyTo && sessionId)
      this.discussions.answered(sessionId, command.replyTo);
    return result;
  }

  /** Alerts the owner about what the command of an agent left on the decision, if anything. */
  private alertDecision(id: string, decision: ProjectDecision, command: DesignCommand): void {
    const project = this.store.project(id)!;
    if (
      decision.status === 'pending' &&
      !decision.reviewing &&
      (command.kind === 'propose' || command.kind === 'correct' || command.kind === 'revise')
    )
      this.alert(decisionAlert(project, decision));
    else if (command.kind === 'comment' && command.replyTo)
      this.alert(answerAlert(project, decision, decision.comments.at(-1)!));
  }

  /** The id of the project that the session is in, or null. */
  projectOf(sessionId: string): string | null {
    return this.store.projectOfSession(sessionId);
  }

  /**
   * The newest version of each shared file of the project of the session. Null without a
   * project, and for a project without a published design.
   */
  sharedDocuments(sessionId: string): ProjectFile[] | null {
    const projectId = this.projectOf(sessionId);
    const design = projectId === null ? undefined : this.store.projectDesign(projectId);
    if (!design?.publicationId) return null;
    return [...new Map(design.files.map((file) => [file.id, file])).values()];
  }

  /** Oldest first. */
  list(): Project[] {
    return this.store.projects();
  }

  autopilotProjects(): string[] {
    return this.list()
      .filter(
        (project) =>
          project.ownerId === this.identity.memberId &&
          this.store.projectAutopilot(project.id).enabled,
      )
      .map((project) => project.id);
  }

  /** Saves the owner’s settings. Enabling autopilot also retries failed starts. */
  setAutopilot({
    projectId,
    enabled,
    limit,
    prompt,
    decisionMode,
  }: ParamsOf<'projects.setAutopilot'>): ProjectView {
    allowed(
      this.request(projectId, { kind: 'setAutopilot', enabled, limit, prompt, decisionMode }, APP),
    );
    return this.get(projectId);
  }

  publication(projectId: string): ProjectView {
    let state: ProjectState | null = null;
    for (const event of this.store.projectEvents(projectId)) {
      state = applyEvent(state, event);
      if (state?.design?.publicationId) return { ...state, pending: [] };
    }
    throw new RpcError('No published design.', 'not_found');
  }

  /** Fails with `not_found` for an unknown project. */
  get(projectId: string): ProjectView {
    const state = this.loadState(projectId);
    const artifactIds = state.steps.flatMap((step) =>
      step.links.flatMap((link) => (link.kind === 'artifact' ? link.artifactId : [])),
    );
    omitSourceLinks(state.steps, this.store.fileArtifactPaths(artifactIds));
    // An archive takes a session out of its project. A session archived before that rule can
    // still be in one.
    const sessionIds = state.sessionIds.filter(
      (sessionId) => this.store.getSession(sessionId)?.state !== 'archived',
    );
    const starting = state.steps.flatMap((step) =>
      this.startingSteps.has(step.id) ? [step.id] : [],
    );
    return {
      ...state,
      sessionIds,
      pending: this.store.pendingChanges(projectId),
      ...(starting.length > 0 ? { starting } : {}),
    };
  }

  /** One slot per session until it joins the project, even for a start without steps. */
  reserveStart(projectId: string): () => void {
    this.reservations.set(projectId, this.startingSessions(projectId) + 1);
    this.notify('projects');
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      const left = this.startingSessions(projectId) - 1;
      if (left) this.reservations.set(projectId, left);
      else this.reservations.delete(projectId);
      this.notify('projects');
    };
  }

  startDecisionReviews(view: ProjectView, slots: number, canStart: () => boolean): number {
    if (!view.autopilot?.enabled || view.autopilot.decisionMode !== 'delegated') return slots;
    const id = view.project.id;
    const queued = (view.design?.decisions ?? []).filter(
      (d) => d.reviewing && !this.reviews.has(id, d.id, d.revision),
    );
    if (slots <= 0 && queued.length >= view.autopilot.limit) {
      const blocked = new Set<string>();
      for (const { sessionId } of queued) {
        if (!sessionId || !view.sessionIds.includes(sessionId)) continue;
        const author = this.store.getSession(sessionId);
        if (
          author &&
          !this.reviews.canWait(author) &&
          (author.state === 'working' || author.state === 'starting')
        )
          blocked.add(sessionId);
      }
      if (blocked.size >= view.autopilot.limit) {
        for (const decision of queued) this.returnToOwner(id, decision.id, decision.revision);
      }
    }
    for (const decision of queued) {
      if (slots <= 0) break;
      this.reviews.start(id, decision, this.reserveStart(id), canStart);
      slots--;
    }
    return slots;
  }

  startingSessions(projectId: string): number {
    return this.reservations.get(projectId) ?? 0;
  }

  /**
   * Holds the steps for a session that starts, so that no other session takes them. Only the
   * steps are held, and the rest of their phase stays open. Fails as `chooseSteps` does, and
   * with `not_found` for an unknown project. The caller calls `take` or `cancel`.
   */
  reserveSteps(
    projectId: string,
    stepIds: string[],
    ignoreWaits: boolean,
    autopilotPrompt?: string,
  ): StepReservation {
    const { steps, title, prompt, skipped } = chooseSteps(
      this.get(projectId),
      stepIds,
      ignoreWaits,
      (sessionId) => this.store.getSession(sessionId)?.title ?? sessionId,
      autopilotPrompt,
    );
    const ids = steps.map((step) => step.id);
    for (const id of ids) this.startingSteps.add(id);
    const release = this.reserveStart(projectId);
    let held = true;
    let takenBy: string | null = null;
    const end = () => {
      if (!held) return;
      held = false;
      for (const id of ids) this.startingSteps.delete(id);
      release();
    };
    const assign = (stepIds: string[], sessionId: string | null, by: string) =>
      allowed(
        this.request(
          projectId,
          {
            kind: 'changePlan',
            changes: stepIds.map((stepId) => ({ kind: 'assign', stepId, sessionId })),
            reason: null,
            touches: [],
          },
          { sessionId: by, confirmed: [] },
        ),
      );
    return {
      title,
      prompt,
      problem: () => {
        const plan = this.store.projectSteps(projectId);
        for (const { id, title } of steps) {
          const now = plan.find((one) => one.id === id);
          if (!now) return new RpcError(`"${title}" is no longer in the plan.`, 'unknown_step');
          if (!isFreeStep(now)) return new RpcError(`"${title}" is no longer free.`, 'step_taken');
        }
        // The owner and the prompt know only the waits from before the start.
        const added = waitsOutside(plan, ids).find(
          ({ step, on }) => !skipped.some((one) => one.step.id === step.id && one.on.id === on.id),
        );
        return added ? waitRefusal(added) : null;
      },
      take: (sessionId) => {
        end();
        assign(ids, sessionId, sessionId);
        takenBy = sessionId;
      },
      cancel: () => {
        end();
        if (takenBy === null) return;
        const taken = this.store
          .projectSteps(projectId)
          .filter((step) => ids.includes(step.id) && step.sessionId === takenBy)
          .map((step) => step.id);
        if (taken.length > 0) assign(taken, null, takenBy);
      },
    };
  }

  /** Missing projects return no items. Recovery also includes projects with returned reviews. */
  waiting(projectIds: string[], recoverReviews = false): ResultOf<'projects.waiting'> {
    const ids = [...projectIds];
    const returned = new Map<string, ProjectAlert[]>();
    if (recoverReviews) {
      for (const project of this.list()) {
        const alerts = (this.store.projectDesign(project.id)?.decisions ?? [])
          .filter((d) => d.status === 'pending' && d.reviewing === false)
          .map((d) => decisionAlert(project, d));
        if (alerts.length) {
          if (!ids.includes(project.id)) ids.push(project.id);
          returned.set(project.id, alerts);
        }
      }
    }
    return ids.map((projectId) => ({
      projectId,
      waiting: waitingItems(
        this.store.projectDesign(projectId)?.decisions ?? [],
        this.store.pendingChanges(projectId),
      ),
      ...(returned.has(projectId) && { returnedReviews: returned.get(projectId) }),
    }));
  }

  /**
   * Makes a project that the member of this daemon owns. With `fromSessionId`, that session
   * joins, each phase of its status report becomes a step that it holds, in the state of the
   * phase, and each phase gets the id of its step. Fails with `invalid` for a name that is
   * empty or longer than 200 characters, and for an archived session. Fails with `not_found`
   * for an unknown session, and with `in_other_project` for a session in another project.
   */
  create(params: ParamsOf<'projects.create'>): Project {
    const name = projectName(params.name);
    const from = params.fromSessionId === undefined ? null : this.liveSession(params.fromSessionId);
    const projectId = randomUUID();
    const body: ProjectEventBody = { kind: 'project.made', name, ownerId: this.identity.memberId };
    this.store.transaction(() => {
      this.append(null, projectId, body, null);
      if (from) this.planFromSession(projectId, from);
    });
    this.notify('projects');
    if (from) this.joinedRepository(from);
    return this.store.project(projectId)!;
  }

  /**
   * Gives the project another name for its owner. Fails with `invalid` for a name that
   * `create` refuses, and with `not_found` for an unknown project.
   */
  rename(projectId: string, name: string): void {
    allowed(this.request(projectId, { kind: 'rename', name: projectName(name) }, APP));
  }

  /**
   * Puts the session into the project, and the repository of the session when git knows it.
   * Fails with `not_found` for an unknown session or project, with `invalid` for an archived
   * session, and with `in_other_project` for a session in another project.
   */
  addSession(projectId: string, sessionId: string): void {
    this.liveSession(sessionId);
    this.join(projectId, sessionId);
    this.joinedRepository(sessionId);
  }

  /**
   * Takes the session out of its project. Its steps stay in their state and lose their
   * session, and a pending change that touches only its steps is dropped. The session that
   * asked for such a change gets the answer that `dropChange` sends. The status report of
   * the removed session stays. Fails with `not_in_project` for a session outside a project.
   */
  async removeSession(sessionId: string): Promise<void> {
    const projectId = this.store.projectOfSession(sessionId);
    if (projectId === null)
      throw new RpcError(`session ${sessionId} is not in a project`, 'not_in_project');
    await this.tellDropped(this.leave(projectId, sessionId));
  }

  /**
   * Takes an archived session out of its project, as `removeSession` does, but its done steps
   * keep it and the view names it in `archivedSessionIds`. The store changes before this
   * returns, and the promise settles when the answers are sent.
   */
  sessionArchived(sessionId: string): Promise<void> {
    this.discussionEnded(sessionId, true);
    const projectId = this.store.projectOfSession(sessionId);
    if (projectId === null) return Promise.resolve();
    return this.tellDropped(this.leave(projectId, sessionId, true));
  }

  /**
   * Adds the checkout once, replacing a saved submodule git folder. Does nothing for a
   * session outside a project or a repository, and while git has not answered yet: the
   * sessions call it again when git answers.
   */
  sawRepository(sessionId: string): void {
    const session = this.store.getSession(sessionId);
    const projectId = this.store.projectOfSession(sessionId);
    if (!session || projectId === null) return;
    const found = this.sessions.repositoryPaths(session.cwd);
    if (!found) return;
    const { main, submoduleGitDir } = found;
    const repositories = this.store.projectRepositories(projectId);
    const replaces = repositories.find((repo) => repo.path === submoduleGitDir)?.path;
    if (!replaces && repositories.some((repo) => repo.path === main)) return;
    allowed(
      this.request(
        projectId,
        { kind: 'addRepository', name: basename(main), path: main, replaces },
        APP,
      ),
    );
  }

  /**
   * Tests the request, and appends its events and updates the built tables in one transaction.
   * Only an `allow` changes anything. A session that is in another project is refused with
   * `in_other_project`. Fails with `not_found` for an unknown project.
   */
  request(projectId: string, request: ProjectRequest, actor: Omit<Actor, 'memberId'>): Decision {
    if (
      request.kind === 'joinSession' &&
      (this.discussions.of(request.sessionId) || this.reviews.isReviewer(request.sessionId))
    )
      throw new RpcError('A discussion session cannot own project work.', 'invalid');
    const decision = this.store.transaction(() => {
      const state = this.loadState(projectId);
      const decision =
        inOtherProject(this.store, projectId, request) ??
        this.startsElsewhere(state, request) ??
        decide(state, request, { ...actor, memberId: this.identity.memberId });
      if (decision.kind === 'allow')
        this.append(state, projectId, eventBody(request), actor.sessionId);
      return decision;
    });
    if (decision.kind === 'allow') {
      if (
        request.kind === 'setAutopilot' &&
        (!request.enabled || request.decisionMode !== 'delegated')
      ) {
        for (const decision of this.store.projectDesign(projectId)?.decisions ?? [])
          if (decision.reviewing) this.returnToOwner(projectId, decision.id, decision.revision);
      }
      if (request.kind === 'changePlan') this.markChanged(projectId, actor.sessionId);
      // A session outside the project cannot read it, and must not carry the mark to another.
      if (request.kind === 'leaveSession') {
        this.changed.delete(request.sessionId);
        this.updates.leave(request.sessionId);
        this.proposals.leave(request.sessionId);
        this.deliveries.delete(request.sessionId);
      }
      this.notify('projects');
      if (request.kind === 'joinSession' || request.kind === 'leaveSession')
        this.notify('sessions');
    }
    return decision;
  }

  /** The refusal of an assign of a step on which a session starts now, else null. */
  private startsElsewhere(state: ProjectState, request: ProjectRequest): Decision | null {
    if (request.kind !== 'changePlan') return null;
    const change = request.changes.find(
      (one) =>
        one.kind === 'assign' && one.sessionId !== null && this.startingSteps.has(one.stepId),
    );
    if (change?.kind !== 'assign') return null;
    const title = state.steps.find((step) => step.id === change.stepId)?.title ?? change.stepId;
    return {
      kind: 'refuse',
      code: 'held',
      message: `A new session starts on step "${title}" now. Take another step.`,
    };
  }

  /** Only the owner can erase a project. Its sessions keep their own history and running agents. */
  async deleteProject(projectId: string): Promise<void> {
    const { project, sessionIds } = this.loadState(projectId);
    if (project.ownerId !== this.identity.memberId)
      throw new RpcError('Only the owner can delete this project.', 'not_owner');
    const pending = this.store.pendingChanges(projectId);
    this.store.transaction(() => {
      this.mirror?.markRemoved(projectId);
      this.store.deleteProject(projectId);
    });
    this.reviews.cancel(projectId);
    this.discussions.forget(projectId);
    for (const id of sessionIds) {
      this.changed.delete(id);
      this.deliveries.delete(id);
    }
    await this.mirror?.remove(projectId);
    this.notify('projects');
    this.notify('sessions');
    await this.tellDropped(pending);
  }

  /** Builds the tables of a project again from its log. The pending changes stay. */
  rebuild(projectId: string): void {
    this.store.transaction(() => {
      const joinedAt = new Map<string, number>();
      let state: ProjectState | null = null;
      for (const event of this.store.projectEvents(projectId)) {
        const before = new Set(state?.sessionIds);
        state = applyEvent(state, event);
        for (const sessionId of state?.sessionIds ?? [])
          if (!before.has(sessionId)) joinedAt.set(sessionId, event.at);
      }
      this.store.deleteProjectRows(projectId);
      if (state) this.store.saveProjectState(state, (sessionId) => joinedAt.get(sessionId)!);
    });
    this.notify('projects');
  }

  /**
   * Lands the changes at once, or stores them as a pending change when one touches a step that
   * another session than `sessionId` holds. Fails with `invalid` for no changes, and with the
   * code of a refusal of `decide`.
   */
  changePlan(params: ParamsOf<'projects.changePlan'>): PlanChangeResult {
    if (!Array.isArray(params.changes) || params.changes.length === 0)
      throw new RpcError('a plan change has at least one change', 'invalid');
    const reason = (typeof params.reason === 'string' && params.reason.trim()) || null;
    const sessionId = params.sessionId ?? null;
    const decision = this.request(
      params.projectId,
      { kind: 'changePlan', changes: params.changes, reason, touches: [] },
      { sessionId, confirmed: [] },
    );
    if (decision.kind === 'refuse') throw new RpcError(decision.message, decision.code);
    if (decision.kind === 'allow') return { applied: true, skipped: [] };
    const pending: PendingPlanChange = {
      id: randomUUID(),
      projectId: params.projectId,
      changes: params.changes,
      reason,
      touches: touchesOf(this.store, this.loadState(params.projectId), decision.stepIds),
      requestedBy: sessionId,
      at: this.now(),
    };
    this.store.insertPendingChange(pending);
    this.notify('projects');
    if (sessionId !== null)
      this.alert(planChangeAlert(this.store.project(params.projectId)!, pending));
    return { applied: false, pending };
  }

  /**
   * Tests the pending change again and lands each change that still applies, with the owner's
   * reason and the touches that the owner saw. When a change now touches a step and holder
   * pair that the owner did not see, nothing lands: the pending change gets the new touches
   * and is returned. Fails with `invalid` for an empty reason, and `not_found` for a change
   * that is not pending.
   */
  async confirmChange(changeId: string, reason: string): Promise<PlanChangeResult> {
    const text = typeof reason === 'string' ? reason.trim() : '';
    if (!text) throw new RpcError('a confirmed plan change needs a reason', 'invalid');
    const pending = this.pendingOrThrow(changeId);
    let landed = false;
    const result = this.store.transaction((): PlanChangeResult => {
      const state = this.loadState(pending.projectId);
      const titles = stepTitles(this.store.projectEvents(pending.projectId));
      for (const touch of pending.touches) titles.set(touch.stepId, touch.stepTitle);
      const { changes, skipped } = stillApplying(this.store, state, pending.changes, titles);
      if (changes.length > 0) {
        const request: ProjectRequest = {
          kind: 'changePlan',
          changes,
          reason: text,
          touches: pending.touches,
        };
        const actor = {
          sessionId: pending.requestedBy,
          confirmed: pending.touches.map(({ stepId, sessionId }) => ({ stepId, sessionId })),
        };
        const decision = this.request(pending.projectId, request, actor);
        if (decision.kind === 'refuse') throw new RpcError(decision.message, decision.code);
        if (decision.kind === 'stop') {
          // The owner sees every held step again, not only the new pairs.
          const all = decide(state, request, {
            ...actor,
            memberId: this.identity.memberId,
            confirmed: [],
          });
          const stepIds = all.kind === 'stop' ? all.stepIds : decision.stepIds;
          const again = { ...pending, touches: touchesOf(this.store, state, stepIds) };
          this.store.insertPendingChange(again);
          return { applied: false, pending: again };
        }
        landed = true;
      }
      this.store.deletePendingChange(changeId);
      return { applied: true, skipped };
    });
    // A change that landed notified through request.
    if (!landed) this.notify('projects');
    if (result.applied) await this.answer(pending, 'confirmed', result.skipped);
    return result;
  }

  /** Forgets a pending change. Fails with `not_found` for a change that is not pending. */
  async dropChange(changeId: string): Promise<void> {
    const pending = this.pendingOrThrow(changeId);
    this.store.deletePendingChange(changeId);
    this.notify('projects');
    await this.answer(pending, 'dropped', []);
  }

  /** True when a plan change landed in the session's project since `markRead`. */
  changedSince(sessionId: string): boolean {
    return this.changed.has(sessionId);
  }

  /** Records that the agent of the session read its project. */
  markRead(sessionId: string): void {
    this.changed.delete(sessionId);
  }

  /** The sessions whose project changed since their last read. */
  changedSessions(): string[] {
    return [...new Set([...this.changed, ...this.updates.due()])];
  }

  peekNote(sessionId: string): string | null {
    const update = this.updates.next(sessionId);
    if (!update) return this.changed.has(sessionId) ? PROJECT_CHANGED_NOTE : null;
    const source = update.decisionId ? 'Decision ' + update.decisionId : 'Project design';
    return (
      source +
      ' affects your work. Call read_change({change_id: "' +
      update.changeId +
      '"}) before continuing.'
    );
  }

  /**
   * The next note for an agent that works now. Only this path gives the note about a proposal:
   * a session that does nothing has no work to protect, so nothing types that note.
   */
  takeNote(sessionId: string, at: number): string | null {
    const change = this.claimNote(sessionId, at);
    if (change) return change.text;
    if (at < this.noteDueAt(sessionId)) return null;
    const note = this.proposals.take(sessionId);
    if (note) this.markDelivery(sessionId, at);
    return note;
  }

  /** Keeps the record of the session, because a typed note that is under way holds it for its retry. */
  private markDelivery(sessionId: string, at: number): { at: number } {
    const delivery = this.deliveries.get(sessionId) ?? { at };
    delivery.at = at;
    this.deliveries.set(sessionId, delivery);
    return delivery;
  }

  claimNote(sessionId: string, at: number) {
    if (at < this.noteDueAt(sessionId)) return null;
    const note = this.peekNote(sessionId);
    if (!note) return null;
    const update = this.updates.next(sessionId);
    const delivery = this.markDelivery(sessionId, at);
    if (update) {
      this.updates.setDelivered(sessionId, update.changeId, true);
      this.notify('projects');
    } else this.changed.delete(sessionId);
    const sameMembership = () => this.deliveries.get(sessionId) === delivery;
    return {
      text: note,
      changeId: update?.changeId,
      current: () => sameMembership() && delivery.at === at,
      retry: () => {
        if (!sameMembership()) return;
        if (update) this.updates.setDelivered(sessionId, update.changeId, false);
        else this.changed.add(sessionId);
        if (delivery.at === at) this.deliveries.delete(sessionId);
      },
    };
  }

  /** The earliest time at which the session can get its next change note. */
  noteDueAt(sessionId: string): number {
    const last = this.deliveries.get(sessionId)?.at;
    return last === undefined ? -Infinity : last + NOTE_INTERVAL_MS;
  }

  /** The session, if it exists and is not archived. Fails with `not_found` or `invalid`. */
  private liveSession(sessionId: string): string {
    if (this.sessions.get(sessionId).state === 'archived')
      throw new RpcError('the session is archived', 'invalid');
    return sessionId;
  }

  /** Puts the session into the project, unless it is in it already. */
  private join(projectId: string, sessionId: string): void {
    if (this.store.projectOfSession(sessionId) === projectId) return;
    allowed(this.request(projectId, { kind: 'joinSession', sessionId }, APP));
  }

  /**
   * Takes the session out of the project, and drops each pending change that touches only its
   * steps. Returns the dropped changes.
   */
  private leave(projectId: string, sessionId: string, archived = false): PendingPlanChange[] {
    return this.store.transaction(() => {
      allowed(
        this.request(
          projectId,
          { kind: 'leaveSession', sessionId, ...(archived && { archived }) },
          APP,
        ),
      );
      const dropped = this.store
        .pendingChanges(projectId)
        .filter(
          (pending) =>
            pending.touches.length > 0 &&
            pending.touches.every((touch) => touch.sessionId === sessionId),
        );
      for (const pending of dropped) this.store.deletePendingChange(pending.id);
      return dropped;
    });
  }

  /** Tells the session that asked for each dropped change, as `dropChange` does. */
  private async tellDropped(dropped: PendingPlanChange[]): Promise<void> {
    for (const pending of dropped) await this.answer(pending, 'dropped', []);
  }

  /** Adds the repository of a session that joins, and asks git again if it found none before. */
  private joinedRepository(sessionId: string): void {
    const session = this.store.getSession(sessionId);
    if (session) this.sessions.forgetRepositoryMiss(session.cwd);
    this.sawRepository(sessionId);
  }

  /**
   * Lets the session join, and adds a step per phase of its status report, held by it. Then
   * each step gets the state and links of its phase, as a report of the session, so that a
   * rebuild gives the same states. Call in a transaction.
   */
  private planFromSession(projectId: string, sessionId: string): void {
    this.join(projectId, sessionId);
    const phases = this.store.getStatus(sessionId)?.phases ?? [];
    if (phases.length === 0) return;
    // Each add puts its step first, so the phases go in from the last one.
    const changes = phases
      .map((phase): PlanChange => ({ kind: 'add', title: phase.title, after: null, sessionId }))
      .reverse();
    allowed(
      this.request(projectId, { kind: 'changePlan', changes, reason: null, touches: [] }, APP),
    );
    const steps = this.store.projectSteps(projectId);
    for (const [index, phase] of phases.entries())
      allowed(
        this.request(
          projectId,
          {
            kind: 'reportStep',
            stepId: steps[index]!.id,
            state: phase.state,
            links: phaseLinks(phase),
          },
          { sessionId, confirmed: [] },
        ),
      );
    this.store.setStatusPhases(
      sessionId,
      phases.map((phase, index) => ({ ...phase, stepId: steps[index]!.id })),
    );
    this.sessions.statusChanged(sessionId);
  }

  private pendingOrThrow(changeId: string): PendingPlanChange {
    const pending = this.store.pendingChange(changeId);
    if (!pending) throw new RpcError(`no pending plan change ${changeId}`, 'not_found');
    return pending;
  }

  /** Tells the session that asked for the change what the owner did with it. */
  private async answer(
    pending: PendingPlanChange,
    outcome: 'confirmed' | 'dropped',
    skipped: string[],
  ): Promise<void> {
    if (pending.requestedBy === null) return;
    // Without a fresh read, the text can reach a shell whose agent just exited.
    await this.sessions.refreshAgents();
    this.sessions.sendToAgent(pending.requestedBy, changeAnswerMessage(pending, outcome, skipped), {
      label: { from: 'owner', purpose: 'the answer to your plan change' },
    });
  }

  /** Marks every session of the project but the asking one as changed. */
  private markChanged(projectId: string, askingSessionId: string | null): void {
    for (const sessionId of this.store.sessionsOfProject(projectId))
      if (sessionId !== askingSessionId) this.changed.add(sessionId);
  }

  /** The state of the project from its built tables. Fails with `not_found`. */
  private loadState(projectId: string): ProjectState {
    const project = this.store.project(projectId);
    if (!project) throw new RpcError(`no project ${projectId}`, 'not_found');
    return {
      project,
      steps: this.store.projectSteps(projectId),
      sessionIds: this.store.sessionsOfProject(projectId),
      archivedSessionIds: this.store.archivedSessionsOfProject(projectId),
      repositories: this.store.projectRepositories(projectId),
      design: this.store.projectDesign(projectId),
      autopilot: this.store.projectAutopilot(projectId),
      recommended: this.store.projectRecommendations(projectId),
    };
  }

  /** Appends the event with the next seq and writes the state after it. Call in a transaction. */
  private append(
    state: ProjectState | null,
    projectId: string,
    body: ProjectEventBody,
    sessionId: string | null,
  ): ProjectState {
    const event: ProjectEvent = {
      projectId,
      seq: this.store.lastProjectSeq(projectId) + 1,
      at: this.now(),
      memberId: this.identity.memberId,
      sessionId,
      body,
    };
    this.store.insertProjectEvent(event);
    const next = applyEvent(state, event)!;
    this.store.saveProjectState(next, () => event.at, state?.design);
    if (next.design) this.mirror?.schedule(projectId);
    return next;
  }
}

/**
 * The refusal of a join of a session that is in another project, else null. A session is in
 * at most one project, and `decide` sees only the state of one.
 */
function inOtherProject(store: Store, projectId: string, request: ProjectRequest): Decision | null {
  if (request.kind !== 'joinSession') return null;
  const current = store.projectOfSession(request.sessionId);
  if (current === null || current === projectId) return null;
  return {
    kind: 'refuse',
    code: 'in_other_project',
    message: `Session ${request.sessionId} is in another project.`,
  };
}

/** The name without the spaces around it. Fails with `invalid` when it is empty or too long. */
function projectName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > MAX_NAME_LENGTH)
    throw new RpcError(`a project name has 1 to ${MAX_NAME_LENGTH} characters`, 'invalid');
  return name;
}

/** The event of an allowed request. Each `add` gets the id of its new step here. */
function eventBody(request: ProjectRequest): ProjectEventBody {
  switch (request.kind) {
    case 'rename':
      return { kind: 'project.renamed', name: request.name };
    case 'recordStartFailure':
      return {
        kind: 'autopilot.failed',
        failure: { stepIds: request.stepIds, message: request.message },
      };
    case 'setAutopilot': {
      const { enabled, limit, prompt, decisionMode } = request;
      return {
        kind: 'autopilot.changed',
        settings: { enabled, limit, prompt, ...(decisionMode && { decisionMode }) },
      };
    }
    case 'changePlan':
      return {
        kind: 'plan.changed',
        changes: request.changes.map((change): AppliedPlanChange =>
          change.kind === 'add' ? { ...change, id: randomUUID() } : change,
        ),
        reason: request.reason,
        touches: request.touches,
      };
    case 'joinSession':
      return { kind: 'session.joined', sessionId: request.sessionId };
    case 'leaveSession':
      return {
        kind: 'session.left',
        sessionId: request.sessionId,
        ...(request.archived && { archived: true }),
      };
    case 'addRepository':
      return { ...request, kind: 'repository.added' };
    case 'reportStep':
      return {
        kind: 'step.reported',
        stepId: request.stepId,
        state: request.state,
        links: request.links,
      };
  }
}

/**
 * Throws the refusal as an RpcError. A stop cannot come: only a plan change that touches a
 * step of another session stops, and the callers send none.
 */
function allowed(decision: Decision): void {
  if (decision.kind === 'refuse') throw new RpcError(decision.message, decision.code);
  if (decision.kind === 'stop')
    throw new Error(`a request stopped at ${decision.stepIds.join(', ')}`);
}
