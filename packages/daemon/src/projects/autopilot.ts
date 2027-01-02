import {
  autopilotRepository,
  hasCompletedDependencies,
  isReadyForAutopilot,
  RpcError,
  type Config,
  type ProjectView,
} from '@sessionhub/protocol';
import type { TurnEnd, TurnReports } from '../agents/turn-reports.ts';
import type { Notifier } from '../notifier.ts';
import type { SessionService } from '../sessions/session-service.ts';
import type { SessionRecord, Store } from '../store/store.ts';
import type { ProjectService } from './project-service.ts';

interface Group {
  path: string;
  stepIds: string[];
}

/** Ready groups in plan order, before applying the project limit. A recommendation can start in parts. */
export function readyGroups(view: ProjectView, launching?: ReadonlySet<string>): Group[] {
  const excluded = new Set(view.starting);
  for (const failure of view.autopilot?.failures ?? [])
    for (const id of failure.stepIds) excluded.add(id);
  const recommended = new Map<string, Map<string, Group>>();
  for (const advice of view.recommended ?? []) {
    const destinations = new Map<string, Group>();
    for (const id of advice.stepIds) recommended.set(id, destinations);
  }
  const groups: Group[] = [];
  for (const step of view.steps) {
    if (excluded.has(step.id) || launching?.has(step.id) || !isReadyForAutopilot(step, view.steps))
      continue;
    const repository = autopilotRepository(step, view.repositories);
    if (!repository) continue;
    const { path } = repository;
    const destinations = recommended.get(step.id);
    let group = destinations?.get(path);
    if (!group) {
      group = { path, stepIds: [] };
      groups.push(group);
      destinations?.set(path, group);
    }
    group.stepIds.push(step.id);
  }
  return groups;
}

interface Options {
  sessions: SessionService;
  projects: ProjectService;
  store: Store;
  notifier: Notifier;
  turns: TurnReports;
  config: () => Config;
  pendingStop: (sessionId: string) => boolean;
  retryNotes?: () => void;
}

/** Resumes explicit dependency waits before it offers free slots to new sessions. */
export class Autopilot {
  private readonly options: Options;
  private readonly stopping = new AbortController();
  private readonly resuming = new Set<TurnEnd>();
  private readonly launching = new Set<string>();
  private readonly pending = new Set<Promise<void>>();
  private scheduled = false;

  constructor(options: Options) {
    this.options = options;
  }

  start(): void {
    this.options.notifier.on('changed', this.changed);
    this.wake();
  }

  async stop(): Promise<void> {
    this.options.notifier.off('changed', this.changed);
    this.stopping.abort();
    await Promise.allSettled(this.pending);
  }

  private readonly changed = ({ topic }: { topic: string }) => {
    if (topic === 'projects' || topic === 'sessions' || topic === 'git') this.wake();
  };

  /** A Stop hook can release a wait without another session change. */
  wake(): void {
    if (this.scheduled || this.stopping.signal.aborted) return;
    this.scheduled = true;
    setImmediate(() => {
      this.scheduled = false;
      if (this.stopping.signal.aborted) return;
      const { projects, sessions } = this.options;
      sessions.retryProjectPrompts((session) => this.canWake(session));
      for (const id of projects.autopilotProjects()) this.reconcile(projects.get(id));
    });
  }

  private track(work: Promise<void>): void {
    this.pending.add(work);
    void work
      .catch((error: unknown) => {
        process.stderr.write(`Project autopilot failed: ${String(error)}\n`);
      })
      .finally(() => this.pending.delete(work));
  }

  reservedWake(session: SessionRecord): string | undefined {
    const { turns } = this.options;
    const wake = turns.submittedWakeId(session);
    if (wake) return wake;
    if (session.state === 'waiting' && turns.hasSubmittedResume(session.id))
      return `dependency:${session.waitingSince}`;
  }

