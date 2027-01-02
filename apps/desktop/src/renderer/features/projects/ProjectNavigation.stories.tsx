import type { Meta, StoryObj } from '@storybook/react-vite';
import { within, userEvent } from 'storybook/test';
import { useState } from 'react';
import type {
  ProjectDecision,
  StepLinks,
  ProjectView as ProjectData,
  DesignSection,
} from '@sessionhub/protocol';
import { session, now } from '../../stories/fixtures.ts';
import type { StoryHandlers } from '../../stories/storyBridge.ts';
import { Overview as SessionOverview } from '../overview/Overview.tsx';
import { groupSessions } from '../sidebar/grouping.ts';
import { Sidebar } from '../sidebar/Sidebar.tsx';
import { SidebarResizer, useSidebarWidth } from '../sidebar/SidebarResizer.tsx';
import styles from './ProjectNavigation.module.css';
import { ProjectView } from './ProjectView.tsx';
import { operatorExample } from './designExamples.ts';
import { gitExample } from './projectGitData.ts';

const names = ['Define the API', 'Build the controller', 'Test upgrades', 'Write the API guide'];
const repo = 'cache-operator';
const docs = repo + '-docs';
const sessions = names.map((title, i) =>
  session({
    id: String(i),
    title,
    projectId: 'cache',
    state: i === 1 || i === 2 ? 'working' : 'idle',
    cwd: '/work/' + (i === 3 ? docs : repo),
  }),
);
const items = [
  gitExample({
    repository: repo,
    ownerSessionId: '0',
    kind: 'pr',
    number: 82,
    title: 'Add the CacheCluster API',
    body: '',
  }),
  gitExample({
    repository: repo,
    ownerSessionId: '1',
    kind: 'pr',
    number: 83,
    title: 'Watch cache resources',
    body: '',
    draft: true,
  }),
  gitExample({
    repository: repo,
    ownerSessionId: '1',
    kind: 'issue',
    number: 76,
    title: 'Preserve existing replica counts',
    body: '',
  }),
  gitExample({
    repository: repo,
    ownerSessionId: '2',
    kind: 'issue',
    number: 79,
    title: 'Test updates to existing caches',
    body: '',
  }),
  gitExample({
    repository: docs,
    ownerSessionId: '3',
    kind: 'pr',
    number: 12,
    title: 'Publish the API reference',
    body: '',
    draft: true,
  }),
  gitExample({
    repository: repo,
    ownerSessionId: '0',
    kind: 'pr',
    number: 80,
    title: 'Generate v1 CRD',
    body: '',
  }),
];
items[0]!.pullRequest!.state = 'merged';
items[2]!.issue!.state = 'closed';
items[5]!.pullRequest!.state = 'closed';

