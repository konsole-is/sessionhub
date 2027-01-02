import { useRef, useState, type ReactNode, type FormEvent, type KeyboardEvent } from 'react';
import type {
  DesignPhase,
  PhaseLink,
  PhaseState,
  PlanChange,
  ProjectStep,
  Session,
} from '@sessionhub/protocol';
import { phaseLinks } from '@sessionhub/protocol';
import { useOverview } from '../../api/queries.ts';
import { Button, IconButton } from '../../components/Button.tsx';
import { Icon } from '../../components/Icon.tsx';
import { useArrowList } from '../../keys/useArrowList.ts';
import { PhaseLinkRows, PhaseRow, StateMark, type PhaseLinkContext } from '../overview/Phases.tsx';
import overview from '../overview/Overview.module.css';
import { number } from './ProjectLinks.tsx';
import { groupPlan, isPhaseOpen, phaseState } from './planPhases.ts';
import styles from './ProjectPlan.module.css';

const stateLabel: Record<PhaseState, string> = {
  done: 'Done',
  doing: 'Doing',
  waiting: 'Waits for you',
  next: 'Next',
};

/** What the plan shows to start work: a control for a phase or a step, and why one must wait. */
export interface PlanStarts {
  phase: (phase: DesignPhase, steps: ProjectStep[]) => { aside?: ReactNode; action: ReactNode };
  /** `menu` goes with the step actions. */
  step: (step: ProjectStep) => { note?: ReactNode; action?: ReactNode; menu?: ReactNode };
}

interface ProjectPlanProps {
  /** The steps in plan order. */
  steps: ProjectStep[];
  /**
   * The sessions of the project: the titles of the holders, and the choices of the assign menu.
   * An archived one shows only on the steps that it did.
   */
  sessions: Session[];
  git?: PhaseLinkContext;
  renderLinks?: (step: ProjectStep) => ReactNode;
  renderEmptyPhase?: (phase: DesignPhase) => ReactNode;
  phases?: DesignPhase[];
  phaseChoices?: [Map<string, boolean>, (choices: Map<string, boolean>) => void];
  /** Gets each edit as the one plan change that makes it, and resolves false when it failed. */
  onChange: (changes: PlanChange[]) => Promise<boolean>;
  /** True while a change runs: the plan takes no edit until it ends. */
  busy?: boolean;
  onOpenSession: (sessionId: string) => void;
  starts?: PlanStarts;
}

/**
 * The plan of a project in the look of the session phases. Each step shows its state, the
 * session that holds it and its links. The owner renames, moves, assigns and removes steps,
 * and adds a step at the end.
 */
