import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { DesignPhase, ProjectStep, ProjectView, Session } from '@sessionhub/protocol';
import { isDone } from '../../components/sessionState.ts';
import { StateDot } from '../../components/StateDot.tsx';
import { useArrowList } from '../../keys/useArrowList.ts';
import { StateMark } from '../overview/Phases.tsx';
import styles from './ProjectTrack.module.css';

const stateLabel: Record<ProjectStep['state'], string> = {
  done: 'Done',
  doing: 'Doing',
  waiting: 'Waiting',
  next: 'Next',
};

/** One step of the plan as the track shows it. */
export interface TrackStop {
  step: ProjectStep;
  /** The place of the step in the whole plan, from 1. */
  number: number;
  /** The phase of the project that holds the step, or undefined for a step in none. */
  phase: DesignPhase | undefined;
  /** Whether the session holds the step in the plan. */
  mine: boolean;
}

/**
 * The steps of the plan in the order of the project page: phase by phase, and then the steps
 * in no phase.
 */
export function trackStops(view: ProjectView, sessionId: string): TrackStop[] {
  const plan = view.design?.phases ?? [];
  const byStep = new Map(plan.flatMap((phase) => phase.stepIds.map((id) => [id, phase] as const)));
  const byPhase = Map.groupBy(view.steps, (step) => byStep.get(step.id));
  return [...plan, undefined]
    .flatMap((phase) => (byPhase.get(phase) ?? []).map((step) => ({ step, phase })))
    .map(({ step, phase }, index) => ({
      step,
      phase,
      number: index + 1,
      mine: step.sessionId === sessionId,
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
 * show their number, and a click on one lights it. The line below names the stop that the
 * pointer or the focus moved to last, else the step that the session is at, and below it the
 * session that holds the step.
 */
export function ProjectTrack({
  view,
  stops,
  lit,
  onLight,
  sessions,
  onOpenProject,
}: {
  view: ProjectView;
  stops: TrackStop[];
  /** The id of the lit step. */
  lit: string | null;
  onLight: (stepId: string | null) => void;
  /** The sessions by id, for the steps that other sessions hold. */
  sessions: ReadonlyMap<string, Session>;
  onOpenProject?: ((projectId: string) => void) | undefined;
}) {
  const [hovered, setHovered] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const area = useRef<HTMLElement>(null);
  const track = useRef<HTMLDivElement>(null);
  useArrowList(track, { items: '[data-stop]', orientation: 'horizontal' });
  const byId = (id: string | null) => stops.find((stop) => stop.step.id === id);
  const at = currentStop(stops);
  const named = byId(hovered) ?? byId(focused) ?? at;
  const atId = at?.step.id;
  // All that decides where each stop is in the track.
  const layout = JSON.stringify(stops.map(({ step, mine, phase }) => [step.id, mine, phase?.id]));
  // The focus goes away with the element of a step that leaves the plan, or that the session
  // takes or loses. React reports no blur for that, so `focused` still names the step.
  useLayoutEffect(() => {
    if (focused === null || document.activeElement !== document.body) return;
    const first = (selector: string) => area.current?.querySelector<HTMLElement>(selector);
    const next =
      first(`[data-stop="${CSS.escape(focused)}"]`) ??
      first('[data-stop][tabindex="0"]') ??
      first('[data-open-project]');
    next?.focus();
  });
  // A narrow panel can scroll the track. It then starts with the step of the session in view.
  useEffect(() => {
    const element = track.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      const stop =
        element.querySelector<HTMLElement>('[data-stop]:focus') ??
        element.querySelector<HTMLElement>('[aria-current]');
      if (!stop) return;
      element.scrollLeft = stop.offsetLeft - (element.clientWidth - stop.offsetWidth) / 2;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [atId, layout]);
  const otherSession = ({ step, mine }: TrackStop) =>
    mine || step.sessionId === null ? undefined : sessions.get(step.sessionId);
  const holderOf = (stop: TrackStop) => {
    if (stop.mine) return 'This session';
    if (stop.step.sessionId === null) return 'No session';
    const holder = otherSession(stop);
    return holder ? `Session ${holder.title}` : 'Another session';
  };
  const otherHolder = named && otherSession(named);
  const point = (stop: TrackStop) => ({
    // Not onMouseEnter: after a focus, a move within the same stop must name it again.
    onMouseMove: () => setHovered(stop.step.id),
    onMouseLeave: () => setHovered(null),
    onFocus: () => {
      setHovered(null);
      setFocused(stop.step.id);
    },
    onBlur: () => setFocused(null),
  });
  return (
    <section ref={area} className={styles.area} aria-label="This session in the project">
      <div className={styles.head}>
        {onOpenProject ? (
          <button
            type="button"
            data-open-project
            onClick={() => onOpenProject(view.project.id)}
            onFocus={() => setFocused(null)}
          >
            {view.project.name}
          </button>
        ) : (
          <strong>{view.project.name}</strong>
        )}
        {named ? (
          <PlaceInPlan stop={named} view={view} steps={stops.length} />
        ) : (
          // Keeps the height of the place, so that the track does not move when a stop is named.
          stops.length > 0 && <span className={styles.place}>{'\u00a0'}</span>
        )}
      </div>
      {stops.length > 0 && (
        <div
          ref={track}
          className={styles.track}
          role="group"
          aria-label="Steps of the project"
          onKeyDown={() => setHovered(null)}
        >
          {stops.map((stop, index) => {
            const { step, number, mine, phase } = stop;
            const common = {
              'data-stop': step.id,
              'data-starts': (index > 0 && stops[index - 1]!.phase !== phase) || undefined,
              'aria-label': [
                `Step ${number}`,
                step.title,
                stateLabel[step.state],
                holderOf(stop),
                ...(phase ? [phase.title, phasePlace(phase, view)] : []),
              ].join(', '),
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
                // The line below cuts off a long title, and names this step only while the
                // pointer stays on the dot.
                title={otherSession(stop)?.title}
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
              <small data-waits>Waits for you</small>
            ) : (
              <small>
                {named.step.state === 'waiting' && <span>{`${stateLabel.waiting} ·`}</span>}
                {otherHolder ? (
                  <>
                    <span>Session</span>
                    <StateDot state={otherHolder.state} done={isDone(otherHolder)} />
                    <span className={styles.holder} title={otherHolder.title}>
                      {otherHolder.title}
                    </span>
                  </>
                ) : (
                  <span>{holderOf(named)}</span>
                )}
              </small>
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

function phasePlace(phase: DesignPhase, view: ProjectView): string {
  const plan = view.design!.phases;
  return `phase ${plan.indexOf(phase) + 1} of ${plan.length}`;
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
  return (
    <span className={styles.place} title={phase.title}>
      <span>{phase.title}</span>
      <span>{`, ${phasePlace(phase, view)}`}</span>
    </span>
  );
}
