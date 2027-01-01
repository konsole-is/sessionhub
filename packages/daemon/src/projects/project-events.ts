import { reconcileDesignPlan } from './design-plan.ts';
import { emptyProjectDesign } from '@sessionhub/protocol';
import type {
  DecisionComment,
  PhaseLink,
  PhaseState,
  PlanAdvice,
  PlanChangeTouch,
  PlanEdit,
  Project,
  ProjectAutopilot,
  ProjectDesign,
  ProjectFile,
  ProjectRepository,
  ProjectStep,
  StepDeclaration,
  StepRecommendation,
  StepWait,
} from '@sessionhub/protocol';

/** What one event of the log of a project says. */
export type ProjectEventBody =
  | { kind: 'design.changed'; patch: Partial<ProjectDesign>; changes: AppliedPlanChange[] }
  | { kind: 'discussion.changed'; decisionId: string; comments: DecisionComment[] }
  | { kind: 'file.shared'; file: ProjectFile }
  | { kind: 'project.made'; name: string; ownerId: string }
  | { kind: 'project.renamed'; name: string }
  | { kind: 'autopilot.changed'; settings: Omit<ProjectAutopilot, 'failures'> }
  | { kind: 'autopilot.failed'; failure: ProjectAutopilot['failures'][number] }
  | { kind: 'session.joined'; sessionId: string }
  // archived: the session left because it was archived, so its finished work stays its own.
  | { kind: 'session.left'; sessionId: string; archived?: true }
  | { kind: 'repository.added'; name: string; path: string; replaces?: string }
  // changes: as tested, each `add` with the id that the daemon made. reason and touches: of a confirmed stop.
  | {
      kind: 'plan.changed';
      changes: AppliedPlanChange[];
      reason: string | null;
      touches: PlanChangeTouch[];
    }
  | { kind: 'step.reported'; stepId: string; state: PhaseState; links: PhaseLink[] };

/** A plan edit as the log holds it: an `add` carries the id of its new step. */
export type AppliedPlanEdit =
  Exclude<PlanEdit, { kind: 'add' }> | (Extract<PlanEdit, { kind: 'add' }> & { id: string });

/** A plan change as the log holds it. */
export type AppliedPlanChange = AppliedPlanEdit | PlanAdvice | StepDeclaration;

export interface ProjectEvent {
  projectId: string;
  /** 1 for `project.made`, then one more for each event of the project. */
  seq: number;
  at: number;
  /** The member that asked for the change. */
  memberId: string;
  /** The session that asked for the change, null for the app. */
  sessionId: string | null;
  body: ProjectEventBody;
}

/** A project as its log builds it, without the pending changes, which are not in the log. */
export interface ProjectState {
  design?: ProjectDesign;
  autopilot?: ProjectAutopilot;
  project: Project;
  /** In plan order. */
  steps: ProjectStep[];
  /** In join order. */
  sessionIds: string[];
  /** The sessions that left because they were archived, the first archived first. */
  archivedSessionIds?: string[];
  repositories: ProjectRepository[];
  /** Oldest first. A step is in one at most. */
  recommended?: StepRecommendation[];
}

/**
 * The state after one more event. An event of an unknown kind returns the state unchanged.
 * Before `project.made` the state is null, and every other event leaves it null. A change of
 * `plan.changed` that names a missing step is left out, and an `add` after a missing step
 * goes last. The state that it gets stays as it was.
 */
export function applyEvent(state: ProjectState | null, event: ProjectEvent): ProjectState | null {
  const body = event.body;
  if (!state) {
    if (body.kind !== 'project.made') return null;
    return {
      project: {
        id: event.projectId,
        name: body.name,
        summary: '',
        ownerId: body.ownerId,
        createdAt: event.at,
        updatedAt: event.at,
      },
      steps: [],
      sessionIds: [],
      repositories: [],
    };
  }
  const next = applyBody(state, body, event.sessionId);
  return next === state ? state : { ...next, project: { ...next.project, updatedAt: event.at } };
}