export function ProjectPlan({
  steps,
  sessions,
  onChange,
  git,
  renderLinks,
  renderEmptyPhase,
  phases = [],
  phaseChoices,
  busy = false,
  onOpenSession,
  starts,
}: ProjectPlanProps) {
  const [title, setTitle] = useState('');
  // Down and Up move between the steps, and Tab goes into the step with the focus.
  const list = useRef<HTMLOListElement>(null);
  const local = useState(new Map<string, boolean>());
  const [chosen, setChosen] = phaseChoices ?? local;
  const byStep = new Map(
    phases.flatMap((phase) => phase.stepIds.map((id) => [id, phase] as const)),
  );
  function moveUp(index: number): PlanChange[] {
    const above = steps[index - 1];
    if (!above) return [];
    const step = steps[index]!;
    const prior = byStep.get(above.id);
    // A move inherits the phase of its predecessor, even at a phase boundary.
    if (prior && prior.stepIds[0] === above.id) {
      const swap: PlanChange = { kind: 'move', stepId: above.id, after: step.id };
      if (prior === byStep.get(step.id)) return [swap];
      return [{ kind: 'move', stepId: step.id, after: above.id }, swap];
    }
    return [{ kind: 'move', stepId: step.id, after: steps[index - 2]?.id ?? null }];
  }
  const groups = groupPlan(steps, phases);
  const indexes = new Map(steps.map((step, index) => [step.id, index]));
  useArrowList(list, {
    items: '[data-plan-step], [data-phase-control][aria-expanded]',
    rows: true,
  });
  const add = (event: FormEvent) => {
    event.preventDefault();
    const text = title.trim();
    if (!text || busy) return;
    const sent = title;
    // The field stays open during the request: a title typed since then is a new draft.
    void onChange([
      { kind: 'add', title: text, after: steps.at(-1)?.id ?? null, sessionId: null },
    ]).then((ok) => ok && setTitle((current) => (current === sent ? '' : current)));
  };
  return (
    <>
      {groups.length === 0 ? (
        <p className={overview.empty}>The plan has no steps yet.</p>
      ) : (
        <ol ref={list} className={overview.phases} data-compact={phases.length > 0 || undefined}>
          {groups.map(({ phase, steps: items }) => {
            const children = items.map((step, position) => {
              const index = indexes.get(step.id)!;
              return (
                <StepRow
                  key={step.id}
                  git={git}
                  position={phase ? position + 1 : undefined}
                  links={renderLinks?.(step)}
                  start={starts?.step(step)}
                  step={step}
                  moveUp={moveUp(index)}
                  below={steps[index + 1]?.id}
                  sessions={sessions}
                  onChange={onChange}
                  busy={busy}
                  onOpenSession={onOpenSession}
                />
              );
            });
            if (!phase) return children;
            const state = phaseState(items);
            const open = isPhaseOpen(phase, state, groups, chosen);
            return (
              <PhaseRow
                key={phase.id}
                phaseKey={phase.id}
                phase={{ title: phase.title, state, items }}
                links={{}}
                compact
                {...starts?.phase(phase, items)}
                open={open}
                onToggle={() => setChosen(new Map(chosen).set(phase.id, !open))}
              >
                {items.length ? (
                  children
                ) : (
                  <>
                    <p className={overview.muted}>No steps yet</p>
                    {renderEmptyPhase?.(phase)}
                  </>
                )}
              </PhaseRow>
            );
          })}
        </ol>
      )}
      <form className={styles.add} onSubmit={add}>
        <input
          aria-label="New step"
          placeholder="New step"
          value={title}
          maxLength={200}
          onChange={(event) => setTitle(event.target.value)}
        />
        <Button type="submit" size="sm" aria-disabled={busy || !title.trim()}>
          Add step
        </Button>
      </form>
    </>
  );
}

