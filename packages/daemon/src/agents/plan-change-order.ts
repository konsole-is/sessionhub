import { RpcError, type PlanChange } from '@sessionhub/protocol';

type Add = Extract<PlanChange, { kind: 'add' }>;

/** A change of propose_plan_change. An `add` without `after` goes at the end of the plan. */
export type AgentPlanChange =
  Exclude<PlanChange, { kind: 'add' }> | (Omit<Add, 'after'> & { after?: string | null });

/**
 * The changes of one propose_plan_change call in the form that the project takes, such that
 * the new steps land where the call puts them when the changes apply one after the other.
 * An `add` without `after` goes at the end of the plan, after the steps that earlier changes
 * of the call added. `stepIds` is the plan order now. The adds come last. Fails with
 * `unknown_step` for an `after` that names no step of the plan at that point of the call.
 */
export function inCallOrder(changes: AgentPlanChange[], stepIds: string[]): PlanChange[] {
  // The plan as the call changes it: a step id, or the index of a new step in `adds`.
  const order: Array<string | number> = [...stepIds];
  const adds: Add[] = [];
  const others: PlanChange[] = [];
  const placeAfter = (after: string | null) => {
    if (after === null) return 0;
    const index = order.indexOf(after);
    if (index < 0) throw new RpcError(`The plan has no step ${after}.`, 'unknown_step');
    return index + 1;
  };
  for (const change of changes) {
    if (change.kind === 'add') {
      const at = change.after === undefined ? order.length : placeAfter(change.after);
      order.splice(at, 0, adds.length);
      adds.push({ ...change, after: change.after ?? null });
      continue;
    }
    others.push(change);
    const index =
      change.kind === 'move' || change.kind === 'remove' ? order.indexOf(change.stepId) : -1;
    if (change.kind === 'move') {
      const at = placeAfter(change.after);
      // A move of a step that the plan does not hold is left to the rules to refuse.
      if (index >= 0) {
        order.splice(index, 1);
        order.splice(at > index ? at - 1 : at, 0, change.stepId);
      }
    } else if (change.kind === 'remove' && index >= 0) order.splice(index, 1);
  }
  // Each add puts its step right after its anchor, so new steps that share one go in reverse.
  const placed: PlanChange[] = [];
  let anchor: string | null = null;
  let group: Add[] = [];
  for (const entry of order) {
    if (typeof entry === 'string') {
      placed.push(...group.reverse());
      group = [];
      anchor = entry;
    } else group.push({ ...adds[entry]!, after: anchor });
  }
  placed.push(...group.reverse());
  return [...others, ...placed];
}
