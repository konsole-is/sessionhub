import {
  decisionModes,
  isPlanAdvice,
  type PhaseLink,
  type PhaseState,
  type PlanAdvice,
  type PlanChange,
  type PlanChangeTouch,
  type PlanEdit,
  type ProjectAutopilot,
  type ProjectDesign,
  type StepDeclaration,
} from '@sessionhub/protocol';
import { reconcileDesignPlan } from './design-plan.ts';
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
  | { kind: 'rename'; name: string }
  | ({ kind: 'setAutopilot' } & Omit<ProjectAutopilot, 'failures'>)
  | { kind: 'recordStartFailure'; stepIds: string[]; message: string }
  // reason and touches go into the `plan.changed` event as they are. touches: of a confirmed stop, else empty.
  | { kind: 'changePlan'; changes: PlanChange[]; reason: string | null; touches: PlanChangeTouch[] }
  | { kind: 'joinSession'; sessionId: string }
  | { kind: 'leaveSession'; sessionId: string; archived?: true }
  | { kind: 'addRepository'; name: string; path: string; replaces?: string }
  | { kind: 'reportStep'; stepId: string; state: PhaseState; links: PhaseLink[] };

/**
 * The answer to a request. `refuse` carries an RpcError code: `not_owner`, `unknown_step`,
 * `not_in_project`, `held` or `invalid` from `decide`, and `in_other_project` from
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
    case 'rename':
      if (actor.sessionId !== null)
        return refuse('not_owner', 'Only the owner can rename the project.');
      return { kind: 'allow' };
    case 'recordStartFailure':
      if (actor.sessionId !== null)
        return refuse('not_owner', 'Only the daemon can record an automatic start failure.');
      if (!state.autopilot?.enabled) return refuse('invalid', 'Autopilot is off for this project.');
      return { kind: 'allow' };
    case 'setAutopilot':
      if (actor.sessionId !== null)
        return refuse('not_owner', 'Only the owner can change autopilot.');
      if (request.decisionMode !== undefined && !decisionModes.includes(request.decisionMode))
        return refuse(
          'invalid',
          'Choose Manual, Delegated or Fully autonomous for project decisions.',
        );
      if (
        typeof request.enabled !== 'boolean' ||
        !Number.isSafeInteger(request.limit) ||
        request.limit < 1 ||
        (request.prompt !== null && typeof request.prompt !== 'string')
      )
        return refuse(
          'invalid',
          'Set enabled to true or false, a positive whole number for the limit and a prompt or null.',
        );
      return { kind: 'allow' };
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
  // An archived session does no more work, so a change to a step that names it needs no answer.
  const holders = new Map(
    state.steps.map(({ id, sessionId }) => [
      id,
      sessionId !== null && state.sessionIds.includes(sessionId) ? sessionId : null,
    ]),
  );
  const advice = new AdviceRules(state);
  const stopped = new Set<string>();
  for (const change of changes) {
    if (change.kind === 'summary') continue;
    if (isPlanAdvice(change) || change.kind === 'declare') {
      const named = change.kind === 'recommend' ? change.stepIds : [change.stepId];
      for (const id of [...named, ...('on' in change ? [change.on] : [])]) {
        if (typeof id !== 'string' || !id) return refuse('invalid', 'Provide a step ID.');
        if (!holders.has(id)) return unknownStep(id);
      }
      const refusal = advice.take(change);
      if (refusal !== null) return refuse('invalid', refusal);
      if (change.kind !== 'declare') continue;
    } else {
      const after = change.kind === 'add' || change.kind === 'move' ? change.after : null;
      if (after !== null && !holders.has(after)) return unknownStep(after);
      const sessionId = change.kind === 'add' || change.kind === 'assign' ? change.sessionId : null;
      if (sessionId !== null && !state.sessionIds.includes(sessionId))
        return refuse('not_in_project', `Session ${sessionId} is not in the project.`);
      advice.edit(change);
      if (change.kind === 'add') continue;
      if (!holders.has(change.stepId)) return unknownStep(change.stepId);
    }
    const holder = holders.get(change.stepId) ?? null;
    if (holder !== null && holder !== actor.sessionId && !confirmed(actor, change.stepId, holder))
      stopped.add(change.stepId);
    // A later change of the same request cannot name a step that this one removed.
    if (change.kind === 'remove') {
      holders.delete(change.stepId);
    }
  }
  return stopped.size > 0 ? { kind: 'stop', stepIds: [...stopped] } : { kind: 'allow' };
}

/** Tests waits, declarations and recommendations against the preceding changes in the request. */
class AdviceRules {
  private readonly state: ProjectState;
  private readonly waits: Map<string, Set<string>>;
  private recommended: string[][];
  private design: ProjectDesign | undefined;

