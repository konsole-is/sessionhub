import { useState, type FormEvent, type KeyboardEvent } from 'react';
import type { PhaseState, PlanChange, ProjectStep, Session } from '@sessionhub/protocol';
import { phaseLinks } from '@sessionhub/protocol';
import { Button, IconButton } from '../../components/Button.tsx';
import { Icon } from '../../components/Icon.tsx';
import { LinkLabel } from '../overview/Phases.tsx';
import overview from '../overview/Overview.module.css';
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
  /** Gets each edit as the one plan change that makes it. */
  onChange: (changes: PlanChange[]) => void;
  onOpenSession: (sessionId: string) => void;
}

/**
 * The plan of a project in the look of the session phases. Each step shows its state, the
 * session that holds it and its links. The owner renames, moves, assigns and removes steps,
 * and adds a step at the end.
 */
export function ProjectPlan({ steps, sessions, onChange, onOpenSession }: ProjectPlanProps) {
  const [title, setTitle] = useState('');
  const add = (event: FormEvent) => {
    event.preventDefault();
    const text = title.trim();
    if (!text) return;
    onChange([{ kind: 'add', title: text, after: steps.at(-1)?.id ?? null, sessionId: null }]);
    setTitle('');
  };
  return (
    <>
      {steps.length === 0 ? (
        <p className={overview.empty}>The plan has no steps yet.</p>
      ) : (
        <ol className={overview.phases}>
          {steps.map((step, index) => (
            <StepRow
              key={step.id}
              step={step}
              // A step moves up behind the one two rows above it, and to the top from the second row.
              above={index === 0 ? undefined : (steps[index - 2]?.id ?? null)}
              below={steps[index + 1]?.id}
              sessions={sessions}
              onChange={onChange}
              onOpenSession={onOpenSession}
            />
          ))}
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
        <Button type="submit" size="sm" aria-disabled={!title.trim()}>
          Add step
        </Button>
      </form>
    </>
  );
}

function StepRow({
  step,
  above,
  below,
  sessions,
  onChange,
  onOpenSession,
}: {
  step: ProjectStep;
  /** The `after` of a move up: undefined for the first step. */
  above: string | null | undefined;
  /** The step below, or undefined for the last step. */
  below: string | undefined;
  sessions: Session[];
  onChange: (changes: PlanChange[]) => void;
  onOpenSession: (sessionId: string) => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const holder = step.sessionId
    ? sessions.find((session) => session.id === step.sessionId)
    : undefined;
  const name = `"${step.title}"`;
  return (
    <li className={`${overview.phase} ${styles.step}`} data-state={step.state}>
      <span className={overview.phaseMark} aria-hidden="true" />
      <div className={overview.phaseBody}>
        {renaming ? (
          <RenameField
            step={step}
            onDone={(next) => {
              setRenaming(false);
              if (next !== null && next !== step.title)
                onChange([{ kind: 'rename', stepId: step.id, title: next }]);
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
            {phaseLinks(step).map((link, index) => (
              <LinkLabel key={index} link={link} context={{}} />
            ))}
          </div>
        )}
      </div>
      <div className={styles.actions}>
        <select
          aria-label={`Session of ${name}`}
          value={holder?.id ?? ''}
          onChange={(event) =>
            onChange([{ kind: 'assign', stepId: step.id, sessionId: event.target.value || null }])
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
          onClick={() => setRenaming(true)}
        >
          Rename
        </Button>
        <IconButton
          label={`Move ${name} up`}
          disabled={above === undefined}
          onClick={() =>
            above !== undefined && onChange([{ kind: 'move', stepId: step.id, after: above }])
          }
        >
          <Icon name="up" size={14} />
        </IconButton>
        <IconButton
          label={`Move ${name} down`}
          disabled={below === undefined}
          onClick={() =>
            below !== undefined && onChange([{ kind: 'move', stepId: step.id, after: below }])
          }
        >
          <Icon name="down" size={14} />
        </IconButton>
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Remove ${name}`}
          onClick={() => onChange([{ kind: 'remove', stepId: step.id }])}
        >
          Remove
        </Button>
      </div>
    </li>
  );
}

/** The title of a step as a field. Enter ends with the new title, Escape with null. */
function RenameField({
  step,
  onDone,
}: {
  step: ProjectStep;
  onDone: (title: string | null) => void;
}) {
  const [value, setValue] = useState(step.title);
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onDone(null);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      // An empty title is no rename: the field stays open.
      if (value.trim()) onDone(value.trim());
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
