import { useId, useState } from 'react';
import type { Phase, PhaseItem } from '@sessionhub/protocol';
import styles from './Overview.module.css';

const phaseLabel: Record<Phase['state'], string> = {
  done: 'Done',
  doing: 'Doing',
  waiting: 'Waits for you',
  next: 'Next',
};

/** The phases of a status report. A phase with steps opens while it runs or waits for the owner. */
export function Phases({ phases }: { phases: Phase[] }) {
  return (
    <ol className={styles.phases}>
      {phases.map((phase, index) => (
        // The title keeps a phase open or closed from one report to the next.
        <PhaseRow key={`${phase.title}-${index}`} phase={phase} />
      ))}
    </ol>
  );
}

function PhaseRow({ phase }: { phase: Phase }) {
  const items = phase.items ?? [];
  const [open, setOpen] = useState(phase.state === 'doing' || phase.state === 'waiting');
  const listId = useId();
  const title = (
    <>
      {phase.title} <span className={styles.muted}>· {phaseLabel[phase.state]}</span>
    </>
  );
  return (
    <li className={styles.phase} data-state={phase.state}>
      <span className={styles.phaseMark} aria-hidden="true" />
      <div className={styles.phaseBody}>
        {items.length === 0 ? (
          <div className={styles.phaseTitle}>{title}</div>
        ) : (
          <button
            type="button"
            className={styles.phaseToggle}
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => setOpen(!open)}
          >
            <span className={styles.phaseTitle}>{title}</span>{' '}
            <span className={styles.muted}>· {itemCount(items)}</span>
          </button>
        )}
        {phase.note && <div className={styles.muted}>{phase.note}</div>}
        {items.length > 0 && open && (
          <ol id={listId} className={styles.phaseItems}>
            {items.map((item, index) => (
              <li
                key={`${item.title}-${index}`}
                className={styles.phaseItem}
                data-state={item.state}
              >
                <span className={styles.phaseItemMark} aria-hidden="true" />
                <div>
                  {item.title}
                  {item.state !== 'done' && item.state !== 'next' && (
                    <span className={styles.muted}> · {phaseLabel[item.state]}</span>
                  )}
                  {item.note && <div className={styles.muted}>{item.note}</div>}
                </div>
              </li>
            ))}
          </ol>
        )}
      </div>
    </li>
  );
}

/** Such as "7 steps, 5 done". */
export function itemCount(items: PhaseItem[]): string {
  const done = items.filter((item) => item.state === 'done').length;
  const steps = `${items.length} ${items.length === 1 ? 'step' : 'steps'}`;
  return done > 0 ? `${steps}, ${done} done` : steps;
}
