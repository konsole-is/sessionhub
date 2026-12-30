import type { DesignPhase, PhaseState, ProjectStep } from '@sessionhub/protocol';

export interface PlanGroup {
  /** Undefined for the steps that no phase holds. */
  phase: DesignPhase | undefined;
  steps: ProjectStep[];
}

/** The plan by phase, with the steps that no phase holds as the last group. */
export function groupPlan(steps: ProjectStep[], phases: DesignPhase[]): PlanGroup[] {
  const byStep = new Map(
    phases.flatMap((phase) => phase.stepIds.map((id) => [id, phase] as const)),
  );
  const grouped = Map.groupBy(steps, (step) => byStep.get(step.id));
  const loose = grouped.get(undefined);
  return [
    ...phases.map((phase) => ({ phase, steps: grouped.get(phase) ?? [] })),
    ...(loose ? [{ phase: undefined, steps: loose }] : []),
  ];
}

/** The state of a phase from its steps. A phase without steps is next. */
export function phaseState(steps: ProjectStep[]): PhaseState {
  if (steps.some((step) => step.state === 'waiting')) return 'waiting';
  if (steps.every((step) => step.state === 'next')) return 'next';
  if (steps.every((step) => step.state === 'done')) return 'done';
  return 'doing';
}

/** Without a choice of the owner, a phase is open while it runs or waits, or when it is the only group. */
export function isPhaseOpen(
  phase: DesignPhase,
  state: PhaseState,
  groups: PlanGroup[],
  chosen: Map<string, boolean>,
): boolean {
  return chosen.get(phase.id) ?? (state === 'doing' || state === 'waiting' || groups.length === 1);
}
