import type { Meta, StoryObj } from '@storybook/react-vite';
import type { Phase } from '@sessionhub/protocol';
import { artifacts } from '../../stories/fixtures.ts';
import { Phases } from './Phases.tsx';

const pr = 'https://github.com/acme/widgets-api/pull/120';

const phases: Phase[] = [
  {
    title: 'Find why restores fail',
    state: 'done',
    note: 'The restore gave up after the first timeout.',
    links: [{ kind: 'issue', url: 'https://github.com/acme/widgets-api/issues/117', number: 117 }],
  },
  {
    title: 'Retry failed restores',
    state: 'doing',
    links: [{ kind: 'pr', url: pr, number: 120 }],
    items: [
      {
        title: 'Add a retry with backoff',
        state: 'done',
        links: [{ kind: 'file', path: 'docs/retry-design.md' }],
      },
      { title: 'Test the retry limits', state: 'doing' },
      {
        title: 'Describe the retries in the docs',
        state: 'next',
        links: [{ kind: 'artifact', artifactId: 5 }],
      },
    ],
  },
  {
    title: 'Owner approves the pull request',
    state: 'waiting',
    note: 'Waits for a review.',
  },
  {
    title: 'Release 1.4',
    state: 'next',
    links: [{ kind: 'web', url: 'https://example.com/releases' }],
  },
];

const meta = {
  title: 'Overview/Phases',
  component: Phases,
  args: {
    phases,
    links: {
      artifacts,
      states: new Map([[pr, 'open']]),
      onOpenFile: () => {},
      onShowArtifact: () => {},
    },
  },
  parameters: { layout: 'padded' },
} satisfies Meta<typeof Phases>;

export default meta;
type Story = StoryObj<typeof meta>;

export const InProgress: Story = {};

export const AllDone: Story = {
  args: {
    phases: phases.map((phase) => ({
      ...phase,
      state: 'done',
      items: phase.items?.map((item) => ({ ...item, state: 'done' })),
    })),
  },
};

export const OnePhase: Story = { args: { phases: [{ title: 'Read the code', state: 'doing' }] } };