  private occupiesSlot(session: SessionRecord): boolean {
    const { sessions, turns } = this.options;
    const { id, state } = session;
    const end = turns.turnEnd(id);
    return (
      this.options.pendingStop(id) ||
      !!this.reservedWake(session) ||
      state === 'working' ||
      state === 'starting' ||
      (state === 'needs_you' && session.attentionKind === 'permission') ||
      // SessionStart can report idle before the agent begins its first turn.
      ((state === 'idle' || (state === 'needs_you' && session.attentionKind === 'review')) &&
        sessions.hasPendingPrompt(id)) ||
      (state === 'waiting' && !!end && this.resuming.has(end))
    );
  }

  private capacity(view: ProjectView, except?: string): number {
    const { projects, store } = this.options;
    let slots = (view.autopilot?.limit ?? 0) - projects.startingSessions(view.project.id);
    for (const id of view.sessionIds) {
      if (id === except) continue;
      const session = store.getSession(id);
      if (session && this.occupiesSlot(session)) slots--;
    }
    return slots;
  }

  canReopenPrompt(session: SessionRecord): boolean {
    const view = session.projectId && this.enabled(session.projectId);
    return !!view && this.capacity(view, session.id) > 0;
  }

  canWake(session: SessionRecord, retry: boolean | string = false): boolean {
    if (!session.projectId || session.state === 'working') return true;
    const view = this.enabled(session.projectId);
    if (!view) return true;
    if (retry && this.options.turns.hasSubmittedWake(session, retry === true ? null : retry))
      return this.capacity(view) >= 0;
    return !this.occupiesSlot(session) && this.capacity(view) > 0;
  }

  reserveWake(
    sessionId: string,
    feedbackBatch?: string,
    viaInbox = false,
  ): (() => void) | undefined {
    const session = this.options.store.getSession(sessionId);
    if (!session?.projectId) return;
    if (session.state === 'working' && !(viaInbox && this.options.sessions.isCodexSession(session)))
      return;
    if (this.options.turns.hasSubmittedWake(session)) return;
    const undo = this.options.turns.reserveWake(session, feedbackBatch);
    return () => {
      undo();
      this.wake();
      this.options.retryNotes?.();
    };
  }

  private reconcile(view: ProjectView, tried = new Set<TurnEnd>()): void {
    let slots = this.options.projects.startDecisionReviews(view, this.capacity(view), () => {
      const current = this.enabled(view.project.id);
      return (
        !!current && current.autopilot?.decisionMode === 'delegated' && this.capacity(current) >= 0
      );
    });
    for (const sessionId of view.sessionIds) {
      if (slots <= 0) return;
      const end = this.options.turns.turnEnd(sessionId);
      if (
        !end ||
        tried.has(end) ||
        this.resuming.has(end) ||
        end.resumeSubmitted ||
        !this.canResume(view, sessionId, end)
      )
        continue;
      this.resuming.add(end);
      tried.add(end);
      this.track(this.resume(view.project.id, sessionId, end, tried));
      slots--;
    }
    if (slots <= 0) return;
    for (const group of readyGroups(view, this.launching).slice(0, slots))
      this.track(this.launch(view, group));
  }

  private enabled(projectId: string): ProjectView | undefined {
    const { store, projects } = this.options;
    if (this.stopping.signal.aborted || !store.project(projectId)) return;
    const view = projects.get(projectId);
    if (view.autopilot?.enabled) return view;
  }

  private async launch(view: ProjectView, { path, stepIds }: Group): Promise<void> {
    const { sessions, projects, config } = this.options;
    const projectId = view.project.id;
    const prompt = view.autopilot!.prompt ?? config().autopilotPrompt;
    const sameSteps = (now: ProjectView, sessionId?: string) => {
      if (sessionId && !now.sessionIds.includes(sessionId)) return false;
      return stepIds.every((id) => {
        const step = now.steps.find((one) => one.id === id);
        return (
          step?.sessionId === (sessionId ?? null) &&
          step.title === view.steps.find((one) => one.id === id)?.title &&
          isReadyForAutopilot({ ...step, sessionId: null }, now.steps) &&
          autopilotRepository(step, now.repositories)?.path === path
        );
      });
    };
    const current = (sessionId?: string) => {
      const now = this.enabled(projectId);
      return !!now && this.capacity(now) >= 0 && sameSteps(now, sessionId);
    };
    const onFailure = (message: string) => {
      const now = this.enabled(projectId);
      if (!now || !sameSteps(now)) return;
      projects.request(
        projectId,
        { kind: 'recordStartFailure', stepIds, message },
        { sessionId: null, confirmed: [] },
      );
    };
    for (const id of stepIds) this.launching.add(id);
    try {
      await sessions.create({ cwd: path, projectId, stepIds }, 'agent', {
        alwaysWorktree: true,
        autopilot: { prompt, current, onFailure },
      });
    } catch (error) {
      if (error instanceof RpcError && error.code === 'cancelled') return;
      onFailure(error instanceof Error ? error.message : String(error));
    } finally {
      for (const id of stepIds) this.launching.delete(id);
      this.wake();
    }
  }