/** The state after the body, or the same object when the body changes nothing it knows. */
function applyBody(state: ProjectState, body: ProjectEventBody, by: string | null): ProjectState {
  switch (body.kind) {
    case 'project.renamed':
      return { ...state, project: { ...state.project, name: body.name } };
    case 'autopilot.changed':
      return {
        ...state,
        autopilot: {
          ...body.settings,
          failures: body.settings.enabled ? [] : (state.autopilot?.failures ?? []),
        },
      };
    case 'autopilot.failed':
      if (!state.autopilot) return state;
      return {
        ...state,
        autopilot: {
          ...state.autopilot,
          failures: [...state.autopilot.failures, body.failure],
        },
      };
    case 'design.changed': {
      const current = state.design ?? emptyProjectDesign();
      const design = { ...current, ...body.patch };
      if (body.patch.decisions) {
        const updated = new Map(body.patch.decisions.map((d) => [d.id, d]));
        design.decisions = [
          ...new Map([...current.decisions.map((d) => [d.id, d] as const), ...updated]).values(),
        ];
      }
      return onePhaseEach({ ...applyAll(state, body.changes, by), design });
    }
    case 'discussion.changed': {
      if (!state.design) return state;
      const decisions = state.design.decisions.map((decision) => {
        if (decision.id !== body.decisionId) return decision;
        const comments = new Map(decision.comments.map((c) => [c.id, c]));
        for (const comment of body.comments) comments.set(comment.id, comment);
        return { ...decision, comments: [...comments.values()] };
      });
      return { ...state, design: { ...state.design, decisions } };
    }
    case 'file.shared': {
      const current = state.design ?? emptyProjectDesign();
      return { ...state, design: { ...current, files: [...current.files, body.file] } };
    }
    case 'session.joined':
      return state.sessionIds.includes(body.sessionId)
        ? state
        : { ...state, sessionIds: [...state.sessionIds, body.sessionId] };
    case 'session.left':
      return {
        ...state,
        sessionIds: state.sessionIds.filter((id) => id !== body.sessionId),
        ...(body.archived && {
          archivedSessionIds: [...(state.archivedSessionIds ?? []), body.sessionId],
        }),
        steps: state.steps.map((step) =>
          step.sessionId === body.sessionId && !(body.archived && step.state === 'done')
            ? { ...step, sessionId: null }
            : step,
        ),
      };
    case 'repository.added': {
      const repositories = body.replaces
        ? state.repositories.filter((repo) => repo.path !== body.replaces)
        : state.repositories;
      if (repositories.some((repo) => repo.path === body.path))
        return repositories === state.repositories ? state : { ...state, repositories };
      return { ...state, repositories: [...repositories, { name: body.name, path: body.path }] };
    }
    case 'plan.changed':
      return applyPlan(state, body.changes, by);
    case 'step.reported':
      return {
        ...state,
        steps: state.steps.map((step) =>
          step.id === body.stepId ? { ...step, state: body.state, links: body.links } : step,
        ),
      };
    default:
      // project.made of a project that exists, or a kind from a newer sessionhub.
      return state;
  }
}

/** The state after the changes of one call. `by` is the session that asked, null for the owner. */
function applyPlan(
  state: ProjectState,
  changes: AppliedPlanChange[],
  by: string | null = null,
): ProjectState {
  const next = applyAll(state, changes, by);
  return state.design
    ? onePhaseEach({ ...next, design: reconcileDesignPlan(state.design, state.steps, changes) })
    : next;
}

function applyAll(state: ProjectState, changes: AppliedPlanChange[], by: string | null) {
  return changes.reduce((current, change) => applyChange(current, change, by), state);
}

/**
 * The owner starts a recommendation from its phase. So when its steps are in several phases by
 * now, it keeps the steps of the phase that holds the most of them.
 */
function onePhaseEach(state: ProjectState): ProjectState {
  const phases = state.design?.phases ?? [];
  if (!state.recommended?.length || phases.length === 0) return state;
  const recommended = state.recommended.map((one) => {
    const groups = Map.groupBy(one.stepIds, (id) => phases.find((p) => p.stepIds.includes(id))?.id);
    if (groups.size === 1) return one;
    const [stepIds] = [...groups.values()].toSorted((a, b) => b.length - a.length);
    return { ...one, stepIds: stepIds! };
  });
  return { ...state, recommended };
}

