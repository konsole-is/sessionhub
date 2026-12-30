import type { ReactNode } from 'react';
import type { HostItem, Phase } from '@sessionhub/protocol';
import { Button } from '../../components/Button.tsx';
import { phaseLinkContext, Phases } from '../overview/Phases.tsx';
import overview from '../overview/Overview.module.css';
import { ProjectColumns } from './ProjectColumns.tsx';
import { RepositoryRows } from './ProjectRepositories.tsx';
import { ProjectGitPage } from './ProjectGitPage.tsx';
import { useDetailKeys, useDetailPage, ProjectFilePage, useFilePage } from './ProjectFilePage.tsx';
import {
  projectFiles,
  repositories,
  sessions,
  type Step,
  type UpgradeStage,
} from './decisionImpactData.ts';
import { Badge } from '../../components/Badge.tsx';
import ui from './ProjectDiscussion.module.css';
import styles from './DecisionImpact.module.css';

function report(
  step: Step,
  stage: UpgradeStage,
  held: boolean,
  decision: string,
): { summary: string; phases: Phase[] } {
  const merged = stage !== 'testing' && stage !== 'open';
  const checked = stage === 'checked' || stage === 'ready';
  switch (step.id) {
    case '12':
      return {
        summary:
          stage === 'ready'
            ? 'Sam updated the upgrade example and requested review.'
            : (held ? 'Sam is keeping the guide in draft for edits. ' : '') +
              (!merged
                ? 'The field reference is drafted. The upgrade example still needs confirmation that existing caches keep their stored update policy.'
                : checked
                  ? 'The guide now matches the tested behavior for both Manual and Rolling.'
                  : 'The upgrade tests have merged. Sam’s agent is checking the examples against the results.'),
        phases: [
          { title: 'Generate the field reference', state: 'done' },
          {
            title: 'Verify the upgrade example',
            state: checked ? 'done' : 'doing',
            items: [
              { title: 'Write examples for Manual and Rolling', state: 'done' },
              { title: 'Wait for the upgrade tests to merge', state: merged ? 'done' : 'doing' },
              {
                title: 'Check both examples against the test results',
                state: checked ? 'done' : merged ? 'doing' : 'next',
              },
            ],
          },
          { title: 'Request review', state: stage === 'ready' ? 'done' : 'next' },
        ],
      };
    case '08':
      return {
        summary:
          decision === 'Accepted'
            ? 'Sam is changing the controller to leave pods running unless the user opts into rolling updates.'
            : decision === 'Rejected'
              ? 'Sam is verifying the existing rolling update behavior.'
              : 'Sam found that a missing policy starts a rolling restart. The controller change is waiting for decision 017.',
        phases: [
          { title: 'Reconcile the desired image', state: 'done' },
          {
            title: 'Handle update policies',
            state: 'doing',
            items: [
              { title: 'Honor an explicit policy', state: 'done' },
              { title: 'Test a missing policy', state: 'doing' },
            ],
          },
          { title: 'Run the controller tests', state: 'next' },
        ],
      };
    case '09':
      return {
        summary: merged
          ? 'The upgrade tests passed. Existing caches retain the policy they had before the upgrade.'
          : 'I’m checking that upgrading an existing cache preserves its stored policy when the default changes.',
        phases: [
          { title: 'Create caches with stored policies', state: 'done' },
          {
            title: 'Upgrade and compare policies',
            state: merged ? 'done' : 'doing',
            items: [
              { title: 'Check Manual', state: 'done' },
              { title: 'Check Rolling', state: merged ? 'done' : 'doing' },
            ],
          },
          { title: 'Merge the upgrade tests', state: merged ? 'done' : 'next' },
        ],
      };
    case '13':
      return {
        summary:
          'The manual replacement test is open for review. I’m checking that the next pod waits until the previous one is ready.',
        phases: [
          { title: 'Change the desired image', state: 'done' },
          {
            title: 'Verify pod replacement',
            state: 'doing',
            items: [
              { title: 'Check manual replacement', state: 'done' },
              { title: 'Check readiness between replacements', state: 'doing' },
            ],
          },
          { title: 'Review the rollout tests', state: 'next' },
        ],
      };
    default:
      return {
        summary:
          'The CacheCluster API is ready to review. I’m checking the validation rules and the examples in the documentation.',
        phases: [
          { title: 'Define the API fields', state: 'done' },
          {
            title: 'Validate the update policy',
            state: 'doing',
            items: [
              { title: 'Reject unknown policies', state: 'done' },
              { title: 'Check replica limits', state: 'doing' },
            ],
          },
          { title: 'Update the API guide', state: 'next' },
        ],
      };
  }
}

