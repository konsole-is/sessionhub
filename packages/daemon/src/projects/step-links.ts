import {
  phaseLinks,
  type Phase,
  type PhaseItem,
  type PhaseLink,
  type PhaseState,
  type ProjectStep,
} from '@sessionhub/protocol';
import type { SessionRecord, Store } from '../store/store.ts';
import type { ProjectService } from './project-service.ts';

const OUTSIDE = 'This session is not in a project, so sessionhub left out each step_id.';

/**
 * Links report phases and items to project steps. An archived session keeps only its own
 * links and cannot update steps. Active sessions keep their steps and can take free steps
 * or those of archived sessions with an `assign` change. Each refused id leaves the report
 * and gets one line in `refused`. The optional `build` can restore earlier links in the
 * corrected report. Linked steps follow their phases in state and links. A step that loses
 * its last link keeps its session and state.
 */
export function linkPhases(
  projects: ProjectService,
  store: Store,
  session: SessionRecord,
  reported: Phase[],
  build?: (reported: Phase[]) => Phase[],
): { phases: Phase[]; refused: string[] } {
  const phases = build ? build(reported) : reported;
  const ids = linkedStepIds(phases);
  if (ids.size === 0) return { phases, refused: [] };
  if (session.state === 'archived') {
    const dropped = store.unheldProjectStepIds(session.id, ids);
    return {
      phases: withoutStepLinks(phases, dropped),
      refused: [...dropped].map((id) => `An archived session cannot take step ${id}.`),
    };
  }
  const projectId = projects.projectOf(session.id);
  if (projectId === null) return { phases: withoutStepLinks(phases, ids), refused: [OUTSIDE] };

  const refused: string[] = [];
  const dropped = new Set<string>();
  for (const stepId of ids) {
    const line = take(projects, store, projectId, session.id, stepId);
    if (line !== null) {
      refused.push(line);
      dropped.add(stepId);
    }
  }
  if (dropped.size > 0 && build) {
    const restored = linkPhases(
      projects,
      store,
      session,
      build(withoutStepLinks(reported, dropped)),
    );
    return { phases: restored.phases, refused: [...refused, ...restored.refused] };
  }
  const linked = dropped.size > 0 ? withoutStepLinks(phases, dropped) : phases;
  const entries = entriesOf(linked);
  for (const step of projects.get(projectId).steps) {
    if (step.sessionId !== session.id) continue;
    const own = entries.filter((entry) => entry.stepId === step.id);
    if (own.length === 0) continue;
    const state = stepState(own.map((entry) => entry.state));
    const links = unionOf(own.flatMap((entry) => phaseLinks(entry)));
    if (state === step.state && sameLinks(links, step.links)) continue;
    projects.request(
      projectId,
      { kind: 'reportStep', stepId: step.id, state, links },
      { sessionId: session.id, confirmed: [] },
    );
  }
  return { phases: linked, refused };
}

/**
 * Makes sure that the session holds the step, and takes it when it is free or when the session
 * that did it is archived. Returns null when the session holds it, else the line that says why
 * the link was refused.
 */
function take(
  projects: ProjectService,
  store: Store,
  projectId: string,
  sessionId: string,
  stepId: string,
): string | null {
  const step = findStep(projects, projectId, stepId);
  if (!step) return `The plan has no step ${stepId}. Call read_project for the step ids.`;
  if (step.sessionId === sessionId) return null;
  const { archivedSessionIds = [] } = projects.get(projectId);
  if (step.sessionId === null || archivedSessionIds.includes(step.sessionId)) {
    const decision = projects.request(
      projectId,
      {
        kind: 'changePlan',
        changes: [{ kind: 'assign', stepId, sessionId }],
        reason: null,
        touches: [],
      },
      { sessionId, confirmed: [] },
    );
    if (decision.kind === 'allow') return null;
    if (decision.kind === 'refuse') return decision.message;
  }
  // Another session holds the step, or took it first.
  const holder = findStep(projects, projectId, stepId)?.sessionId ?? null;
  const title = holder === null ? 'another session' : (store.getSession(holder)?.title ?? holder);
  return `Step "${step.title}" belongs to ${title}. Ask for it with propose_plan_change.`;
}

function findStep(projects: ProjectService, projectId: string, stepId: string) {
  return projects.get(projectId).steps.find((step): step is ProjectStep => step.id === stepId);
}

/** Doing while one linked phase is doing, else waiting while one waits, else done when all are. */
function stepState(states: PhaseState[]): PhaseState {
  if (states.includes('doing')) return 'doing';
  if (states.includes('waiting')) return 'waiting';
  return states.every((state) => state === 'done') ? 'done' : 'next';
}

function entriesOf(phases: Phase[]): PhaseItem[] {
  return phases.flatMap((phase) => [phase, ...(phase.items ?? [])]);
}

/** A fresh set of project step ids from both phases and their items. */
export function linkedStepIds(phases: Phase[]): Set<string> {
  return new Set(entriesOf(phases).flatMap((entry) => entry.stepId ?? []));
}

/** Copies of the phases and items without the listed project step links. */
export function withoutStepLinks(phases: Phase[], stepIds: Set<string>): Phase[] {
  const strip = <T extends PhaseItem>(entry: T): T => {
    if (entry.stepId === undefined || !stepIds.has(entry.stepId)) return entry;
    const { stepId: _dropped, ...rest } = entry;
    return rest as T;
  };
  return phases.map((phase) => ({
    ...strip(phase),
    ...(phase.items ? { items: phase.items.map(strip) } : {}),
  }));
}

function unionOf(links: PhaseLink[]): PhaseLink[] {
  const seen = new Set<string>();
  return links.filter((link) => {
    const key = JSON.stringify(link);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function sameLinks(a: PhaseLink[], b: PhaseLink[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
