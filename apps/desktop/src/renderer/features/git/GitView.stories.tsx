import type { Meta, StoryObj } from '@storybook/react-vite';
import type { GitView as GitViewData, HostItem } from '@sessionhub/protocol';
import { session } from '../../stories/fixtures.ts';
import { issueItem, prItem, waitingComment } from '../../test/git.ts';
import { GitView } from './GitView.tsx';

const from = (item: HostItem, id: string): HostItem => ({
  ...item,
  ownerSessionId: id,
  sessionIds: [id],
});

const view = (items: HostItem[]): GitViewData => ({
  items,
  hosts: [{ host: 'github', hostName: 'GitHub', error: null, rateLimitedUntil: null, readAt: 1 }],
  threads: [],
});

const sessions = [
  session({ id: 's1', title: 'Session export' }),
  session({ id: 'c1', title: 'Fix the sidebar order', parentId: 's1', state: 'working' }),
  session({ id: 'c2', title: 'Write the release notes', parentId: 's1' }),
];

const meta = {
  title: 'Git/GitView',
  component: GitView,
  args: { sessionId: 's1', onShowSession: () => {} },
  decorators: [
    (Story) => (
      <div style={{ height: 640 }}>
        <Story />
      </div>
    ),
  ],
  parameters: {
    bridge: {
      handlers: {
        'sessions.list': () => sessions,
        'git.get': () =>
          view([
            from(prItem(188, { title: 'Release notes for 0.9' }), 'c2'),
            from(
              prItem(187, { title: 'Keep pinned sessions first', waiting: [waitingComment()] }),
              'c1',
            ),
            prItem(185, { title: 'Review view' }),
            from(issueItem(178, { title: 'Sidebar order changes' }), 'c1'),
          ]),
      },
    },
  },
} satisfies Meta<typeof GitView>;

export default meta;
type Story = StoryObj<typeof meta>;

export const WithChildSessions: Story = {};

export const OneSession: Story = {
  parameters: {
    bridge: {
      handlers: {
        'sessions.list': () => sessions,
        'git.get': () =>
          view([prItem(185, { title: 'Review view' }), issueItem(178, { title: 'Sidebar order' })]),
      },
    },
  },
};
