import { useRef } from 'react';
import type { DesignPhase, ProjectStep } from '@sessionhub/protocol';
import { useArrowList } from '../../keys/useArrowList.ts';
import { PhaseRow, type PhaseLinkContext } from '../overview/Phases.tsx';
import overview from '../overview/Overview.module.css';
import { groupPlan, isPhaseOpen, phaseState } from './planPhases.ts';

/** The plan of a project to read beside a page, in the look of the phases of a session. */
export function PlanPanel({
  steps,
  phases,
  links,
  phaseChoices: [chosen, setChosen],
}: {
  /** The steps in plan order. */
  steps: ProjectStep[];
  phases: DesignPhase[];
  links: PhaseLinkContext;
  phaseChoices: [Map<string, boolean>, (choices: Map<string, boolean>) => void];
}) {
  const list = useRef<HTMLOListElement>(null);
  useArrowList(list, { items: '[data-phase-control]' });
  const groups = groupPlan(steps, phases);
  if (!groups.length) return <p className={overview.empty}>The plan has no steps yet.</p>;
  return (
    <ol ref={list} className={overview.phases} data-compact>
      {groups.flatMap(({ phase, steps: items }) => {
        if (!phase)
          return items.map((step) => (
            <PhaseRow
              key={step.id}
              compact
              phaseKey={step.id}
              phase={step}
              links={links}
              open={false}
              onToggle={() => {}}
            />
          ));
        const state = phaseState(items);
        const open = isPhaseOpen(phase, state, groups, chosen);
        return (
          <PhaseRow
            key={phase.id}
            compact
            phaseKey={phase.id}
            phase={{ title: phase.title, state, items }}
            links={links}
            open={open}
            onToggle={() => setChosen(new Map(chosen).set(phase.id, !open))}
          />
        );
      })}
    </ol>
  );
}
