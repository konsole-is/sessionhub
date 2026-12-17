import type { Meta, StoryObj } from '@storybook/react-vite';
import type { RestartStatus, Session } from '@sessionhub/protocol';
import { session } from '../../stories/fixtures.ts';
import { groupSessions } from './grouping.ts';
import { Sidebar } from './Sidebar.tsx';

const sessions: Session[] = [
  session({ id: 's1', title: 'Retry failed restores', state: 'working', createdAt: 1 }),
  session({
    id: 's2',
    title: 'Write the restore tests',
    state: 'needs_you',
    attention: 'Approve the test plan?',
    parentId: 's1',
    createdAt: 2,
  }),
  session({
    id: 's3',
    title: 'Fix the cache warmup',
    state: 'waiting',
    attention: 'CI on #118',
    cwd: '/work/widgets-api-3f2a',
    createdAt: 3,
  }),
  session({ id: 's4', title: 'Update the README', state: 'idle', createdAt: 4 }),
  session({ id: 's5', title: 'Rename the config keys', state: 'ended', endedAt: 5, createdAt: 5 }),
  session({ id: 's6', title: 'Add a dark theme', state: 'idle', createdAt: 6, done: report() }),
  session({
    id: 's7',
    title: 'Speed up the sync',
    state: 'ended',
    endedAt: 7,
    createdAt: 7,
    done: report(),
  }),
  session({
    id: 'r1',
    title: 'Review the lease fix',
    state: 'needs_you',
    attention: 'Two proposed comments',
    createdAt: 6,
    review: {
      slug: 'acme/widgets-api',
      number: 412,
      title: 'fix: renew the lease before it expires',
      author: 'sam',
    },
  }),
  session({
    id: 'r2',
    title: 'Review the dark theme',
    state: 'idle',
    createdAt: 7,
    review: {
      slug: 'acme/widgets-web',
      number: 88,
      title: 'feat: dark theme tokens',
      author: 'kim',
    },
  }),
];

function report() {
  return { delivered: [], leftOut: [], summary: 'Done.', at: 1, clearedAt: null };
}

const restart: RestartStatus = {
  safe: true,
  midTurn: [],
  background: [],
  live: [],
  needsReopen: [],
};

const meta = {
  title: 'Sidebar',
  component: Sidebar,
  args: {
    grouped: groupSessions(sessions),
    selectedId: 's1',
    onSelect: () => {},
    onOpenLauncher: () => {},
    onOpenRestart: () => {},
    onOpenSettings: () => {},
    width: 280,
  },
  parameters: { bridge: { handlers: { 'restart.status': () => restart } } },
  decorators: [
    (Story) => (
      <div style={{ display: 'flex', height: '100vh' }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Sidebar>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Sessions: Story = {};

export const NoSessions: Story = { args: { grouped: groupSessions([]), selectedId: null } };

export const Starting: Story = {
  args: {
    starts: [
      {
        key: 'start-1',
        name: 'website',
        cwd: '/work/website',
        agent: 'claude',
        sessionId: null,
        error: null,
        retry: null,
      },
    ],
  },
};

/** Hover a row, or move focus to it, to see its whole title and status line. */
export const LongText: Story = {
  args: {
    grouped: groupSessions([
      session({
        id: 'l1',
        title: 'Shared multi-user sessions with one plan that every agent reads',
        state: 'needs_you',
        attention:
          "Waited an hour on Sub-session for #194 (pull request 216), and Copilot's review of it, without news",
        attentionKind: 'overdue',
        createdAt: 1,
      }),
      session({
        id: 'l2',
        title: 'Project log and rules',
        state: 'waiting',
        attention: 'Copilot review and CI on #216',
        parentId: 'l1',
        cwd: '/work/sessionhub-01e36c7d',
        createdAt: 2,
      }),
    ]),
    selectedId: 'l1',
  },
};
