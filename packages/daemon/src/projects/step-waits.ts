import { openWaits, type ProjectStep } from '@sessionhub/protocol';

/** One wait of a step, with the title of the step that comes first. */
export interface StepWaitRow {
  stepId: string;
  title: string;
  /** False once the step that comes first is done. */
  open: boolean;
  reason: string;
  /** The session that recorded the wait, null for the owner. */
  by: string | null;
}

export function stepWaits(step: ProjectStep, steps: ProjectStep[]): StepWaitRow[] {
  const open = new Set(openWaits(step, steps).map((wait) => wait.on));
  return (step.waits ?? []).map(({ on, reason, by }) => ({
    stepId: on,
    title: steps.find((other) => other.id === on)?.title ?? on,
    open: open.has(on),
    reason,
    by,
  }));
}
