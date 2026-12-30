import type { PlanAdvice, PlanChange, ProjectStep, StepWait } from './model.ts';

const ADVICE: ReadonlySet<string> = new Set<PlanAdvice['kind']>([
  'wait',
  'unwait',
  'recommend',
  'unrecommend',
]);

export function isPlanAdvice(change: PlanChange): change is PlanAdvice {
  return ADVICE.has(change.kind);
}

/** The waits of the step on a step of the plan that is not done yet. */
export function openWaits(step: ProjectStep, steps: ProjectStep[]): StepWait[] {
  return (step.waits ?? []).filter((wait) =>
    steps.some((other) => other.id === wait.on && other.state !== 'done'),
  );
}

/** No session holds the step, and nobody worked on it yet. It can still wait for another one. */
export function isFreeStep(step: ProjectStep): boolean {
  return step.sessionId === null && step.state === 'next';
}

/** A session can start on the step now: it is free, and none of its waits is open. */
export function isReadyStep(step: ProjectStep, steps: ProjectStep[]): boolean {
  return isFreeStep(step) && openWaits(step, steps).length === 0;
}