  constructor(state: ProjectState) {
    this.state = state;
    this.design = state.design;
    this.waits = new Map(
      state.steps.map((step) => [step.id, new Set(step.waits?.map((wait) => wait.on))]),
    );
    this.recommended = (state.recommended ?? []).map((one) => one.stepIds);
  }

  /** Why the change is refused, or null. The plan must hold each step that the change names. */
  take(change: PlanAdvice | StepDeclaration): string | null {
    switch (change.kind) {
      case 'declare': {
        const { waitsFor, repository } = change;
        const waits = this.waitsOf(change.stepId);
        if (
          !Array.isArray(waitsFor) ||
          waitsFor.length !== waits.size ||
          new Set(waitsFor).size !== waits.size ||
          !waitsFor.every((id) => waits.has(id))
        )
          return 'Read the plan again. Include each step that this step waits for exactly once.';
        if (
          repository !== null &&
          !this.state.repositories.some((repo) => repo.path === repository)
        )
          return 'Choose a repository path from the project or use null to clear the choice.';
        return null;
      }
      case 'wait': {
        const circle = this.path(change.on, change.stepId);
        if (circle) {
          const names = [change.stepId, ...circle].map((id) => `"${this.title(id)}"`);
          return `This wait closes a circle, so no step of it could start: ${names.join(' waits for ')}.`;
        }
        this.waitsOf(change.stepId).add(change.on);
        return null;
      }
      case 'unwait':
        return this.waitsOf(change.stepId).delete(change.on)
          ? null
          : `Step "${this.title(change.stepId)}" does not wait for "${this.title(change.on)}".`;
      case 'recommend': {
        const { stepIds } = change;
        if (stepIds.length === 0) return 'A recommendation has at least one step.';
        const phases = this.design?.phases ?? [];
        const used = new Set(
          stepIds.map((id) => phases.find((phase) => phase.stepIds.includes(id))?.id),
        );
        if (used.size > 1)
          return 'The steps of a recommendation are in one phase, because the owner starts them there.';
        this.recommended = [
          ...this.recommended.filter((ids) => !ids.some((id) => stepIds.includes(id))),
          stepIds,
        ];
        return null;
      }
      case 'unrecommend': {
        const rest = this.recommended.filter((ids) => !ids.includes(change.stepId));
        if (rest.length === this.recommended.length)
          return `Step "${this.title(change.stepId)}" is in no recommendation.`;
        this.recommended = rest;
        return null;
      }
    }
  }

  /** Takes over an edit of the request: it can move a step to another phase, or remove it. */
  edit(change: PlanEdit): void {
    if (change.kind === 'remove') {
      this.waits.delete(change.stepId);
      for (const waits of this.waits.values()) waits.delete(change.stepId);
    }
    // No change of the request can name an added step, so its id does not matter here.
    const applied = change.kind === 'add' ? { ...change, id: '' } : change;
    if (this.design) this.design = reconcileDesignPlan(this.design, this.state.steps, [applied]);
  }

  /** The steps from `from` to `to` along the waits, both included, or null. */
  private path(from: string, to: string, seen = new Set<string>()): string[] | null {
    if (from === to) return [to];
    seen.add(from);
    for (const next of this.waits.get(from) ?? []) {
      const rest = seen.has(next) ? null : this.path(next, to, seen);
      if (rest) return [from, ...rest];
    }
    return null;
  }

  private waitsOf(stepId: string): Set<string> {
    return this.waits.get(stepId)!;
  }

  private title(stepId: string): string {
    return this.state.steps.find((step) => step.id === stepId)!.title;
  }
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