/** One change without its effect on the phases of the design. Use `applyPlan` for that. */
export function applyChange(
  state: ProjectState,
  change: AppliedPlanChange,
  by: string | null = null,
): ProjectState {
  if (change.kind === 'summary')
    return { ...state, project: { ...state.project, summary: change.text } };
  if (change.kind === 'add') {
    const step: ProjectStep = {
      id: change.id,
      title: change.title,
      state: 'next',
      sessionId: change.sessionId,
      links: [],
    };
    return { ...state, steps: insertAfter(state.steps, step, change.after) };
  }
  const recommended = state.recommended ?? [];
  if (change.kind === 'recommend') {
    const named = new Set(change.stepIds);
    const stepIds = state.steps.map((step) => step.id).filter((id) => named.has(id));
    if (stepIds.length === 0) return state;
    const others = recommended.filter((one) => !one.stepIds.some((id) => stepIds.includes(id)));
    return { ...state, recommended: [...others, { stepIds, reason: change.reason, by }] };
  }
  const step = state.steps.find((candidate) => candidate.id === change.stepId);
  if (!step) return state;
  const others = state.steps.filter((candidate) => candidate !== step);
  switch (change.kind) {
    case 'declare': {
      const { repository: _, ...rest } = step;
      const declared: ProjectStep = { ...rest, dependenciesDeclared: true };
      if (change.repository !== null) declared.repository = change.repository;
      return { ...state, steps: replace(state.steps, declared) };
    }
    case 'rename':
      return { ...state, steps: replace(state.steps, { ...step, title: change.title }) };
    case 'assign':
      return { ...state, steps: replace(state.steps, { ...step, sessionId: change.sessionId }) };
    case 'move':
      // A step after itself stays where it is.
      return change.after === step.id
        ? state
        : { ...state, steps: insertAfter(others, step, change.after) };
    case 'remove':
      return {
        ...state,
        steps: others.map((other) =>
          other.waits?.some((wait) => wait.on === step.id)
            ? withWaits(
                other,
                other.waits.filter((wait) => wait.on !== step.id),
              )
            : other,
        ),
        ...(recommended.length > 0 && {
          recommended: recommended.flatMap((one) => {
            const stepIds = one.stepIds.filter((id) => id !== step.id);
            return stepIds.length > 0 ? [{ ...one, stepIds }] : [];
          }),
        }),
      };
    case 'wait': {
      const { on, reason } = change;
      if (on === step.id || !others.some((other) => other.id === on)) return state;
      const waits = (step.waits ?? []).filter((wait) => wait.on !== on);
      return {
        ...state,
        steps: replace(state.steps, withWaits(step, [...waits, { on, reason, by }])),
      };
    }
    case 'unwait': {
      const waits = (step.waits ?? []).filter((wait) => wait.on !== change.on);
      return { ...state, steps: replace(state.steps, withWaits(step, waits)) };
    }
    case 'unrecommend':
      return {
        ...state,
        recommended: recommended.filter((one) => !one.stepIds.includes(step.id)),
      };
    default:
      return state;
  }
}

function withWaits({ waits: before, ...step }: ProjectStep, waits: StepWait[]): ProjectStep {
  // Each edit adds or removes one wait, or replaces the reason on an existing pair.
  if ((before?.length ?? 0) !== waits.length) delete step.dependenciesDeclared;
  return waits.length > 0 ? { ...step, waits } : step;
}

function replace(steps: ProjectStep[], step: ProjectStep): ProjectStep[] {
  return steps.map((candidate) => (candidate.id === step.id ? step : candidate));
}

function insertAfter(steps: ProjectStep[], step: ProjectStep, after: string | null): ProjectStep[] {
  if (after === null) return [step, ...steps];
  const index = steps.findIndex((candidate) => candidate.id === after);
  if (index < 0) return [...steps, step];
  return [...steps.slice(0, index + 1), step, ...steps.slice(index + 1)];
}