const author = { memberId: 'owner', sessionId: '0', at: now };
const sections: DesignSection[] = Object.entries(operatorExample.baseline).map(
  ([title, body], i) => ({
    ...author,
    title,
    body,
    id: String(i),
    history: [],
    notes: '',
    reason: 'Initial design',
    global: i === 3,
    revision: 1,
    decisionId: null,
  }),
);
const plan = [
  {
    id: 'api',
    title: 'Agree on the API',
    steps: [
      ['fields', 'Define the CacheCluster fields and defaults', 'done', '0', [0]],
      ['conditions', 'Specify how clients detect rollout failures', 'done', '0', [1]],
    ],
  },
  {
    id: 'build',
    title: operatorExample.build,
    steps: [
      ['crd', 'Implement the CacheCluster API', 'done', '0', [0, 1], [82, 80]],
      ['controller', 'Reconcile the StatefulSet', 'doing', '1', [2], [83, 76]],
      ['upgrade', 'Verify existing caches after upgrades', 'doing', '2', [3], [79]],
    ],
  },
  {
    id: 'guide',
    title: 'Document installation and upgrades',
    steps: [
      ['reference', 'Publish the API reference', 'next', '3', [0], [12]],
      ['examples', 'Test the quickstart and migration examples', 'next', '3', [0, 3]],
    ],
  },
  {
    id: 'release',
    title: 'Release v1alpha1',
    steps: [
      ['image', 'Sign the operator image and chart', 'next', null, []],
      ['canary', 'Deploy to a staging cluster and test rollback', 'next', null, [2, 3]],
      ['publish', 'Publish release notes and the upgrade guide', 'next', null, [3]],
    ],
  },
] as const;
const steps: ProjectData['steps'] = [];
const links: StepLinks[] = [];
const phases = plan.map((phase) => {
  for (const [id, title, state, sessionId, sections, numbers = []] of phase.steps) {
    const linked = new Set<number>(numbers);
    steps.push({
      id,
      title,
      sessionId,
      state,
      links: items
        .filter((item) => linked.has(item.number))
        .map(({ kind, number, url }) => ({ kind, number, url })),
    });
    links.push({
      stepId: id,
      reason: 'Use the current contract',
      links: { sectionIds: sections.map(String), decisionIds: [], files: [] },
    });
  }
  return {
    id: phase.id,
    title: phase.title,
    stepIds: phase.steps.map(([id]) => id),
    links: { sectionIds: [], decisionIds: [], files: [] },
  };
});
const summary = operatorExample.summary;
function decision(
  id: string,
  status: ProjectDecision['status'],
  index: number,
  title: string,
  reason: string,
  body: string,
): ProjectDecision {
  const current = sections[index]!;
  const before = { sections: [current], steps, links, phases, summary };
  const next = { ...current, body, revision: current.revision + 1, decisionId: id, reason };
  const result: ProjectDecision = {
    ...author,
    id,
    kind: 'decision',
    revision: 1,
    status,
    history: [],
    before,
    after: { ...before, sections: [next] },
    proposal: {
      title,
      reason,
      alternatives: '',
      consequences: '',
      plan: [],
      sections: [
        {
          sectionId: current.id,
          baseRevision: current.revision,
          title: current.title,
          body,
          global: current.global,
          notes: current.notes,
        },
      ],
      links: [],
    },
    comments: [],
    affected: index === 0 ? ['0', '3'] : ['1'],
  };
  if (status !== 'pending') result.outcome = { memberId: 'owner', at: now, changeId: id };
  if (status === 'accepted') sections[index] = { ...next, history: [...current.history, current] };
  return result;
}
const decisions = [
  decision(
    '001',
    'accepted',
    3,
    'Preserve explicit settings',
    'An upgrade must keep the stored policy.',
    'Keep all explicit replica counts and update policies when upgrading existing caches.',
  ),
  decision(
    '002',
    'accepted',
    1,
    'Expose controller progress',
    'Clients need to distinguish a pending update from an unhealthy cache.',
    sections[1]!.body + '\n\nReport Progressing while replacing pods.',
  ),
  decision(
    '003',
    'accepted',
    0,
    'Keep both update modes',
    'Teams need a choice of rollout strategy.',
    sections[0]!.body + '\n\nAn explicit policy always takes precedence.',
  ),
  decision(
    '004',
    'rejected',
    0,
    'Require three replicas',
    'Small clusters have limited spare capacity.',
    operatorExample.proposal.after,
  ),
  decision(
    '005',
    'pending',
    0,
    'Make rolling updates opt-in',
    'An image update restarted a production cache during peak traffic. Require explicit permission before replacing pods.',
    sections[0]!.body.replace('| Rolling |', '| Manual |'),
  ),
];
decisions[4]!.proposal.amends = '003';
decisions[4]!.comments = [
  {
    ...author,
    sessionId: '3',
    id: 'question',
    text: 'Do existing caches keep their saved policy?',
    revision: 1,
  },
];
const project: ProjectData = {
  project: {
    id: 'cache',
    name: operatorExample.name,
    summary,
    ownerId: 'owner',
    createdAt: now,
    updatedAt: now,
  },
  sessionIds: sessions.map((s) => s.id),
  steps,
  pending: [],
  repositories: [repo, docs].map((name) => ({ name, path: '/work/' + name })),
  design: {
    sections,
    links,
    phases,
    decisions,
    files: [
      {
        ...author,
        id: 'sketch',
        name: 'initial-sketch.md',
        version: 1,
        digest: '',
        size: summary.length,
      },
    ],
  },
};
function ProjectNavigation() {
  const [width, setWidth] = useSidebarWidth();
  const [selected, select] = useState<string | null>(null);
  const openProject = () => select(null);
  return (
    <div className={styles.workspace}>
      <div className={styles.sidebar}>
        <Sidebar
          width={width}
          grouped={groupSessions(sessions, [project.project])}
          selectedId={selected}
          selectedProjectId={selected ? null : project.project.id}
          onSelect={select}
          onOpenProject={openProject}
          onOpenLauncher={() => {}}
          onOpenRestart={() => {}}
          onOpenSettings={() => {}}
        />
        <SidebarResizer width={width} onWidth={setWidth} />
      </div>
      <div hidden={!!selected} className={styles.page}>
        <ProjectView projectId={project.project.id} sessions={sessions} onOpenSession={select} />
      </div>
      {selected && (
        <div className={styles.page}>
          <button type="button" className={styles.back} onClick={openProject}>
            ← {project.project.name}
          </button>
          <SessionOverview sessionId={selected} onShowSession={select} />
        </div>
      )}
    </div>
  );
}

