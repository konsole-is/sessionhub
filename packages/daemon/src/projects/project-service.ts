import { randomUUID } from 'node:crypto';
import type { ParamsOf, PlanChangeResult, Project, ProjectView } from '@sessionhub/protocol';
import { RpcError } from '@sessionhub/protocol';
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
    // An archived session stays in the project, so that the rules still see the steps it held.
    const sessionIds = state.sessionIds.filter(
      (sessionId) => this.store.getSession(sessionId)?.state !== 'archived',
    );
    return { ...state, sessionIds, pending: this.store.pendingChanges(projectId) };
  }

  /**
   * Makes a project that the member of this daemon owns. Fails with `invalid` for a name that
   * is empty or longer than 200 characters, and with `unavailable` for `fromSessionId`.
   */
  create(params: ParamsOf<'projects.create'>): Project {
    const name = typeof params.name === 'string' ? params.name.trim() : '';
    if (!name || name.length > MAX_NAME_LENGTH)
      throw new RpcError(`a project name has 1 to ${MAX_NAME_LENGTH} characters`, 'invalid');
    if (params.fromSessionId !== undefined)
      throw new RpcError('a project from a session is not built yet', 'unavailable');
    const projectId = randomUUID();
    const body: ProjectEventBody = { kind: 'project.made', name, ownerId: this.identity.memberId };
    const state = this.store.transaction(() => this.append(null, projectId, body, null));
    this.notify('projects');
    return state.project;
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

  addSession(_projectId: string, _sessionId: string): void {
    notBuilt();
  }

  removeSession(_sessionId: string): void {
    notBuilt();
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

function notBuilt(): never {
  throw new RpcError('projects are not built yet', 'unavailable');
}
