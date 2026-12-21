import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import type {
  ParamsOf,
  PendingPlanChange,
  PlanChange,
  PlanChangeResult,
  Project,
  ProjectView,
} from '@sessionhub/protocol';
import {
  changeAnswerMessage,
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

export interface ProjectServiceOptions {
  store: Store;
  identity: Identity;
  sessions: SessionService;
  notify: (topic: 'projects' | 'sessions') => void;
  now?: () => number;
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
  private readonly now: () => number;
  /** The sessions whose project changed since their agent last read it. */
  private readonly changed = new Set<string>();
  /** The time of the last change note to each session. */
  private readonly noteAt = new Map<string, number>();

  constructor(options: ProjectServiceOptions) {
    this.store = options.store;
    this.identity = options.identity;
    this.sessions = options.sessions;
    this.notify = options.notify;
    this.now = options.now ?? Date.now;
  }

  /** The id of the project that the session is in, or null. */
  projectOf(sessionId: string): string | null {
    return this.store.projectOfSession(sessionId);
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
    if (from) this.joinedRepository(from);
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
   * Takes an archived session out of its project, as `removeSession` does. The store
   * changes before this returns, and the promise settles when the answers are sent.
   */
  sessionArchived(sessionId: string): Promise<void> {
    const projectId = this.store.projectOfSession(sessionId);
    if (projectId === null) return Promise.resolve();
    return this.tellDropped(this.leave(projectId, sessionId));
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
      if (request.kind === 'changePlan') this.markChanged(projectId, actor.sessionId);
      // A session outside the project cannot read it, and must not carry the mark to another.
      if (request.kind === 'leaveSession') this.changed.delete(request.sessionId);
      this.notify('projects');
      if (request.kind === 'joinSession' || request.kind === 'leaveSession')
        this.notify('sessions');
    }
    return decision;
  }

  /** Only the owner can erase a project. Its sessions keep their own history and running agents. */
  async deleteProject(projectId: string): Promise<void> {
    const { project, sessionIds } = this.loadState(projectId);
    if (project.ownerId !== this.identity.memberId)
      throw new RpcError('Only the owner can delete this project.', 'not_owner');
    const pending = this.store.pendingChanges(projectId);
    this.store.deleteProject(projectId);
    for (const id of sessionIds) {
      this.changed.delete(id);
      this.noteAt.delete(id);
    }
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
    return [...this.changed];
  }

  /**
   * The change note for the session at the time `at`, when its project changed since its
   * last read and no note went to it in the last minute, else null. Taking the note clears the
   * mark, so that one change gives one note.
   */
  takeNote(sessionId: string, at: number): string | null {
    if (!this.changed.has(sessionId) || at < this.noteDueAt(sessionId)) return null;
    this.changed.delete(sessionId);
    this.noteAt.set(sessionId, at);
    return PROJECT_CHANGED_NOTE;
  }

  /** Makes a note that was taken due again, because it did not reach the agent. */
  returnNote(sessionId: string): void {
    this.changed.add(sessionId);
    this.noteAt.delete(sessionId);
  }

  /** The earliest time at which the session can get its next change note. */
  noteDueAt(sessionId: string): number {
    const last = this.noteAt.get(sessionId);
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
  private leave(projectId: string, sessionId: string): PendingPlanChange[] {
    return this.store.transaction(() => {
      allowed(this.request(projectId, { kind: 'leaveSession', sessionId }, APP));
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
