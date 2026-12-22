import type { HostItem, PhaseItem } from '@sessionhub/protocol';
import { Button } from '../../components/Button.tsx';
import type { UpgradeStage } from './decisionImpactData.ts';
import styles from './MergePrerequisite.module.css';

export type MergeRequirement = {
  dependency: { output: string; check: string; result: string };
  pullRequest: HostItem;
  upstream: HostItem | null;
  phase: string;
  number: string;
  step: PhaseItem;
  showStep: () => void;
  stage: UpgradeStage;
  held: boolean;
  simulate: { advance: () => void; toggleHold: () => void } | undefined;
};

const actions: Record<UpgradeStage, string> = {
  testing: 'Simulate opening PR #86',
  open: 'Simulate merging PR #86',
  checking: 'Simulate agent check',
  checked: 'Simulate agent requesting review',
  ready: 'Reset example',
};

function label(item: HostItem) {
  return item.repo.split('/').at(-1) + '#' + item.number;
}

export function MergePrerequisite({
  requirement,
  showUpstream,
}: {
  requirement: MergeRequirement;
  showUpstream: (key: string) => void;
}) {
  const { upstream, phase, number, step, showStep, simulate, stage, held, dependency } =
    requirement;
  const done = step.state === 'done';
  const ready = stage === 'ready';
  return (
    <section aria-label="Review prerequisite">
      <dl className={styles.reasons}>
        {held && (
          <>
            <dt>On hold</dt>
            <dd>Sam wants to make edits before review.</dd>
          </>
        )}
        <dt>{done ? 'Completed' : 'Waiting for'}</dt>
        <dd>
          <button type="button" onClick={showStep}>
            {step.title}
          </button>{' '}
          <span>
            · {phase} · Step {number}
          </span>
          {upstream && (
            <>
              {' '}
              ·{' '}
              <button type="button" onClick={() => showUpstream(upstream.key)}>
                {label(upstream)}
              </button>
              {done ? ' merged' : ' pending'}
            </>
          )}
        </dd>
        {!done && (
          <>
            <dt>Why</dt>
            <dd>{dependency.output}</dd>
          </>
        )}
        <dt>
          {ready ? 'Review' : !done ? 'On resume' : stage === 'checking' ? 'Checking' : 'Verified'}
        </dt>
        <dd role="status">
          {ready
            ? 'The agent updated the example and requested review.'
            : !done
              ? dependency.check
              : stage === 'checking'
                ? 'The guide session resumed and is checking the merged tests.'
                : dependency.result}
        </dd>
      </dl>
      {simulate && (
        <div className={styles.actions}>
          <Button size="sm" onClick={simulate.advance} disabled={held && stage === 'checked'}>
            {actions[stage]}
          </Button>
          {!ready && (
            <Button size="sm" variant="ghost" onClick={simulate.toggleHold}>
              {held ? 'Simulate lifting hold' : 'Simulate owner hold'}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
