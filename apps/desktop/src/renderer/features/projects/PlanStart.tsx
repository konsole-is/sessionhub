import { useRef, useState, type ComponentProps } from 'react';
import { flushSync } from 'react-dom';
import {
  isFreeStep,
  openWaits,
  type DesignPhase,
  type ProjectStep,
  type ProjectView,
  type Session,
  type StepWait,
} from '@sessionhub/protocol';
import { useConfig, useFeature } from '../../api/queries.ts';
import { Button } from '../../components/Button.tsx';
import { Icon } from '../../components/Icon.tsx';
import { SetupDialog } from '../launcher/SetupDialog.tsx';
import { checkSetup, type SetupQuestion } from '../launcher/setupCheck.ts';
import type { StartRequest, Starts } from '../launcher/starts.ts';
import overview from '../overview/Overview.module.css';
import { Autopilot } from './Autopilot.tsx';
import { number } from './ProjectLinks.tsx';
import { ProjectPlan, type PlanStarts } from './ProjectPlan.tsx';
import { StartPanel, type StartPlace } from './StartPanel.tsx';
import { StepDependencies } from './StepDependencies.tsx';
import styles from './PlanStart.module.css';

type PlanProps = ComponentProps<typeof ProjectPlan>;

interface StartablePlanProps extends Omit<
  PlanProps,
  'steps' | 'phases' | 'phaseChoices' | 'starts'
> {
  view: ProjectView;
  phaseChoices: NonNullable<PlanProps['phaseChoices']>;
  /** The starts of the app. Without them, the plan starts no session. */
  starts?: Starts | undefined;
}

const noPhases: DesignPhase[] = [];

/**
 * The plan of a project with its heading, and the controls that start a session on steps. A
 * session holds only the steps that it starts on, so the rest of the phase stays open. A step
 * that waits has no start mark, but the owner can start it anyway.
 */