function StepRow({
  git,
  position,
  links,
  start,
  step,
  moveUp,
  below,
  sessions,
  onChange,
  busy,
  onOpenSession,
}: {
  git: PhaseLinkContext | undefined;
  position: number | undefined;
  links: ReactNode;
  start: ReturnType<PlanStarts['step']> | undefined;
  step: ProjectStep;
  moveUp: PlanChange[];
  /** The step below, or undefined for the last step. */
  below: string | undefined;
  sessions: Session[];
  onChange: (changes: PlanChange[]) => Promise<boolean>;
  busy: boolean;
  onOpenSession: (sessionId: string) => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const [editing, setEditing] = useState(false);
  const holder = step.sessionId
    ? sessions.find((session) => session.id === step.sessionId)
    : undefined;
  // An archived session cannot be opened.
  const live = holder?.state === 'archived' ? undefined : holder;
  const name = `"${step.title}"`;
  return (
    <li
      className={`${position ? overview.phaseItem : overview.phase} ${styles.step}`}
      data-state={step.state}
      data-step-id={step.id}
      data-plan-step
    >
      {position ? (
        <StateMark state={step.state} />
      ) : (
        <span className={overview.phaseMark} aria-hidden="true" />
      )}
      <div className={position ? styles.itemBody : overview.phaseBody}>
        {renaming ? (
          <RenameField
            step={step}
            busy={busy}
            onDone={(next) => {
              setRenaming(false);
              if (next !== null && next !== step.title)
                void onChange([{ kind: 'rename', stepId: step.id, title: next }]);
            }}
          />
        ) : (
          <div className={position ? undefined : overview.phaseTitle}>
            {position && (
              <>
                <span className={styles.position}>Step {number(position)}</span>{' '}
              </>
            )}
            {step.title}
            {(!position || step.state === 'waiting') && (
              <span className={overview.muted}> · {stateLabel[step.state]}</span>
            )}
            {holder?.state === 'archived' && (
              <span className={overview.muted}> · {holder.title} (archived)</span>
            )}
            {live && (
              <>
                <span className={overview.muted}> · </span>
                <button
                  type="button"
                  className={styles.holder}
                  onClick={() => onOpenSession(live.id)}
                >
                  {live.title}
                </button>
              </>
            )}
            <StepLinks
              git={git}
              links={phaseLinks(step)}
              holderId={live?.id ?? null}
              onOpenSession={onOpenSession}
            />
          </div>
        )}
        {start?.note}
        {links}
      </div>
      {position && (
        <span className={styles.rowEnd}>
          <IconButton
            className={styles.more}
            label={`Step actions for ${name}`}
            aria-expanded={editing}
            onClick={() => setEditing(!editing)}
          >
            <Icon name="more" size={14} />
          </IconButton>
          {start && <span className={styles.startSlot}>{start.action}</span>}
        </span>
      )}
      {(!position || editing) && (
        <div className={styles.actions}>
          {position && <span>Assign to</span>}
          <select
            aria-label={`Session of ${name}`}
            value={holder?.id ?? ''}
            disabled={busy}
            onChange={(event) =>
              void onChange([
                { kind: 'assign', stepId: step.id, sessionId: event.target.value || null },
              ])
            }
          >
            <option value="">Nobody</option>
            {sessions
              .filter((session) => session.state !== 'archived' || session === holder)
              .map((session) => (
                <option key={session.id} value={session.id}>
                  {session.state === 'archived' ? `${session.title} (archived)` : session.title}
                </option>
              ))}
          </select>
          <Button
            variant="ghost"
            size="sm"
            aria-label={`Rename ${name}`}
            disabled={busy}
            onClick={() => setRenaming(true)}
          >
            Rename
          </Button>
          <IconButton
            label={`Move ${name} up`}
            disabled={busy || !moveUp.length}
            onClick={() => void onChange(moveUp)}
          >
            <Icon name="up" size={14} />
          </IconButton>
          <IconButton
            label={`Move ${name} down`}
            disabled={busy || below === undefined}
            onClick={() =>
              below !== undefined &&
              void onChange([{ kind: 'move', stepId: step.id, after: below }])
            }
          >
            <Icon name="down" size={14} />
          </IconButton>
          <Button
            variant="ghost"
            size="sm"
            aria-label={`Remove ${name}`}
            disabled={busy}
            onClick={() => void onChange([{ kind: 'remove', stepId: step.id }])}
          >
            Remove
          </Button>
          {start?.menu}
          {!position && start?.action}
        </div>
      )}
    </li>
  );
}

/**
 * The links of a step as labels. A file or an artifact belongs to the session that holds the
 * step, so a click on one opens that session. Without a holder, they do not show.
 */
function StepLinks({
  git = {},
  links,
  holderId,
  onOpenSession,
}: {
  links: PhaseLink[];
  git: PhaseLinkContext | undefined;
  holderId: string | null;
  onOpenSession: (sessionId: string) => void;
}) {
  if (holderId === null)
    return (
      <PhaseLinkRows
        links={links.filter((link) => link.kind !== 'file' && link.kind !== 'artifact')}
        context={git}
      />
    );
  const open = () => onOpenSession(holderId);
  if (links.some((link) => link.kind === 'artifact'))
    return <HolderArtifactLinks git={git} links={links} holderId={holderId} open={open} />;
  return <PhaseLinkRows links={links} context={{ ...git, onOpenFile: open }} />;
}

/** The links of a step with the artifacts of its holder, which name each artifact link. */
function HolderArtifactLinks({
  git,
  links,
  holderId,
  open,
}: {
  links: PhaseLink[];
  git: PhaseLinkContext;
  holderId: string;
  open: () => void;
}) {
  const { data } = useOverview(holderId);
  return (
    <PhaseLinkRows
      links={links}
      context={{
        ...git,
        artifacts: data?.artifacts ?? [],
        onOpenFile: open,
        onOpenArtifactSession: open,
      }}
    />
  );
}

/** The title of a step as a field. Enter ends with the new title, Escape with null. */
function RenameField({
  step,
  busy,
  onDone,
}: {
  step: ProjectStep;
  busy: boolean;
  onDone: (title: string | null) => void;
}) {
  const [value, setValue] = useState(step.title);
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // An Enter or an Escape of an input method ends its composition, not the rename.
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onDone(null);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      // An empty title is no rename: the field stays open.
      if (value.trim() && !busy) onDone(value.trim());
    }
  };
  return (
    <input
      className={styles.rename}
      aria-label={`Title of "${step.title}"`}
      value={value}
      maxLength={200}
      autoFocus
      onChange={(event) => setValue(event.target.value)}
      onKeyDown={onKeyDown}
      onBlur={() => onDone(null)}
    />
  );
}
