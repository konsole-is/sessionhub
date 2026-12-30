import { useEffect, useRef, useState } from 'react';
import type { ProjectRepository, ProjectStep, StepWait } from '@sessionhub/protocol';
import { Button } from '../../components/Button.tsx';
import pickerStyles from '../../components/Picker.module.css';
import changes from '../changes/Changes.module.css';
import styles from './PlanStart.module.css';

/** Where a session on steps starts, and with which agent. */
export interface StartPlace {
  repository: ProjectRepository;
  agent: string | undefined;
}

interface StartPanelProps {
  /** The title of the phase. */
  title: string;
  /** The steps of the phase that a session can take, in plan order. */
  steps: ProjectStep[];
  /** The waits of a step that are open now. */
  waitsOf: (step: ProjectStep) => StepWait[];
  titleOf: (stepId: string) => string;
  /** The recommendations of the plan for this phase, in plan order. */
  recommended: { stepIds: string[]; reason: string }[];
  place: StartPlace;
  repositories: ProjectRepository[];
  agents: string[];
  onPlace: (place: StartPlace) => void;
  /** `ignoreWaits` is true when a chosen step waits for a step outside the choice. */
  onStart: (steps: ProjectStep[], ignoreWaits: boolean) => void;
  onClose: () => void;
}

/**
 * The steps that a new session takes, before it starts. The recommendation of the plan is
 * selected, or the first ready step without one. A step that waits is selected only with the
 * steps that it waits for, but the owner can select it alone too.
 */
export function StartPanel({
  title,
  steps,
  waitsOf,
  titleOf,
  recommended,
  place,
  repositories,
  agents,
  onPlace,
  onStart,
  onClose,
}: StartPanelProps) {
  const box = useRef<HTMLDivElement>(null);
  const [{ initial, reason }] = useState(() => {
    for (const one of recommended) {
      const ids = startable(one.stepIds, steps, waitsOf);
      if (ids.length) return { initial: ids, reason: one.reason };
    }
    const ready = steps.find((step) => waitsOf(step).length === 0);
    return { initial: ready ? [ready.id] : [], reason: null };
  });
  const [selected, setSelected] = useState(initial);
  // A session can take a step while the panel is open.
  const chosen = steps.filter((step) => selected.includes(step.id));
  const has = (id: string) => chosen.some((step) => step.id === id);
  const earlyFor = (step: ProjectStep) => waitsOf(step).filter((wait) => !has(wait.on));
  const early = chosen.some((step) => earlyFor(step).length > 0);
  const changed =
    chosen.length !== initial.length || chosen.some((step) => !initial.includes(step.id));

  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const panel = box.current!;
    panel.querySelector<HTMLElement>(initial.length ? '[data-start]' : 'input')?.focus();
    panel.scrollIntoView?.({ block: 'nearest' });
    const outside = (event: PointerEvent) => {
      if (!panel.parentElement?.contains(event.target as Node)) close.current();
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [initial]);

  return (
    <div
      ref={box}
      className={styles.look}
      role="dialog"
      aria-label={`Start work on "${title}"`}
      onKeyDown={(event) => {
        // Escape in an open list of a select closes only that list.
        if (event.key !== 'Escape' || event.target instanceof HTMLOptionElement) return;
        event.stopPropagation();
        onClose();
        box.current?.parentElement?.querySelector('button')?.focus();
      }}
    >
      <p>
        {reason !== null ? (
          <>
            <span className={styles.advice}>Recommended</span>: {reason}
          </>
        ) : initial.length ? (
          'The plan has no recommendation, so the first ready step is selected.'
        ) : (
          'Every open step waits. Select what to start anyway.'
        )}
      </p>
      <ul>
        {steps.map((step) => {
          const on = has(step.id);
          const waits = earlyFor(step);
          return (
            <li key={step.id}>
              <label data-early={waits.length ? (on ? 'chosen' : 'waits') : undefined}>
                <input
                  type="checkbox"
                  className={changes.checkbox}
                  checked={on}
                  onChange={() =>
                    setSelected(
                      on ? selected.filter((id) => id !== step.id) : [...selected, step.id],
                    )
                  }
                />
                <span>
                  {step.title}
                  {waits.length > 0 && (
                    <small>
                      {on ? 'Does not wait for' : 'After'}:{' '}
                      {waits.map((wait) => titleOf(wait.on)).join(', ')}
                    </small>
                  )}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      <footer>
        <Choice
          label="Repository"
          value={place.repository.path}
          options={repositories.map(({ path, name }) => ({ value: path, name }))}
          onChange={(path) =>
            onPlace({ ...place, repository: repositories.find((one) => one.path === path)! })
          }
        />
        {place.agent !== undefined && (
          <>
            <span aria-hidden="true">·</span>
            <Choice
              label="Agent"
              value={place.agent}
              options={agents.map((name) => ({ value: name, name }))}
              onChange={(agent) => onPlace({ ...place, agent })}
            />
          </>
        )}
        {changed && (
          <button type="button" className={styles.reset} onClick={() => setSelected(initial)}>
            Reset
          </button>
        )}
        <Button
          size="sm"
          variant="primary"
          data-start
          aria-disabled={!chosen.length}
          onClick={() => chosen.length && onStart(chosen, early)}
        >
          {early ? 'Start anyway' : chosen.length > 1 ? `Start ${chosen.length} steps` : 'Start'}
        </Button>
      </footer>
    </div>
  );
}

/** The steps of `ids` that are free, without each one that waits for a step outside the rest. */
function startable(
  ids: string[],
  steps: ProjectStep[],
  waitsOf: (step: ProjectStep) => StepWait[],
): string[] {
  const kept = ids.filter((id) => {
    const step = steps.find((one) => one.id === id);
    return step && waitsOf(step).every((wait) => ids.includes(wait.on));
  });
  return kept.length === ids.length ? kept : startable(kept, steps, waitsOf);
}

function Choice({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: { value: string; name: string }[];
  onChange: (value: string) => void;
}) {
  const name = options.find((option) => option.value === value)?.name ?? value;
  if (options.length < 2) return <span>{name}</span>;
  return (
    <select
      aria-label={label}
      className={`${pickerStyles.picker} ${styles.choice}`}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      <button type="button" aria-hidden="true">
        {name}
      </button>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.name}
        </option>
      ))}
    </select>
  );
}
