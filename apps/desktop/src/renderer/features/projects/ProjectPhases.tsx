import { useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { Phase, PhaseItem, ProjectStep, ProjectView, Session } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { useProject, useSessions } from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';
import { useArrowList } from '../../keys/useArrowList.ts';
import { ErrorText } from '../../components/ErrorText.tsx';
import { PhaseItemRow, phaseKeys, Phases, type PhaseLinkContext } from '../overview/Phases.tsx';
import overview from '../overview/Overview.module.css';
import styles from './ProjectPhases.module.css';

/** What the Phases column of a project session shows: the project plan, or the session's own phases. */
export type PhasesSide = 'project' | 'session';

const sides: Array<{ id: PhasesSide; label: string }> = [
  { id: 'project', label: 'Project' },
  { id: 'session', label: 'This session' },
];

const stateLabel: Record<ProjectStep['state'], string> = {
  done: 'Done',
  doing: 'Doing',
  waiting: 'Waits for you',
  next: 'Next',
};

const arrowSteps: Partial<Record<string, number>> = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
};

const sideKey = (sessionId: string) => `phases.side.${sessionId}`;

/**
 * The side that the owner chose before for the session, else the fallback. A session with no
 * phases yet falls back to the project plan, because its own side is empty.
 */
function readSide(sessionId: string, fallback: PhasesSide): PhasesSide {
  const chosen = localStorage.getItem(sideKey(sessionId));
  return chosen === 'project' || chosen === 'session' ? chosen : fallback;
}

/**
 * The Phases column of a session. A session in a project gets a switch between the project
 * plan and its own phases, which it keeps for the session. It starts at the plan while the
 * session has no phases. A session outside a project shows its phases with no switch.
 */
export function SessionPhases({
  session,
  phases,
  links,
}: {
  session: Session;
  phases: Phase[];
  links?: PhaseLinkContext;
}) {
  // An older daemon leaves `projectId` out. That counts as no project, as null does.
  if (!session.projectId) return <Phases compact phases={phases} links={links} />;
  return (
    <SwitchedPhases
      key={session.id}
      projectId={session.projectId}
      sessionId={session.id}
      phases={phases}
      links={links}
    />
  );
}

function SwitchedPhases({
  projectId,
  sessionId,
  phases,
  links,
}: {
  projectId: string;
  sessionId: string;
  phases: Phase[];
  links: PhaseLinkContext | undefined;
}) {
  const [side, setSide] = useState(() =>
    readSide(sessionId, phases.length > 0 ? 'session' : 'project'),
  );
  const project = useProject(projectId);
  const sessions = useSessions().data;
  const view = project.data;
  const stepTitles = useMemo(
    () => (view ? new Map(view.steps.map((step) => [step.id, step.title])) : undefined),
    [view],
  );
  const sessionTitles = useMemo(
    () => new Map((sessions ?? []).map((session) => [session.id, session.title])),
    [sessions],
  );
  const choose = (next: PhasesSide) => {
    setSide(next);
    localStorage.setItem(sideKey(sessionId), next);
  };
  return (
    <div className={styles.column}>
      <SideSwitch side={side} onChoose={choose} />
      {side === 'session' ? (
        phases.length > 0 ? (
          <Phases compact phases={phases} links={links} stepTitles={stepTitles} />
        ) : (
          <p className={overview.muted}>This session reported no phases yet.</p>
        )
      ) : view ? (
        <ProjectPhases
          view={view}
          sessionId={sessionId}
          phases={phases}
          links={links}
          sessionTitles={sessionTitles}
        />
      ) : project.error ? (
        <ErrorText error={project.error.message} />
      ) : (
        <p className={overview.muted}>Loading the project plan…</p>
      )}
    </div>
  );
}

