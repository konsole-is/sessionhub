import type { PhaseLink, PhaseState, PlanChange, PlanChangeTouch } from '@sessionhub/protocol';
import type { ProjectState } from './project-events.ts';

/** Who asks for a change to a project. */
export interface Actor {
  memberId: string;
  /** The asking session, null for the app. */
  sessionId: string | null;
  /** The step and holder pairs that the owner saw and confirmed. Empty for a first request. */
  confirmed: { stepId: string; sessionId: string }[];
}

/** One change that a member asks for. An allowed request becomes one event of the log. */
export type ProjectRequest =
  // reason and touches go into the `plan.changed` event as they are. touches: of a confirmed stop, else empty.
  | { kind: 'changePlan'; changes: PlanChange[]; reason: string | null; touches: PlanChangeTouch[] }
  | { kind: 'joinSession'; sessionId: string }
  | { kind: 'leaveSession'; sessionId: string }
  | { kind: 'addRepository'; name: string; path: string; replaces?: string }
  | { kind: 'reportStep'; stepId: string; state: PhaseState; links: PhaseLink[] };

/**
 * The answer to a request. `refuse` carries an RpcError code: `not_owner`, `unknown_step`,
 * `not_in_project` or `held` from `decide`, and `in_other_project` from
 * `ProjectService.request`. `stop` names the steps, held by other sessions, that the owner
 * must confirm before the change lands.
 */
export type Decision =
  | { kind: 'allow' }
  | { kind: 'refuse'; code: string; message: string }
  | { kind: 'stop'; stepIds: string[] };

/**
 * Tests a request against the rules of the project. A refusal wins over a stop: a request
 * with one refused change is refused as a whole.
 */
export function decide(state: ProjectState, request: ProjectRequest, actor: Actor): Decision {
  if (actor.memberId !== state.project.ownerId)
    return refuse('not_owner', 'Only the owner of the project can change it.');
  switch (request.kind) {
    case 'changePlan':
      return decidePlan(state, request.changes, actor);
    case 'reportStep': {
      const step = state.steps.find((candidate) => candidate.id === request.stepId);
      if (!step) return unknownStep(request.stepId);
      if (actor.sessionId === null || step.sessionId !== actor.sessionId)
        return refuse('held', `Step "${step.title}" is not held by the reporting session.`);
      return { kind: 'allow' };
    }
    default:
      return { kind: 'allow' };
  }
}

function decidePlan(state: ProjectState, changes: PlanChange[], actor: Actor): Decision {
  const holders = new Map(state.steps.map((step) => [step.id, step.sessionId]));
  const stopped = new Set<string>();
  for (const change of changes) {
    if (change.kind === 'summary') continue;
    const after = change.kind === 'add' || change.kind === 'move' ? change.after : null;
    if (after !== null && !holders.has(after)) return unknownStep(after);
    const sessionId = change.kind === 'add' || change.kind === 'assign' ? change.sessionId : null;
    if (sessionId !== null && !state.sessionIds.includes(sessionId))
      return refuse('not_in_project', `Session ${sessionId} is not in the project.`);
    if (change.kind === 'add') continue;
    if (!holders.has(change.stepId)) return unknownStep(change.stepId);
    const holder = holders.get(change.stepId) ?? null;
    if (holder !== null && holder !== actor.sessionId && !confirmed(actor, change.stepId, holder))
      stopped.add(change.stepId);
    // A later change of the same request cannot name a step that this one removed.
    if (change.kind === 'remove') holders.delete(change.stepId);
  }
  return stopped.size > 0 ? { kind: 'stop', stepIds: [...stopped] } : { kind: 'allow' };
}

function confirmed(actor: Actor, stepId: string, holder: string): boolean {
  return actor.confirmed.some((pair) => pair.stepId === stepId && pair.sessionId === holder);
}

function unknownStep(stepId: string): Decision {
  return refuse('unknown_step', `The plan has no step ${stepId}.`);
}

function refuse(code: string, message: string): Decision {
  return { kind: 'refuse', code, message };
}
