import {
  isPlanAdvice,
  type PlanAdvice,
  type PlanChange,
  type PlanChangeTouch,
  type PlanEdit,
} from '@sessionhub/protocol';
import type { Store } from '../store/store.ts';
import { applyEvent, applyPlan, type ProjectEvent, type ProjectState } from './project-events.ts';
import { decide } from './project-rules.ts';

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
 * the project, or the rules refuse its wait or recommendation by now. `titles` gives the
 * title of a step that the plan no longer holds.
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
  // What the kept changes leave behind, such as the waits and the phases.
  let after = state;
  const keep = (change: PlanChange) => {
    kept.push(change);
    // An added step has no id yet, and no change of the call can name it.
    if (change.kind !== 'add') after = applyPlan(after, [change]);
  };
  for (const change of changes) {
    if (change.kind === 'summary') {
      keep(change);
      continue;
    }
    if (isPlanAdvice(change)) {
      const reason = whyAdviceSkipped(change);
      if (reason === null) keep(change);
      else {
        const first = change.kind === 'recommend' ? change.stepIds[0]! : change.stepId;
        skipped.push(`${ADVICE_VERBS[change.kind]} step "${titleOf(first)}": ${reason}`);
      }
      continue;
    }
    const reason = whySkipped(change);
    if (reason === null) {
      keep(change);
      if (change.kind === 'remove') present.delete(change.stepId);
    } else {
      const title = change.kind === 'add' ? change.title : titleOf(change.stepId);
      skipped.push(`${VERBS[change.kind]} step "${title}": ${reason}`);
    }
  }
  return { changes: kept, skipped };

  function whyAdviceSkipped(change: PlanAdvice): string | null {
    const named = change.kind === 'recommend' ? change.stepIds : [change.stepId];
    if (named.some((id) => !present.has(id))) return 'the step is no longer in the plan.';
    if ('on' in change && !present.has(change.on))
      return `step "${titleOf(change.on)}" is no longer in the plan.`;
    const decision = decide(
      after,
      { kind: 'changePlan', changes: [change], reason: null, touches: [] },
      { memberId: after.project.ownerId, sessionId: null, confirmed: [] },
    );
    return decision.kind === 'refuse' ? decision.message : null;
  }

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

type StepChange = Exclude<PlanEdit, { kind: 'summary' }>;

const VERBS: Record<StepChange['kind'], string> = {
  add: 'Add',
  rename: 'Rename',
  move: 'Move',
  assign: 'Assign',
  remove: 'Remove',
};

const ADVICE_VERBS: Record<PlanAdvice['kind'], string> = {
  wait: 'Record a wait of',
  unwait: 'Remove a wait of',
  recommend: 'Recommend',
  unrecommend: 'Remove the recommendation of',
};

function sessionTitle(store: Store, sessionId: string): string {
  return store.getSession(sessionId)?.title ?? sessionId;
}
