import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import type {
  ParamsOf,
  PlanChange,
  PlanChangeResult,
  Project,
  ProjectView,
} from '@sessionhub/protocol';
import { phaseLinks, RpcError } from '@sessionhub/protocol';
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

const MAX_NAME_LENGTH = 200;

/** The actor of a change that the owner asks for in the app. */
const APP: Omit<Actor, 'memberId'> = { sessionId: null, confirmed: [] };

export interface ProjectServiceOptions {
  store: Store;
  identity: Identity;
  sessions: SessionService;
  notify: (topic: 'projects' | 'sessions') => void;
  now?: () => number;
}

/**
 * The projects of this daemon. Each project is a log of events. Every change goes through
 * `request`, which tests it with `decide` and appends its event. A method that is not built
 * yet fails with the code `unavailable`.
 */
export class ProjectService {
  private readonly store: Store;
  private readonly identity: Identity;
  private readonly sessions: SessionService;
  private readonly notify: (topic: 'projects' | 'sessions') => void;
  private readonly now: () => number;

  constructor(options: ProjectServiceOptions) {
    this.store = options.store;
    this.identity = options.identity;
    this.sessions = options.sessions;
    this.notify = options.notify;
    this.now = options.now ?? Date.now;
  }

  /** Oldest first. */
  list(): Project[] {
    return this.store.projects();
  }

  /** Fails with `not_found` for an unknown project. `sessionIds` leaves out archived sessions. */
  get(projectId: string): ProjectView {
    const state = this.loadState(projectId);
    // An archive takes a session out of its project. A session archived before that rule can
    // still be in one.
    const sessionIds = state.sessionIds.filter(
      (sessionId) => this.store.getSession(sessionId)?.state !== 'archived',
    );
    return { ...state, sessionIds, pending: this.store.pendingChanges(projectId) };
  }

  /**
   * Makes a project that the member of this daemon owns. With `fromSessionId`, that session
   * joins, each phase of its status report becomes a step that it holds, in the state of the
   * phase, and each phase gets the id of its step. Fails with `invalid` for a name that is
   * empty or longer than 200 characters, and for an archived session. Fails with `not_found`
   * for an unknown session, and with `in_other_project` for a session in another project.
   */
  create(params: ParamsOf<'projects.create'>): Project {
    const name = typeof params.name === 'string' ? params.name.trim() : '';
    if (!name || name.length > MAX_NAME_LENGTH)
      throw new RpcError(`a project name has 1 to ${MAX_NAME_LENGTH} characters`, 'invalid');
    const from = params.fromSessionId === undefined ? null : this.liveSession(params.fromSessionId);
    const projectId = randomUUID();
    const body: ProjectEventBody = { kind: 'project.made', name, ownerId: this.identity.memberId };
    this.store.transaction(() => {
      this.append(null, projectId, body, null);
      if (from) this.planFromSession(projectId, from);
    });
    this.notify('projects');
    if (from) this.sawRepository(from);
    return this.store.project(projectId)!;
  }

  /**
   * Puts the session into the project, and the repository of the session when git knows it.
   * Fails with `not_found` for an unknown session or project, with `invalid` for an archived
   * session, and with `in_other_project` for a session in another project.
   */
  addSession(projectId: string, sessionId: string): void {
    this.liveSession(sessionId);
    this.join(projectId, sessionId);
    this.sawRepository(sessionId);
  }

  /**
   * Takes the session out of its project. Its steps stay in their state and lose their
   * session, and a pending change that touches only its steps is dropped. Its status report
   * stays. Fails with `not_in_project` for a session outside a project.
   */
  removeSession(sessionId: string): void {
    const projectId = this.store.projectOfSession(sessionId);
    if (projectId === null)
      throw new RpcError(`session ${sessionId} is not in a project`, 'not_in_project');
    this.leave(projectId, sessionId);
  }

  /** Takes an archived session out of its project, as `removeSession` does. */
  sessionArchived(sessionId: string): void {
    const projectId = this.store.projectOfSession(sessionId);
    if (projectId !== null) this.leave(projectId, sessionId);
  }

  /**
   * Adds the main checkout of the session's folder to its project, once. Does nothing for a
   * session outside a project or a repository, and while git has not answered yet: the
   * sessions call it again when git answers.
   */
  sawRepository(sessionId: string): void {
    const session = this.store.getSession(sessionId);
    const projectId = this.store.projectOfSession(sessionId);
    if (!session || projectId === null) return;
    const main = this.sessions.mainCheckout(session.cwd);
    if (!main) return;
    if (this.store.projectRepositories(projectId).some((repository) => repository.path === main))
      return;
    allowed(
      this.request(projectId, { kind: 'addRepository', name: basename(main), path: main }, APP),
    );
  }

  /**
   * Tests the request, and appends its events and updates the built tables in one transaction.
   * Only an `allow` changes anything. A session that is in another project is refused with
   * `in_other_project`. Fails with `not_found` for an unknown project.
   */
  request(projectId: string, request: ProjectRequest, actor: Omit<Actor, 'memberId'>): Decision {
    const decision = this.store.transaction(() => {
      const state = this.loadState(projectId);
      const decision =
        inOtherProject(this.store, projectId, request) ??
        decide(state, request, { ...actor, memberId: this.identity.memberId });
      if (decision.kind === 'allow')
        this.append(state, projectId, eventBody(request), actor.sessionId);
      return decision;
    });
    if (decision.kind === 'allow') {
      this.notify('projects');
      if (request.kind === 'joinSession' || request.kind === 'leaveSession')
        this.notify('sessions');
    }
    return decision;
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

  changePlan(_params: ParamsOf<'projects.changePlan'>): PlanChangeResult {
    return notBuilt();
  }

  confirmChange(_changeId: string, _reason: string): PlanChangeResult {
    return notBuilt();
  }

  dropChange(_changeId: string): void {
    notBuilt();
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

  /** Takes the session out of the project, and drops each pending change that touches only its steps. */
  private leave(projectId: string, sessionId: string): void {
    this.store.transaction(() => {
      allowed(this.request(projectId, { kind: 'leaveSession', sessionId }, APP));
      for (const pending of this.store.pendingChanges(projectId))
        if (
          pending.touches.length > 0 &&
          pending.touches.every((touch) => touch.sessionId === sessionId)
        )
          this.store.deletePendingChange(pending.id);
    });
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

  /** The state of the project from its built tables. Fails with `not_found`. */
  private loadState(projectId: string): ProjectState {
    const project = this.store.project(projectId);
    if (!project) throw new RpcError(`no project ${projectId}`, 'not_found');
    return {
      project,
      steps: this.store.projectSteps(projectId),
      sessionIds: this.store.sessionsOfProject(projectId),
      repositories: this.store.projectRepositories(projectId),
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
    this.store.saveProjectState(next, () => event.at);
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

/** The event of an allowed request. Each `add` gets the id of its new step here. */
function eventBody(request: ProjectRequest): ProjectEventBody {
  switch (request.kind) {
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
      return { kind: 'session.left', sessionId: request.sessionId };
    case 'addRepository':
      return { kind: 'repository.added', name: request.name, path: request.path };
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

function notBuilt(): never {
  throw new RpcError('projects are not built yet', 'unavailable');
}
