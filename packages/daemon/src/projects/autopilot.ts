import {
  autopilotRepository,
  isReadyForAutopilot,
  RpcError,
  type Config,
  type ProjectStep,
  type ProjectView,
} from '@sessionhub/protocol';
import type { TurnEnd, TurnReports } from '../agents/turn-reports.ts';
import type { Notifier } from '../notifier.ts';
import type { SessionService } from '../sessions/session-service.ts';
import type { Store } from '../store/store.ts';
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
}

/** Resumes explicit dependency waits before it offers free slots to new sessions. */
export class Autopilot {
  private readonly options: Options;
  private readonly stopping = new AbortController();
  private readonly resuming = new Set<TurnEnd>();
  private readonly submitted = new WeakSet<TurnEnd>();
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
      const { projects } = this.options;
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

  private capacity(view: ProjectView): number {
    const { projects, sessions, store, turns } = this.options;
    let slots = (view.autopilot?.limit ?? 0) - projects.startingSessions(view.project.id);
    for (const id of view.sessionIds) {
      const state = store.getSession(id)?.state;
      const end = turns.turnEnd(id);
      if (
        state === 'working' ||
        state === 'starting' ||
        // SessionStart can report idle before the agent begins its first turn.
        (state === 'idle' && sessions.hasPendingPrompt(id)) ||
        (state === 'waiting' && end && (this.resuming.has(end) || this.submitted.has(end)))
      )
        slots--;
    }
    return slots;
  }

  private reconcile(view: ProjectView, tried = new Set<TurnEnd>()): void {
    let slots = this.capacity(view);
    for (const step of view.steps) {
      if (slots <= 0) return;
      const sessionId = step.sessionId;
      if (!sessionId) continue;
      const end = this.options.turns.turnEnd(sessionId);
      if (
        !end ||
        tried.has(end) ||
        this.resuming.has(end) ||
        this.submitted.has(end) ||
        !this.canResume(view, step, sessionId, end)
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

  private canResume(
    view: ProjectView,
    step: ProjectStep,
    sessionId: string,
    end: TurnEnd,
  ): boolean {
    if (
      end.waitingFor !== 'external' ||
      end.dependencyStepId !== step.id ||
      step.sessionId !== sessionId ||
      !step.dependenciesDeclared ||
      !step.waits?.length ||
      step.state === 'done' ||
      !view.sessionIds.includes(sessionId)
    )
      return false;
    const { pendingStop, store } = this.options;
    const session = store.getSession(sessionId);
    return (
      session?.state === 'waiting' &&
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
      !view.pending.some((pending) => pending.requestedBy === sessionId) &&
      step.waits.every((wait) =>
        view.steps.some((other) => other.id === wait.on && other.state === 'done'),
      )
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
      const step = now?.steps.find((one) => one.id === end.dependencyStepId);
      return (
        !!now &&
        !!step &&
        this.capacity(now) >= 0 &&
        turns.turnEnd(sessionId) === end &&
        this.canResume(now, step, sessionId, end)
      );
    };
    const submitted = () => this.submitted.add(end);
    try {
      await sessions.refreshAgents();
      const purpose = 'project prerequisites are done';
      if (
        !current() ||
        !sessions.agentRunning(sessionId) ||
        !sessions.takesMessage(sessionId, purpose)
      )
        return;
      const message = `[sessionhub project] The prerequisites of your step ${end.dependencyStepId} are done. Call read_project and read_step, then continue your work on that step.`;
      const sent = await sessions.deliverToAgent(sessionId, message, {
        label: { from: 'sessionhub', purpose },
        signal: this.stopping.signal,
        expireOnRestart: true,
        ready: current,
        canSubmit: current,
        beforeSubmit: () => turns.persistDependencyWait(sessionId, end, false),
        onInboxRejected: () => turns.persistDependencyWait(sessionId, end, true),
        onSubmitted: submitted,
        onUnconfirmed: submitted,
      });
      if (sent) submitted();
    } finally {
      this.resuming.delete(end);
      if (!this.submitted.has(end)) {
        const view = this.enabled(projectId);
        if (view) this.reconcile(view, tried);
      }
    }
  }
}