export function ProjectSessionPage({
  step,
  gitItems,
  draftReasons,
  stage = 'testing',
  held = false,
  decision = 'Proposed',
  back,
  onClose,
}: {
  step: Step;
  gitItems: HostItem[];
  draftReasons: ReadonlyMap<string, ReactNode>;
  stage?: UpgradeStage;
  held?: boolean;
  decision?: string;
  back?: string;
  onClose?: () => void;
}) {
  const session = sessions.find((s) => s.id === 'session-' + step.id)!;
  const items = gitItems.filter((item) => item.ownerSessionId === session.id);
  const { summary, phases } = report(step, stage, held, decision);
  const firstItem = items[0];
  const file = !onClose ? projectFiles[0] : step.id === '07' ? projectFiles[1] : undefined;
  const scroll = useDetailKeys(onClose);
  const git = useDetailPage<HostItem>();
  const { reading, readFile, closeFile } = useFilePage();
  const openFile = () => file && readFile({ ...file, note: 'Saved in this session · Markdown' });
  return (
    <>
      {reading && <ProjectFilePage file={reading} project={session.title} onClose={closeFile} />}
      {git.detail && (
        <ProjectGitPage
          name={session.title}
          draftReasons={draftReasons}
          initial={git.detail}
          items={items}
          sessions={[session]}
          onClose={git.close}
        />
      )}
      <main
        aria-label={session.title}
        className={ui.page + ' ' + styles.page}
        hidden={!!reading || !!git.detail}
      >
        <div ref={scroll} tabIndex={-1} className={styles.sessionTop}>
          <header className={ui.between + ' ' + styles.toolbar}>
            <div>
              {onClose ? (
                <Button
                  variant="ghost"
                  size="sm"
                  shortcut="Shift+Backspace"
                  aria-keyshortcuts="Escape Shift+Backspace"
                  onClick={onClose}
                >
                  ← Back to {back}
                </Button>
              ) : (
                <small>Session · Working</small>
              )}
              <div className={ui.line}>
                <h1>{session.title}</h1>
                {session.owner !== 'You' && <Badge>{session.owner} · Read only</Badge>}
              </div>
            </div>
            {firstItem && (
              <Button size="sm" onClick={() => git.show(firstItem)}>
                Git
              </Button>
            )}
          </header>
          {onClose && <small>{step.title}</small>}
        </div>
        <ProjectColumns
          tabs={[
            {
              label: 'Repositories',
              filters: ['Pull requests', 'Issues'],
              initialFilter: items.some((item) => item.kind === 'pr') ? 'Pull requests' : 'All',
              content: (filter) => (
                <RepositoryRows
                  repositories={repositories.filter((repo) =>
                    items.some((item) => item.repo === repo.slug),
                  )}
                  filter={filter}
                  singleSession
                  sessions={[session]}
                  onSelect={() => {}}
                  git={{ items, open: git.show, draftReasons }}
                />
              ),
            },
            {
              label: 'Artifacts',
              count: file ? 1 : 0,
              content: file ? (
                <button className={ui.link} onClick={openFile}>
                  {file.path}
                </button>
              ) : (
                <small>No shared files in this session.</small>
              ),
            },
            {
              label: 'Activity',
              content: (
                <ol className={overview.activity}>
                  {step.update && (
                    <li>
                      {step.update.time} · {step.update.text}
                    </li>
                  )}
                  {items.map((item) => (
                    <li key={item.key}>
                      Opened{' '}
                      <button className={ui.link} onClick={() => git.show(item)}>
                        {item.repo.split('/').at(-1)}#{item.number}
                      </button>
                    </li>
                  ))}
                  {file && (
                    <li>
                      Saved{' '}
                      <button className={ui.link} onClick={openFile}>
                        {file.path}
                      </button>
                    </li>
                  )}
                </ol>
              ),
            },
          ]}
        >
          <div className={ui.sessionView + ' ' + styles.report}>
            <section aria-label="Summary">
              <h2>Summary</h2>
              <p className={overview.summary}>{summary}</p>
            </section>
            <section aria-label="Phases">
              <h2>Phases</h2>
              <Phases
                phases={phases.map((phase, index) =>
                  index === 0 && firstItem ? { ...phase, links: [firstItem] } : phase,
                )}
                links={{
                  ...phaseLinkContext([], items, {}),
                  gitRepositories: new Map(
                    items.map((item) => [item.url, item.repo.split('/').at(-1)!]),
                  ),
                  onOpenGitItem: (url) => {
                    const target = items.find((item) => item.url === url);
                    if (target) git.show(target);
                  },
                }}
              />
            </section>
          </div>
        </ProjectColumns>
      </main>
    </>
  );
}
