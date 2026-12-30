import type { ComponentProps } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { artifact, now, pullRequest, session } from '../../stories/fixtures.ts';
import { issueItem, prItem, pullRequestDetail } from '../../test/git.ts';
import { Repositories } from './Repositories.tsx';
import { large, small, type Example } from './repositoryStoryData.ts';
import { SidePanel } from './SideColumn.tsx';

/** The panel in the place and width that it has beside the main column. */
function InSidePanel(props: ComponentProps<typeof Repositories>) {
  return (
    <div style={{ display: 'flex', width: 400, height: '100vh', background: 'var(--bg)' }}>
      <SidePanel sides={['repositories']} side="repositories" counts={{}} onSide={() => {}}>
        <Repositories {...props} />
      </SidePanel>
    </div>
  );
}

const child = session({ id: 'child', parentId: 's1', title: 'Write the migration' });

const meta = {
  title: 'Terminal/Repositories',
  component: Repositories,
  render: InSidePanel,
  args: {
    items: [],
    artifacts: [],
    openArtifact: async () => {},
    sessionId: 's1',
    open: () => {},
    showSession: () => {},
    onOpenThreads: () => {},
    asked: null,
    other: undefined,
    focus: null,
    onFocused: undefined,
    visible: true,
  },
  parameters: {
    bridge: {
      handlers: {
        'sessions.list': () => [session(), child, ...small.sessions, ...large.sessions],
      },
    },
  },
} satisfies Meta<typeof Repositories>;
export default meta;
type Story = StoryObj<typeof meta>;

const merged = (number: number, title: string) =>
  prItem(number, { title, pullRequest: pullRequestDetail({ state: 'merged' }) });
const items = [
  prItem(12, { title: 'Add retries to the export' }),
  prItem(14, {
    title: 'Migrate the export table',
    ownerSessionId: child.id,
    sessionIds: [child.id],
    pullRequest: pullRequestDetail({ state: 'draft' }),
  }),
  merged(9, 'Read the export limits from the configuration'),
  merged(7, 'Split the export service'),
  issueItem(3, { title: 'Exports time out for large accounts' }),
];
const review = [
  artifact({
    id: 1,
    kind: 'pr',
    title: 'Add retries to the export',
    url: items[0]!.url,
    pr: pullRequest({ unresolvedThreads: 2 }),
  }),
];

export const InSession: Story = { args: { items, artifacts: review } };

/** The agent asks for a review of a merged pull request, which would otherwise be hidden. */
export const AskedForMerged: Story = {
  args: {
    items,
    artifacts: [
      ...review,
      artifact({ id: 2, kind: 'pr', title: 'Split the export service', url: items[3]!.url }),
    ],
    asked: { id: 1, sessionId: 's1', artifactIds: [2], note: 'Check the new names.', at: now },
  },
};

const project = ({ items, repositories }: Example): Story['args'] => ({
  items,
  checkouts: repositories,
  sessionId: null,
});

export const NothingOpen: Story = { args: project(small) };
export const LargeProject: Story = { args: project(large) };
export const Search: Story = {
  args: project(large),
  play: async ({ canvasElement }) => {
    await userEvent.type(await within(canvasElement).findByRole('searchbox'), 'billing');
  },
};
export const Empty: Story = {};
