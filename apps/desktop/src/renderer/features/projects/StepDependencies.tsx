import { useCallback, useId, useRef, useState } from 'react';
import {
  autopilotRepository,
  type PlanChange,
  type ProjectStep,
  type ProjectView,
} from '@sessionhub/protocol';
import { Button } from '../../components/Button.tsx';
import { Icon } from '../../components/Icon.tsx';
import styles from './Autopilot.module.css';

interface StepDependenciesProps {
  step: ProjectStep;
  view: ProjectView;
  busy: boolean;
  onChange: (changes: PlanChange[]) => Promise<boolean>;
}

/** The owner confirms every wait, including the ones that finished steps already cleared. */
export function StepDependencies({ step, view, busy, onChange }: StepDependenciesProps) {
  const { steps, repositories } = view;
  const current = autopilotRepository(step, repositories);
  const [review, setReview] = useState<{ version: string; picked?: string }>();
  const toggle = useRef<HTMLButtonElement>(null);
  const panel = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    return () => {
      if (element.contains(document.activeElement)) toggle.current?.focus();
    };
  }, []);
  const description = useId();
  const label = `Dependencies for "${step.title}"`;
  const waits = step.waits ?? [];
  const version = JSON.stringify([step.repository, waits.map((wait) => wait.on)]);
  if (review && review.version !== version) setReview(undefined);
  const selected = review?.picked ?? current?.path;
  const repository = repositories.find(({ path }) => path === selected);
  const confirm = async () => {
    if (busy || !repository) return;
    const saved = await onChange([
      {
        kind: 'declare',
        stepId: step.id,
        waitsFor: waits.map((wait) => wait.on),
        repository: repository.path,
      },
    ]);
    if (saved) {
      setReview(undefined);
      if (document.activeElement === document.body) toggle.current?.focus();
    }
  };
  return (
    <div className={styles.step}>
      <div className={styles.row}>
        <button
          ref={toggle}
          type="button"
          className={styles.toggle}
          aria-expanded={!!review}
          aria-label={label}
          aria-describedby={description}
          onClick={() => setReview(review ? undefined : { version })}
        >
          <Icon name="chevron" size={11} />
          Dependencies
        </button>
        <span id={description}>
          {step.dependenciesDeclared ? 'Confirmed' : 'Unconfirmed'} ·{' '}
          {current?.name ?? (step.repository ? 'Repository unavailable' : 'No repository selected')}
        </span>
      </div>
      {review && (
        <div ref={panel} className={styles.details} role="group" aria-label={label}>
          {waits.length ? (
            <div>
              All prerequisites
              <ul>
                {waits.map(({ on }) => {
                  const prerequisite = steps.find((one) => one.id === on);
                  return (
                    <li key={on}>
                      {prerequisite?.title ?? on}
                      {prerequisite?.state === 'done' && ' · Done'}
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : (
            <span>No prerequisites</span>
          )}
          {step.repository && !current && (
            <span className={styles.attention}>
              {step.repository} is no longer in this project.
            </span>
          )}
          <div className={styles.row}>
            <label>
              Repository
              <select
                value={repository?.path ?? ''}
                disabled={busy || !repositories.length}
                onChange={(event) => setReview({ version, picked: event.target.value })}
              >
                <option disabled value="">
                  Choose a repository
                </option>
                {repositories.map(({ path }) => (
                  <option key={path} value={path}>
                    {path}
                  </option>
                ))}
              </select>
            </label>
            <Button
              size="sm"
              disabled={!repository}
              aria-disabled={busy || undefined}
              onClick={() => void confirm()}
            >
              Confirm dependencies
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
