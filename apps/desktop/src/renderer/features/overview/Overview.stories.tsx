import type { Meta, StoryObj } from '@storybook/react-vite';
import type { Overview as OverviewData } from '@sessionhub/protocol';
import { activity, artifacts, backupBriefing, session } from '../../stories/fixtures.ts';
import type { StoryHandlers } from '../../stories/storyBridge.ts';
import { Overview } from './Overview.tsx';

const progress: OverviewData = {
  session: session({ state: 'working' }),
  status: {
    at: Date.now(),
    summary:
      'Restores now retry up to three times after a timeout. Each attempt waits longer than the last. A full disk still stops the restore immediately. The session is checking cancellation during a retry and updating the settings page.',
    phases: [
      { title: 'Reproduce the timeout', state: 'done' },
      {
        title: 'Retry failed restores',
        state: 'doing',
        links: [{ kind: 'pr', url: 'https://github.com/acme/widgets-api/pull/120', number: 120 }],
        items: [
          { title: 'Add a retry limit', state: 'done' },
          { title: 'Check cancellation during a retry', state: 'doing' },
        ],
      },
      { title: 'Review the settings page', state: 'waiting' },
      { title: 'Update the restore guide', state: 'next' },
    ],
    diagram: 'flowchart LR\n Restore --> Timeout --> Wait --> Retry',
  },
  lastMessage: null,
  children: [
    session({ id: 's2', title: 'Show retries in Settings', state: 'working' }),
    session({ id: 's3', title: 'Check disk space errors' }),
  ],
  artifacts,
  activity,
};

function preview(data: OverviewData) {
  const handlers: StoryHandlers = {
    'overview.get': () => data,
    'git.get': () => ({ items: [], hosts: [], threads: [] }),
    'worktrees.list': () => [],
    'sessions.choose': () => true,
  };
  return { bridge: { handlers } };
}

const meta = {
  title: 'Overview/Session',
  component: Overview,
  args: { sessionId: 's1', onShowSession: () => {} },
} satisfies Meta<typeof Overview>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Working: Story = { parameters: preview(progress) };

export const NeedsYou: Story = {
  parameters: preview({
    ...progress,
    session: session({
      state: 'needs_you',
      attention: 'Should the settings page show each retry?',
      attentionKind: 'question',
      attentionOptions: ['Show each retry', 'Only show failures'],
    }),
  }),
};

export const Starting: Story = {
  parameters: preview({
    session: session({ state: 'working' }),
    status: null,
    lastMessage: null,
    children: [],
    artifacts: [],
    activity: [],
  }),
};

/** A review session whose agent still reads the pull request, before its first report. */
export const ReviewLoading: Story = {
  parameters: preview({
    session: session({
      state: 'working',
      title: '#6505 Add shared backup health verification',
      review: {
        slug: 'acme/widgets-api',
        number: 6505,
        title: 'Add shared backup health verification',
        author: 'sam',
      },
    }),
    status: null,
    lastMessage: null,
    children: [],
    artifacts: [],
    activity: [],
  }),
};

/** A review session: a short summary, then the briefing that leads into the code. */
export const Review: Story = {
  parameters: preview({
    session: session({ state: 'idle', title: '#6505 Add shared backup health verification' }),
    status: {
      at: Date.now(),
      summary:
        'Adds one shared check of the health of a backup, which runs before a restore uses it. What matters most: restores now depend on how the engine names its snapshots, so a change of that layout breaks them.',
      phases: [
        { title: 'Review #6505', state: 'doing', note: 'Two open questions; no proposals yet.' },
      ],
      diagram: null,
      briefing: backupBriefing,
    },
    lastMessage: null,
    children: [],
    artifacts: [],
    activity: [],
  }),
};