const meta = {
  title: 'Projects/Project navigation',
  render: () => <ProjectNavigation />,
  parameters: {
    bridge: {
      handlers: {
        'sessions.list': () => sessions,
        'install.status': () => [],
        'restart.status': () => ({
          safe: true,
          midTurn: [],
          background: [],
          live: [],
          needsReopen: [],
        }),
        'overview.get': ({ sessionId }) => {
          const assigned = steps.filter((s) => s.sessionId === sessionId);
          return {
            session: sessions.find((s) => s.id === sessionId)!,
            status: {
              at: now,
              diagram: null,
              summary: sessions.find((s) => s.id === sessionId)!.title,
              phases: assigned.map(({ title, state, links }) => ({ title, state, links })),
            },
            children: [],
            lastMessage: null,
            artifacts: [],
            activity: [],
          };
        },
        'projects.get': () => project,
        'git.get': ({ sessionId }) => ({
          items: items.filter((i) => i.ownerSessionId === sessionId),
          hosts: [],
          threads: [],
        }),
        'projects.file': () => ({ content: summary }),
      } satisfies StoryHandlers,
    },
  },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
export const Overview: Story = {};
export const PullRequests: Story = {
  play: async ({ canvasElement }) => {
    const panel = await within(canvasElement).findByRole('region', { name: 'Repositories' });
    await userEvent.click(await within(panel).findByRole('button', { name: 'Pull requests' }));
  },
};
export const Design: Story = {
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await userEvent.click(await page.findByRole('tab', { name: 'Design' }));
    await userEvent.click(page.getByRole('button', { name: /CacheCluster spec/ }));
  },
};
export const Decisions: Story = {
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await userEvent.click(await page.findByRole('tab', { name: /^Decisions/ }));
  },
};

export const NavigationGuide: Story = {
  render: () => (
    <div className={styles.guided}>
      <ol aria-label="Project navigation guide" className={styles.guide}>
        <li>
          <strong>Design</strong>
          Search the list on the left for “CacheCluster spec”. Open References to see which steps
          use it.
        </li>
        <li>
          <strong>Plan</strong>
          Open Plan on the right and expand a phase. Switch to Decisions and the phase stays open.
        </li>
        <li>
          <strong>Decisions</strong>
          Find 005 under Pending or search by number. Open Impact to see which sessions the proposal
          affects.
        </li>
      </ol>
      <ProjectNavigation />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await userEvent.click(await page.findByRole('tab', { name: 'Design' }));
  },
};
