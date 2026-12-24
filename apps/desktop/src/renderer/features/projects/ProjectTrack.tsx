import { useRef, useState } from 'react';
import type { DesignPhase, Phase, ProjectStep, ProjectView } from '@sessionhub/protocol';
import { useArrowList } from '../../keys/useArrowList.ts';
import { StateMark } from '../overview/Phases.tsx';
import styles from './ProjectTrack.module.css';

const stateLabel: Record<ProjectStep['state'], string> = {
  done: 'Done',
  doing: 'Doing',
  waiting: 'Waits for you',
  next: 'Next',
};

/** One step of the plan as the track shows it. */
export interface TrackStop {
  step: ProjectStep;
  /** The place of the step in the whole plan, from 1. */
  number: number;
  /** The phase of the project that holds the step, or undefined for a step in none. */
  phase: DesignPhase | undefined;
  /** Whether the session holds the step, or reported work for a step that no session holds. */
  mine: boolean;
}

/**
 * The steps of the plan in the order of the project page: phase by phase, and then the steps
 * in no phase.
 */
export function trackStops(view: ProjectView, sessionId: string, reported: Phase[]): TrackStop[] {
  const plan = view.design?.phases ?? [];
  const byStep = new Map(plan.flatMap((phase) => phase.stepIds.map((id) => [id, phase] as const)));
  const byPhase = Map.groupBy(view.steps, (step) => byStep.get(step.id));
  const worksOn = new Set(
    reported.flatMap((phase) => [phase.stepId, ...(phase.items ?? []).map((item) => item.stepId)]),
  );
  return [...plan, undefined]
    .flatMap((phase) => (byPhase.get(phase) ?? []).map((step) => ({ step, phase })))
    .map(({ step, phase }, index) => ({
      step,
      phase,
      number: index + 1,
      // The last report of a session can still name a step that another session holds now.
      mine: step.sessionId === sessionId || (step.sessionId === null && worksOn.has(step.id)),
    }));
}

/** The number of a step, with one look on the track and behind the phases of the session. */
export function StepNumber({ stop, lit }: { stop: TrackStop; lit: boolean }) {
  return (
    <span
      className={styles.number}
      data-state={stop.step.state}
      data-lit={lit || undefined}
      title={stop.step.title}
    >
      <span className={styles.hiddenText}>Step </span>
      {stop.number}
    </span>
  );
}

/**
 * The plan of the project as a line with one stop for each step. The steps of this session
 * show their number, and a click on one lights it. The line below names the stop under the
 * pointer, else the one with the focus, else the lit one, else the step that the session is at.
 */
export function ProjectTrack({
  view,
  stops,
  lit,
  onLight,
  sessionTitles,
  onOpenProject,
}: {
  view: ProjectView;
  stops: TrackStop[];
  /** The id of the lit step. */
  lit: string | null;
  onLight: (stepId: string | null) => void;
  /** The titles of the sessions by id, for the steps that other sessions hold. */
  sessionTitles: ReadonlyMap<string, string>;
  onOpenProject?: ((projectId: string) => void) | undefined;
}) {
  const [hovered, setHovered] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const track = useRef<HTMLDivElement>(null);
  useArrowList(track, { items: '[data-stop]', orientation: 'horizontal' });
  const byId = (id: string | null) => stops.find((stop) => stop.step.id === id);
  const at = currentStop(stops);
  const named = byId(hovered) ?? byId(focused) ?? byId(lit) ?? at;
  const holderOf = ({ step, mine }: TrackStop) => {
    if (mine) return 'This session';
    if (step.sessionId === null) return 'No session';
    return sessionTitles.get(step.sessionId) ?? 'Another session';
  };
  const point = (stop: TrackStop) => ({
    onMouseEnter: () => setHovered(stop.step.id),
    onFocus: () => setFocused(stop.step.id),
    onBlur: () => setFocused(null),
  });
  return (
    <section className={styles.area} aria-label="This session in the project">
      <div className={styles.head}>
        {onOpenProject ? (
          <button type="button" onClick={() => onOpenProject(view.project.id)}>
            {view.project.name}
          </button>
        ) : (
          <strong>{view.project.name}</strong>
        )}
        {named && <PlaceInPlan stop={named} view={view} steps={stops.length} />}
      </div>
      {stops.length > 0 && (
        <div
          ref={track}
          className={styles.track}
          role="group"
          aria-label="Steps of the project"
          onMouseLeave={() => setHovered(null)}
        >
          {stops.map((stop, index) => {
            const { step, number, mine, phase } = stop;
            const common = {
              'data-stop': true,
              'data-starts': (index > 0 && stops[index - 1]!.phase !== phase) || undefined,
              'aria-label': `Step ${number}, ${step.title}, ${stateLabel[step.state]}, ${holderOf(stop)}`,
              ...point(stop),
            };
            return mine ? (
              <button
                key={step.id}
                {...common}
                type="button"
                className={styles.stop}
                aria-pressed={lit === step.id}
                aria-current={stop === at || undefined}
                onClick={() => onLight(lit === step.id ? null : step.id)}
              >
                <StepNumber stop={stop} lit={lit === step.id} />
              </button>
            ) : (
              <span
                key={step.id}
                {...common}
                role="img"
                className={styles.dot}
                data-state={step.state}
              />
            );
          })}
        </div>
      )}
      <div className={styles.named}>
        {named ? (
          <>
            <StateMark state={named.step.state} />
            <span>{named.step.title}</span>
            {named.mine && named.step.state === 'waiting' ? (
              <small data-waits>{stateLabel.waiting}</small>
            ) : (
              <small>{holderOf(named)}</small>
            )}
          </>
        ) : (
          <span>
            {stops.length > 0
              ? 'This session works on no step of the project yet.'
              : 'The project has no steps yet.'}
          </span>
        )}
      </div>
    </section>
  );
}

/** The step that waits for the owner, else one that runs, else the next one, else the last. */
function currentStop(stops: TrackStop[]): TrackStop | undefined {
  const mine = stops.filter((stop) => stop.mine);
  const first = (state: ProjectStep['state']) => mine.find((stop) => stop.step.state === state);
  return first('waiting') ?? first('doing') ?? first('next') ?? mine.at(-1);
}

function PlaceInPlan({
  stop: { phase, number },
  view,
  steps,
}: {
  stop: TrackStop;
  view: ProjectView;
  steps: number;
}) {
  if (!phase) return <span className={styles.place}>{`Step ${number} of ${steps}`}</span>;
  const plan = view.design!.phases;
  return (
    <span className={styles.place} title={phase.title}>
      <span>{phase.title}</span>
      <span>{`, phase ${plan.indexOf(phase) + 1} of ${plan.length}`}</span>
    </span>
  );
}
