import type { Meta, StoryObj } from '@storybook/react-vite';
import { within, userEvent } from 'storybook/test';
import type {
  ProjectDecision,
  ProjectView as ProjectData,
  DesignSection,
} from '@sessionhub/protocol';
import { session, now } from '../../stories/fixtures.ts';
import type { StoryHandlers } from '../../stories/storyBridge.ts';
import { ProjectView } from './ProjectView.tsx';
import { operatorExample } from './designExamples.ts';
import { gitExample } from './projectGitData.ts';

const names = ['Define the API', 'Build the controller', 'Test upgrades', 'Write the API guide'];
const repo = 'cache-operator';
const docs = repo + '-docs';
const sessions = names.map((title, i) =>
  session({ id: String(i), title, projectId: 'cache', cwd: '/work/' + (i === 3 ? docs : repo) }),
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
const steps: ProjectData['steps'] = [
  'Implement the CacheCluster API',
  'Reconcile the StatefulSet',
  'Verify existing caches after upgrades',
  'Publish the API reference',
].map((title, i) => ({
  title,
  id: String(i),
  sessionId: String(i),
  state: i === 0 ? 'done' : i === 3 ? 'next' : 'doing',
  links: items
    .filter((item) => item.ownerSessionId === String(i))
    .map(({ kind, number, url }) => ({ kind, number, url })),
}));
const summary = operatorExample.summary;
const links = steps.map(({ id }, i) => ({
  stepId: id,
  reason: 'Use the current contract',
  links: { sectionIds: [[0, 1], [2], [3], [0]][i]!.map(String), decisionIds: [], files: [] },
}));
const phases = [
  {
    id: 'build',
    title: operatorExample.build,
    stepIds: steps.map((s) => s.id),
    links: { sectionIds: [], decisionIds: [], files: [] },
  },
];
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
const meta = {
  title: 'Projects/Project navigation',
  render: () => <ProjectView projectId="cache" sessions={sessions} onOpenSession={() => {}} />,
  parameters: {
    bridge: {
      handlers: {
        'sessions.list': () => sessions,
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
    await userEvent.click(await page.findByRole('tab', { name: 'Decisions' }));
  },
};
