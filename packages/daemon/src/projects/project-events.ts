import { reconcileDesignPlan } from './design-plan.ts';
import { emptyProjectDesign } from '@sessionhub/protocol';
import type {
  DecisionComment,
  PhaseLink,
  PhaseState,
  PlanChange,
  PlanChangeTouch,
  Project,
  ProjectDesign,
  ProjectFile,
  ProjectRepository,
  ProjectStep,
} from '@sessionhub/protocol';

/** What one event of the log of a project says. */
export type ProjectEventBody =
  | { kind: 'design.changed'; patch: Partial<ProjectDesign>; changes: AppliedPlanChange[] }
  | { kind: 'discussion.changed'; decisionId: string; comments: DecisionComment[] }
  | { kind: 'file.shared'; file: ProjectFile }
  | { kind: 'project.made'; name: string; ownerId: string }
  | { kind: 'session.joined'; sessionId: string }
  | { kind: 'session.left'; sessionId: string }
  | { kind: 'repository.added'; name: string; path: string; replaces?: string }
  // changes: as tested, each `add` with the id that the daemon made. reason and touches: of a confirmed stop.
  | {
      kind: 'plan.changed';
      changes: AppliedPlanChange[];
      reason: string | null;
      touches: PlanChangeTouch[];
    }
  | { kind: 'step.reported'; stepId: string; state: PhaseState; links: PhaseLink[] };

/** A plan change as the log holds it: an `add` carries the id of its new step. */
export type AppliedPlanChange =
  Exclude<PlanChange, { kind: 'add' }> | (Extract<PlanChange, { kind: 'add' }> & { id: string });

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
  project: Project;
  /** In plan order. */
  steps: ProjectStep[];
  /** In join order. */
  sessionIds: string[];
  repositories: ProjectRepository[];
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
  const next = applyBody(state, body);
  return next === state ? state : { ...next, project: { ...next.project, updatedAt: event.at } };
}

/** The state after the body, or the same object when the body changes nothing it knows. */
function applyBody(state: ProjectState, body: ProjectEventBody): ProjectState {
  switch (body.kind) {
    case 'design.changed': {
      const current = state.design ?? emptyProjectDesign();
      const design = { ...current, ...body.patch };
      if (body.patch.decisions) {
        const updated = new Map(body.patch.decisions.map((d) => [d.id, d]));
        design.decisions = [
          ...new Map([...current.decisions.map((d) => [d.id, d] as const), ...updated]).values(),
        ];
      }
      return { ...body.changes.reduce(applyChange, state), design };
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
        steps: state.steps.map((step) =>
          step.sessionId === body.sessionId ? { ...step, sessionId: null } : step,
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
      return body.changes.reduce(
        applyChange,
        state.design
          ? { ...state, design: reconcileDesignPlan(state.design, state.steps, body.changes) }
          : state,
      );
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

export function applyChange(state: ProjectState, change: AppliedPlanChange): ProjectState {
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
  const step = state.steps.find((candidate) => candidate.id === change.stepId);
  if (!step) return state;
  const others = state.steps.filter((candidate) => candidate !== step);
  switch (change.kind) {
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
      return { ...state, steps: others };
    default:
      return state;
  }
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