/** The two sides as radio buttons. An arrow key moves to the other side, as in a radio group. */
function SideSwitch({
  side,
  onChoose,
}: {
  side: PhasesSide;
  onChoose: (side: PhasesSide) => void;
}) {
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const onKeyDown = (event: KeyboardEvent, index: number) => {
    const step = arrowSteps[event.key];
    if (!step) return;
    event.preventDefault();
    const next = (index + step + sides.length) % sides.length;
    onChoose(sides[next]!.id);
    buttons.current[next]?.focus();
  };
  return (
    <div className={styles.switch} role="radiogroup" aria-label="Show">
      {sides.map((item, index) => (
        <button
          key={item.id}
          ref={(button) => {
            buttons.current[index] = button;
          }}
          type="button"
          role="radio"
          aria-checked={side === item.id}
          tabIndex={side === item.id ? 0 : -1}
          onClick={() => onChoose(item.id)}
          onKeyDown={(event) => onKeyDown(event, index)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

/**
 * The project plan as the Phases column shows it: the steps in order, this session's steps
 * marked, and the session's phases and items under the step that each works on. Below the
 * plan, the session's phases that work on no step of the plan, each with a button that
 * proposes it as a step.
 */
export function ProjectPhases({
  view,
  sessionId,
  phases,
  links,
  sessionTitles,
}: {
  view: ProjectView;
  sessionId: string;
  phases: Phase[];
  links?: PhaseLinkContext | undefined;
  /** The titles of the sessions by id, for the steps that other sessions hold. */
  sessionTitles?: ReadonlyMap<string, string> | undefined;
}) {
  const plan = useRef<HTMLDivElement>(null);
  useArrowList(plan, { items: '[data-phase-control]' });
  const inPlan = new Set(view.steps.map((step) => step.id));
  const knownStep = (stepId: string | undefined) => stepId !== undefined && inPlan.has(stepId);
  // An item that works on another step of the plan than its phase shows under that step only.
  const trimmed = phases.map((phase) => ({
    ...phase,
    items: phase.items?.filter((item) => item.stepId === phase.stepId || !knownStep(item.stepId)),
  }));
  const outside = trimmed.filter((phase) => !knownStep(phase.stepId));
  return (
    <div ref={plan} className={styles.project}>
      <ol className={styles.plan} aria-label="Project plan">
        {view.steps.map((step) => (
          <StepRow
            key={step.id}
            step={step}
            sessionId={sessionId}
            linked={trimmed.filter((phase) => phase.stepId === step.id)}
            items={phases.flatMap((phase) =>
              phase.stepId === step.id
                ? []
                : (phase.items ?? [])
                    .filter((item) => item.stepId === step.id)
                    .map((item) => ({ item, phase })),
            )}
            links={links}
            sessionTitle={step.sessionId ? sessionTitles?.get(step.sessionId) : undefined}
          />
        ))}
      </ol>
      {outside.length > 0 && (
        <OutsideThePlan view={view} sessionId={sessionId} phases={outside} links={links} />
      )}
    </div>
  );
}

function StepRow({
  step,
  sessionId,
  linked,
  items,
  links,
  sessionTitle,
}: {
  step: ProjectStep;
  sessionId: string;
  linked: Phase[];
  /** The items that work on the step in a phase that does not. */
  items: Array<{ item: PhaseItem; phase: Phase }>;
  links: PhaseLinkContext | undefined;
  sessionTitle: string | undefined;
}) {
  const mine = step.sessionId === sessionId;
  const holder = step.sessionId === null ? 'No session yet' : (sessionTitle ?? 'Another session');
  return (
    <li
      className={styles.step}
      data-step-id={step.id}
      data-state={step.state}
      data-mine={mine || undefined}
    >
      <div className={styles.stepTitle}>
        <span className={styles.stepMark} aria-hidden="true" />
        <span className={styles.title}>{step.title}</span>
        {mine && <span className={styles.mine}>This session</span>}
      </div>
      <div className={styles.holder}>
        {mine ? stateLabel[step.state] : `${holder} · ${stateLabel[step.state]}`}
      </div>
      {(linked.length > 0 || items.length > 0) && (
        <div className={styles.own}>
          {linked.length > 0 && (
            <Phases grouped scope={`step:${step.id}`} phases={linked} links={links} />
          )}
          {items.length > 0 && <LinkedItems items={items} links={links} />}
        </div>
      )}
    </li>
  );
}

/** Items that work on a step that their phase does not, each with the title of its phase. */
function LinkedItems({
  items,
  links = {},
}: {
  items: Array<{ item: PhaseItem; phase: Phase }>;
  links: PhaseLinkContext | undefined;
}) {
  return (
    <ol className={overview.phaseItems}>
      {items.map(({ item, phase }, index) => (
        <PhaseItemRow
          key={`${index}:${phase.title}:${item.title}`}
          item={item}
          links={links}
          label={
            <>
              {' '}
              <span className={styles.phaseLabel}>{phase.title}</span>
            </>
          }
        />
      ))}
    </ol>
  );
}

/** This session's phases that work on no step of the plan, each with "Propose as a step". */
function OutsideThePlan({
  view,
  sessionId,
  phases,
  links,
}: {
  view: ProjectView;
  sessionId: string;
  phases: Phase[];
  links: PhaseLinkContext | undefined;
}) {
  const headingId = useId();
  const action = useAction();
  const last = view.steps.at(-1)?.id ?? null;
  const keys = phaseKeys(phases);
  const propose = (phase: Phase) =>
    void action.run(async () => {
      const result = await request('projects.changePlan', {
        projectId: view.project.id,
        changes: [{ kind: 'add', title: phase.title, after: last, sessionId }],
      });
      // An add touches no step of another session, so it never waits for the owner.
      if (!result.applied)
        throw new Error('The plan did not add the step: the change waits for the owner.');
    });
  return (
    <div className={styles.outside} role="group" aria-labelledby={headingId}>
      <span id={headingId} className={styles.heading}>
        This session's work outside the plan
      </span>
      <ol className={styles.outsideList}>
        {phases.map((phase, index) => (
          <li key={keys[index]} className={styles.outsideRow}>
            <Phases grouped scope={`outside:${keys[index]}`} phases={[phase]} links={links} />
            <button
              type="button"
              data-phase-control
              className={styles.propose}
              disabled={action.busy}
              onClick={() => propose(phase)}
            >
              Propose as a step
            </button>
          </li>
        ))}
      </ol>
      <ErrorText error={action.error} />
    </div>
  );
}