  private canResume(view: ProjectView, sessionId: string, end: TurnEnd): boolean {
    if (end.waitingFor !== 'external' || !view.sessionIds.includes(sessionId)) return false;
    if (end.delegatedDecision) {
      const { id, projectId, revision } = end.delegatedDecision;
      const decision = view.design?.decisions.find((d) => d.id === id);
      if (
        view.project.id !== projectId ||
        decision?.sessionId !== sessionId ||
        decision.revision !== revision ||
        decision.status === 'pending'
      )
        return false;
    } else {
      const step = view.steps.find((s) => s.id === end.dependencyStepId);
      if (
        step?.sessionId !== sessionId ||
        step.state === 'done' ||
        !hasCompletedDependencies(step, view.steps)
      )
        return false;
    }
    const { pendingStop, store } = this.options;
    const session = store.getSession(sessionId);
    return (
      session?.state === 'waiting' &&
      !this.options.turns.hasSubmittedWake(session) &&
      !session.outside &&
      !session.needsReopen &&
      (!end.dependencyWait ||
        (session.agentSessionId === end.dependencyWait.conversationId &&
          session.waitingSince === end.dependencyWait.waitingSince)) &&
      !!end.waitingOn &&
      (session.attention === end.waitingOn ||
        session.attention === end.waitingOn.replace(/\s+/g, ' ')) &&
      !pendingStop(sessionId) &&
      !store.pendingQuestions(sessionId).length &&
      !view.pending.some((pending) => pending.requestedBy === sessionId)
    );
  }

  private async resume(
    projectId: string,
    sessionId: string,
    end: TurnEnd,
    tried: Set<TurnEnd>,
  ): Promise<void> {
    const { sessions, turns } = this.options;
    const current = () => {
      const now = this.enabled(projectId);
      return (
        !!now &&
        this.capacity(now) >= 0 &&
        turns.turnEnd(sessionId) === end &&
        this.canResume(now, sessionId, end)
      );
    };
    const submitted = () => {
      if (!end.resumeSubmitted) turns.setResumeSubmitted(sessionId, end, true);
    };
    try {
      await sessions.refreshAgents();
      const purpose = 'project step is unblocked';
      if (
        !current() ||
        !sessions.agentRunning(sessionId) ||
        !sessions.takesMessage(sessionId, purpose)
      )
        return;
      const message = end.delegatedDecision
        ? `[sessionhub project] Decision ${end.delegatedDecision.id} has a verdict. Call read_decision and read_project, then continue under the published design.`
        : `[sessionhub project] The prerequisites of your step ${end.dependencyStepId} no longer block it. Call read_project and read_step, then continue your work on that step.`;
      const sent = await sessions.deliverToAgent(sessionId, message, {
        label: { from: 'sessionhub', purpose },
        signal: this.stopping.signal,
        expireOnRestart: true,
        ready: current,
        canSubmit: current,
        beforeSubmit: submitted,
        onInboxRejected: () => turns.setResumeSubmitted(sessionId, end, false),
        returnOnInboxRejection: true,
        onSubmitted: submitted,
        onUnconfirmed: submitted,
      });
      if (sent) submitted();
    } finally {
      this.resuming.delete(end);
      if (!end.resumeSubmitted) {
        const view = this.enabled(projectId);
        if (view) {
          this.reconcile(view, tried);
          this.options.retryNotes?.();
        }
      }
    }
  }
}