export function StartablePlan({
  view,
  sessions,
  phaseChoices,
  starts,
  ...plan
}: StartablePlanProps) {
  const { steps } = view;
  const phases = view.design?.phases ?? noPhases;
  const supported = useFeature('start-steps');
  const autopilot = useFeature('project-autopilot') ? view.autopilot : undefined;
  const [settingsOpen, setSettingsOpen] = useState(false);
  const { place, setPlace, agents } = useStartPlace(view, sessions);
  const [open, setOpen] = useState<string | null>(null);
  // Another step can start while the agent of the first one is still checked.
  const [checking, setChecking] = useState<StartRequest[]>([]);
  const [questions, setQuestions] = useState<SetupQuestion[]>([]);
  const root = useRef<HTMLDivElement>(null);

  const canStart = supported && !!starts && !!place;
  const own = (starts?.list ?? []).filter(
    (start) => start.stepIds && start.projectId === view.project.id,
  );
  const failed = own.filter((start) => start.error !== null);
  const starting = new Set([
    ...(view.starting ?? []),
    ...checking.flatMap((start) => start.stepIds!),
    ...own.filter((start) => start.error === null).flatMap((start) => start.stepIds!),
  ]);

  const phaseOf = (id: string) => phases.find((phase) => phase.stepIds.includes(id));
  const titleOf = (id: string) => steps.find((step) => step.id === id)?.title ?? id;
  const free = (step: ProjectStep) => isFreeStep(step) && !starting.has(step.id);
  const waitsOf = (step: ProjectStep) => (step.state === 'done' ? [] : openWaits(step, steps));
  const ready = (step: ProjectStep) => free(step) && waitsOf(step).length === 0;
  const next = steps.find(ready);

  const show = (id: string) => {
    const phase = phaseOf(id);
    if (phase) flushSync(() => phaseChoices[1](new Map(phaseChoices[0]).set(phase.id, true)));
    const rows = root.current?.querySelectorAll<HTMLElement>('[data-step-id]') ?? [];
    const row = [...rows].find((one) => one.dataset.stepId === id);
    row?.focus();
    row?.scrollIntoView?.({ block: 'nearest' });
  };

  const settle = (start: StartRequest) => {
    setChecking((all) => all.filter((one) => one !== start));
    setQuestions((all) => all.filter((one) => one.start !== start));
  };
  const begin = (start: StartRequest) => {
    settle(start);
    starts!.begin(start);
  };
  const start = async (taken: ProjectStep[], ignoreWaits = false) => {
    if (!place || !taken.length) return;
    const stepIds = taken.map((step) => step.id);
    setOpen(null);
    for (const one of failed)
      if (one.stepIds!.some((id) => stepIds.includes(id))) starts!.remove(one.key);
    const phase = phaseOf(stepIds[0]!);
    const request: StartRequest = {
      cwd: place.repository.path,
      name: taken.length > 1 && phase ? phase.title : taken[0]!.title,
      ...(place.agent ? { agent: place.agent } : {}),
      projectId: view.project.id,
      stepIds,
      ...(ignoreWaits ? { ignoreWaits: true } : {}),
    };
    setChecking((all) => [...all, request]);
    // The control that had the focus is gone now.
    show(stepIds[0]!);
    const question = await checkSetup(request);
    if (question) setQuestions((all) => [...all, question]);
    else begin(request);
  };

  /** Such as "Step 2" in the same phase, else the title of the step. */
  const nameFrom = (from: string, id: string) => {
    const phase = phaseOf(id);
    return phase && phase === phaseOf(from)
      ? `Step ${number(phase.stepIds.indexOf(id) + 1)}`
      : titleOf(id);
  };
  const recorder = (wait: StepWait) =>
    wait.by === null
      ? 'you'
      : (sessions.find((session) => session.id === wait.by)?.title ?? 'a session that left');

  const phaseStart: PlanStarts['phase'] = (phase, items) => {
    const candidates = items.filter(free);
    const quick = candidates.some(ready);
    const toggle = () => setOpen(open === phase.id ? null : phase.id);
    const control = canStart && candidates.length > 0 && (
      <span className={quick ? styles.anchor : `${styles.anchor} ${styles.quiet}`}>
        {quick ? (
          <button
            type="button"
            className={styles.start}
            aria-label={`Start work on "${phase.title}"`}
            aria-expanded={open === phase.id}
            onClick={toggle}
          >
            <span aria-hidden="true">Start</span>
            <Icon name="send" size={11} />
          </button>
        ) : (
          <button
            type="button"
            className={styles.override}
            aria-label={`Start "${phase.title}" anyway`}
            title="Start anyway"
            aria-expanded={open === phase.id}
            onClick={toggle}
          >
            <Icon name="more" size={14} />
          </button>
        )}
        {open === phase.id && (
          <StartPanel
            title={phase.title}
            steps={candidates}
            waitsOf={waitsOf}
            titleOf={titleOf}
            recommended={(view.recommended ?? [])
              .filter((one) => phase.stepIds.includes(one.stepIds[0]!))
              .toSorted(
                (a, b) =>
                  phase.stepIds.indexOf(a.stepIds[0]!) - phase.stepIds.indexOf(b.stepIds[0]!),
              )}
            place={place}
            repositories={view.repositories}
            agents={agents}
            onPlace={setPlace}
            onStart={(taken, ignoreWaits) => void start(taken, ignoreWaits)}
            onClose={() => setOpen(null)}
          />
        )}
      </span>
    );
    // Every row keeps the slot of the control, so that the counts stay in one column.
    const action = canStart ? control || null : undefined;
    const running = items.some((step) => step.state !== 'done' && !free(step));
    const outside = candidates.flatMap(waitsOf).find((wait) => phaseOf(wait.on) !== phase);
    if (quick || running || !outside) return { action };
    return {
      aside: (
        <span title={`${titleOf(outside.on)}: ${outside.reason}`}>
          Waits for {phaseOf(outside.on)?.title ?? titleOf(outside.on)}
        </span>
      ),
      action,
    };
  };

  const manualStart: PlanStarts['step'] = (step) => {
    const pulse =
      isFreeStep(step) && starting.has(step.id)
        ? {
            action: (
              <span className={styles.starting} role="status" title="The session is starting">
                <span className={styles.pulse} role="img" aria-label={`Starting "${step.title}"`} />
              </span>
            ),
          }
        : {};
    const waits = waitsOf(step);
    if (waits.length > 0)
      return {
        ...pulse,
        note: waits.map((wait, index) => (
          <div
            key={wait.on}
            className={styles.wait}
            title={`${recorder(wait) === 'you' ? 'You' : recorder(wait)} recorded this`}
          >
            <span>
              After{' '}
              <button type="button" onClick={() => show(wait.on)}>
                {nameFrom(step.id, wait.on)}
              </button>
              : {wait.reason}
            </span>
            {canStart && free(step) && index === waits.length - 1 && (
              <button
                type="button"
                className={styles.anyway}
                aria-label={`Start "${step.title}" anyway`}
                onClick={() => void start([step], true)}
              >
                Start anyway
              </button>
            )}
          </div>
        )),
        menu: waits.map((wait) => (
          <Button
            key={wait.on}
            variant="ghost"
            size="sm"
            aria-label={`Remove the wait of "${step.title}" for "${titleOf(wait.on)}"`}
            disabled={plan.busy}
            onClick={() => void plan.onChange([{ kind: 'unwait', stepId: step.id, on: wait.on }])}
          >
            {waits.length > 1 ? `Do not wait for ${nameFrom(step.id, wait.on)}` : 'Remove wait'}
          </Button>
        )),
      };
    if (!canStart || !ready(step)) return pulse;
    return {
      action: (
        <button
          type="button"
          className={styles.start}
          data-step
          aria-label={`Start work on "${step.title}"`}
          title="Start only this step"
          onClick={() => void start([step])}
        >
          <Icon name="send" size={11} />
        </button>
      ),
    };
  };

  const stepStart: PlanStarts['step'] = (step) => {
    const manual = manualStart(step);
    if (!autopilot || (!autopilot.enabled && !settingsOpen) || step.state === 'done') return manual;
    return {
      ...manual,
      note: (
        <>
          {manual.note}
          <StepDependencies
            key={JSON.stringify([step.repository, step.waits?.map((wait) => wait.on)])}
            step={step}
            view={view}
            busy={!!plan.busy}
            onChange={plan.onChange}
          />
        </>
      ),
    };
  };

  return (
    <div ref={root}>
      <div className={styles.heading}>
        <h2 className={overview.heading}>Plan</h2>
        {canStart &&
          (next ? (
            <button
              type="button"
              className={styles.next}
              title={`Start a session on the next ready step, in ${place.repository.name}`}
              onClick={() => void start([next])}
            >
              Start next: <b>{next.title}</b>
              <Icon name="send" size={11} />
            </button>
          ) : (
            steps.some(free) && <span>Nothing is ready to start</span>
          ))}
      </div>
      {autopilot && (
        <Autopilot
          view={view}
          settings={autopilot}
          open={settingsOpen}
          onToggle={() => setSettingsOpen(!settingsOpen)}
          showStep={show}
        />
      )}
      {failed.map((one) => (
        <div key={one.key} className={styles.failed} role="alert">
          <span>
            &quot;{one.name}&quot; did not start: {one.error}
          </span>
          {one.retry && (
            <Button size="sm" onClick={() => starts!.retry(one.key)}>
              {one.retry.label}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => starts!.remove(one.key)}>
            Dismiss
          </Button>
        </div>
      ))}
      <ProjectPlan
        {...plan}
        steps={steps}
        phases={phases}
        sessions={sessions}
        phaseChoices={phaseChoices}
        starts={{ phase: phaseStart, step: stepStart }}
      />
      {questions[0] && (
        <SetupDialog
          key={questions[0].start.stepIds!.join()}
          {...questions[0]}
          onStart={begin}
          onCancel={() => settle(questions[0]!.start)}
        />
      )}
    </div>
  );
}

/**
 * The repository of the newest session of the project and the default agent, until the owner
 * picks others. `place` is null for a project without a repository.
 */
function useStartPlace(view: ProjectView, sessions: Session[]) {
  const config = useConfig().data;
  const [picked, setPicked] = useState<{ path: string; agent: string | undefined } | null>(null);
  const agents = config
    ? [
        config.defaultAgent,
        ...Object.keys(config.agents).filter((name) => name !== config.defaultAgent),
      ]
    : [];
  const at = (path: string | undefined) => view.repositories.find((one) => one.path === path);
  const newest = sessions
    .toSorted((a, b) => b.createdAt - a.createdAt)
    .flatMap((session) => at(session.repository?.path) ?? [])[0];
  const repository = at(picked?.path) ?? newest ?? view.repositories[0];
  const place: StartPlace | null = repository
    ? { repository, agent: picked?.agent ?? agents[0] }
    : null;
  const setPlace = ({ repository, agent }: StartPlace) =>
    setPicked({ path: repository.path, agent });
  return { place, setPlace, agents };
}
