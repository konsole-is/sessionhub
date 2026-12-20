import { useId, useRef, useState, type ReactNode, type FormEvent, type KeyboardEvent } from 'react';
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
import { LinkLabel, type PhaseLinkContext } from '../overview/Phases.tsx';
import overview from '../overview/Overview.module.css';
import { number, stepCount } from './ProjectLinks.tsx';
import styles from './ProjectPlan.module.css';

const stateLabel: Record<PhaseState, string> = {
  done: 'Done',
  doing: 'Doing',
  waiting: 'Waits for you',
  next: 'Next',
};

interface ProjectPlanProps {
  /** The steps in plan order. */
  steps: ProjectStep[];
  /** The sessions of the project: the titles of the holders, and the choices of the assign menu. */
  sessions: Session[];
  git?: PhaseLinkContext;
  renderLinks?: (step: ProjectStep) => ReactNode;
  phases?: DesignPhase[];
  phaseChoices?: [Map<string, boolean>, (choices: Map<string, boolean>) => void];
  /** Gets each edit as the one plan change that makes it, and resolves false when it failed. */
  onChange: (changes: PlanChange[]) => Promise<boolean>;
  /** True while a change runs: the plan takes no edit until it ends. */
  busy?: boolean;
  onOpenSession: (sessionId: string) => void;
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
  phases = [],
  phaseChoices,
  busy = false,
  onOpenSession,
}: ProjectPlanProps) {
  const [title, setTitle] = useState('');
  // Down and Up move between the steps, and Tab goes into the step with the focus.
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();
  const local = useState(new Map<string, boolean>());
  const [chosen, setChosen] = phaseChoices ?? local;
  const byStep = new Map(
    phases.flatMap((phase) => phase.stepIds.map((id) => [id, phase] as const)),
  );
  const groups = Map.groupBy(
    steps.map((step, index) => ({ step, index })),
    ({ step }) => byStep.get(step.id),
  );
  useArrowList(list, { items: '[data-plan-step], [data-plan-phase]', rows: true });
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
      {steps.length === 0 ? (
        <p className={overview.empty}>The plan has no steps yet.</p>
      ) : (
        <div ref={list}>
          {[...groups].map(([phase, rows], i) => {
            const id = listId + '-' + i;
            const done = rows.filter(({ step }) => step.state === 'done').length;
            const active = rows.some(
              ({ step }) => step.state === 'doing' || step.state === 'waiting',
            );
            const open = !phase || (chosen.get(phase.id) ?? (active || groups.size === 1));
            const toggle = () => {
              if (phase) setChosen(new Map(chosen).set(phase.id, !open));
            };
            return (
              <div key={phase?.id ?? ''}>
                {phase && (
                  <h3 className={styles.phaseHeading}>
                    <button
                      className={overview.phaseToggle}
                      type="button"
                      data-plan-phase
                      aria-expanded={open}
                      aria-controls={id}
                      onClick={toggle}
                      onKeyDown={(event) => {
                        if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey)
                          return;
                        if (event.key !== (open ? 'ArrowLeft' : 'ArrowRight')) return;
                        event.preventDefault();
                        toggle();
                      }}
                    >
                      {phase.title}{' '}
                      <span>
                        · {done} of {stepCount(rows.length)} done
                      </span>
                    </button>
                  </h3>
                )}
                <ol id={id} hidden={!open} className={overview.phases} aria-label={phase?.title}>
                  {rows.map(({ step, index }, position) => (
                    <StepRow
                      key={step.id}
                      git={git}
                      position={phase ? position + 1 : undefined}
                      links={renderLinks?.(step)}
                      step={step}
                      // A step moves up behind the one two rows above it, and to the top from the second row.
                      above={index === 0 ? undefined : (steps[index - 2]?.id ?? null)}
                      below={steps[index + 1]?.id}
                      sessions={sessions}
                      onChange={onChange}
                      busy={busy}
                      onOpenSession={onOpenSession}
                    />
                  ))}
                </ol>
              </div>
            );
          })}
        </div>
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
  step,
  above,
  below,
  sessions,
  onChange,
  busy,
  onOpenSession,
}: {
  git: PhaseLinkContext | undefined;
  position: number | undefined;
  links: ReactNode;
  step: ProjectStep;
  /** The `after` of a move up: undefined for the first step. */
  above: string | null | undefined;
  /** The step below, or undefined for the last step. */
  below: string | undefined;
  sessions: Session[];
  onChange: (changes: PlanChange[]) => Promise<boolean>;
  busy: boolean;
  onOpenSession: (sessionId: string) => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const holder = step.sessionId
    ? sessions.find((session) => session.id === step.sessionId)
    : undefined;
  const name = `"${step.title}"`;
  return (
    <li
      className={`${overview.phase} ${styles.step}`}
      data-state={step.state}
      data-step-id={step.id}
      data-plan-step
    >
      <span className={overview.phaseMark} aria-hidden="true" />
      <div className={overview.phaseBody}>
        {position !== undefined && <div className={styles.position}>Step {number(position)}</div>}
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
          <div className={overview.phaseTitle}>
            {step.title} <span className={overview.muted}>· {stateLabel[step.state]}</span>
            {holder && (
              <>
                <span className={overview.muted}> · </span>
                <button
                  type="button"
                  className={styles.holder}
                  onClick={() => onOpenSession(holder.id)}
                >
                  {holder.title}
                </button>
              </>
            )}
            <StepLinks
              git={git}
              links={phaseLinks(step)}
              holderId={holder?.id ?? null}
              onOpenSession={onOpenSession}
            />
          </div>
        )}
        {links}
      </div>
      <div className={styles.actions}>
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
          {sessions.map((session) => (
            <option key={session.id} value={session.id}>
              {session.title}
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
          disabled={busy || above === undefined}
          onClick={() =>
            above !== undefined && void onChange([{ kind: 'move', stepId: step.id, after: above }])
          }
        >
          <Icon name="up" size={14} />
        </IconButton>
        <IconButton
          label={`Move ${name} down`}
          disabled={busy || below === undefined}
          onClick={() =>
            below !== undefined && void onChange([{ kind: 'move', stepId: step.id, after: below }])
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
      </div>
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
      <LinkLabels
        links={links.filter((link) => link.kind !== 'file' && link.kind !== 'artifact')}
        context={git}
      />
    );
  const open = () => onOpenSession(holderId);
  if (links.some((link) => link.kind === 'artifact'))
    return <HolderArtifactLinks git={git} links={links} holderId={holderId} open={open} />;
  return <LinkLabels links={links} context={{ ...git, onOpenFile: open }} />;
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
    <LinkLabels
      links={links}
      context={{ ...git, artifacts: data?.artifacts ?? [], onOpenFile: open, onShowArtifact: open }}
    />
  );
}

function LinkLabels({ links, context }: { links: PhaseLink[]; context: PhaseLinkContext }) {
  return (
    <>
      {links.map((link, index) => (
        <LinkLabel key={index} link={link} context={context} />
      ))}
    </>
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
