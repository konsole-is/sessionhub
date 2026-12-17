import type { PlanChange, PlanChangeTouch } from '@sessionhub/protocol';
import type { Store } from '../store/store.ts';
import { applyEvent, type ProjectEvent, type ProjectState } from './project-events.ts';

/**
 * One touch for each of `stepIds`: the step, its holder, and how many of the holder's phases
 * and items that name the step in its latest status report are done.
 */
export function touchesOf(store: Store, state: ProjectState, stepIds: string[]): PlanChangeTouch[] {
  return stepIds.flatMap((stepId) => {
    const step = state.steps.find((candidate) => candidate.id === stepId);
    if (!step?.sessionId) return [];
    const linked = (store.getStatus(step.sessionId)?.phases ?? [])
      .flatMap((phase) => [phase, ...(phase.items ?? [])])
      .filter((entry) => entry.stepId === stepId);
    return [
      {
        stepId,
        stepTitle: step.title,
        sessionId: step.sessionId,
        sessionTitle: sessionTitle(store, step.sessionId),
        state: step.state,
        phasesDone: linked.filter((entry) => entry.state === 'done').length,
        phasesTotal: linked.length,
      },
    ];
  });
}

/**
 * The changes of a pending change that still apply to the plan, in order, and one plain line
 * for each change that no longer does: it names a step that is gone, or a session that left
 * the project. `titles` gives the title of a step that the plan no longer holds.
 */
export function stillApplying(
  store: Store,
  state: ProjectState,
  changes: PlanChange[],
  titles: Map<string, string>,
): { changes: PlanChange[]; skipped: string[] } {
  const present = new Set(state.steps.map((step) => step.id));
  const titleOf = (stepId: string) =>
    state.steps.find((step) => step.id === stepId)?.title ?? titles.get(stepId) ?? stepId;
  const kept: PlanChange[] = [];
  const skipped: string[] = [];
  for (const change of changes) {
    if (change.kind === 'summary') {
      kept.push(change);
      continue;
    }
    const reason = whySkipped(change);
    if (reason === null) {
      kept.push(change);
      if (change.kind === 'remove') present.delete(change.stepId);
    } else {
      const title = change.kind === 'add' ? change.title : titleOf(change.stepId);
      skipped.push(`${VERBS[change.kind]} step "${title}": ${reason}`);
    }
  }
  return { changes: kept, skipped };

  function whySkipped(change: StepChange): string | null {
    if (change.kind !== 'add' && !present.has(change.stepId))
      return 'the step is no longer in the plan.';
    const after = change.kind === 'add' || change.kind === 'move' ? change.after : null;
    if (after !== null && !present.has(after))
      return `step "${titleOf(after)}" is no longer in the plan.`;
    const sessionId = change.kind === 'add' || change.kind === 'assign' ? change.sessionId : null;
    if (sessionId !== null && !state.sessionIds.includes(sessionId))
      return `${sessionTitle(store, sessionId)} is no longer in the project.`;
    return null;
  }
}

/** The last title of each step that the log ever held, removed steps included. */
export function stepTitles(events: ProjectEvent[]): Map<string, string> {
  const titles = new Map<string, string>();
  let state: ProjectState | null = null;
  for (const event of events) {
    state = applyEvent(state, event);
    for (const step of state?.steps ?? []) titles.set(step.id, step.title);
  }
  return titles;
}

type StepChange = Exclude<PlanChange, { kind: 'summary' }>;

const VERBS: Record<StepChange['kind'], string> = {
  add: 'Add',
  rename: 'Rename',
  move: 'Move',
  assign: 'Assign',
  remove: 'Remove',
};

function sessionTitle(store: Store, sessionId: string): string {
  return store.getSession(sessionId)?.title ?? sessionId;
}
