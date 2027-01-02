import { useState, type ComponentProps } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import type { Phase } from '@sessionhub/protocol';
import { activity, artifacts, now, session } from '../../stories/fixtures.ts';
import { phaseLinkContext } from '../overview/Phases.tsx';
import { DEFAULT_PANEL_WIDTH } from '../session/panelWidth.ts';
import { SideColumn } from './SideColumn.tsx';

const phases: Phase[] = [
  { title: 'Find why restores fail', state: 'done' },
  { title: 'Retry failed restores', state: 'done' },
  { title: 'Show the retries in Settings', state: 'waiting', note: 'Waits for your look.' },
];

/** The column in the place and width that it has beside the agent terminal. */
function Beside({
  width = DEFAULT_PANEL_WIDTH,
  ...args
}: ComponentProps<typeof SideColumn> & { width?: number }) {
  const [side, setSide] = useState(args.side);
  return (
    <div
      style={{
        display: 'flex',
        width,
        maxWidth: '100%',
        resize: 'horizontal',
        overflow: 'auto',
        height: '100vh',
        background: 'var(--bg)',
      }}
    >
      <SideColumn {...args} side={side} onSide={setSide}>
        {side === 'shells' && <p style={{ padding: 12 }}>The shells show here.</p>}
      </SideColumn>
    </div>
  );
}

const meta = {
  title: 'Terminal/Side column',
  component: SideColumn,
  render: Beside,
  args: {
    session: session(),
    overview: {
      status: { summary: 'Retries work.', phases, diagram: null, at: now },
      artifacts,
      activity,
    },
    links: phaseLinkContext(artifacts, [], {}),
    sides: ['phases', 'artifacts', 'activity', 'worktrees', 'shells'],
    side: 'phases',
    shellCount: 2,
    onSide: () => {},
    onOpenThreads: () => {},
    visible: true,
  },
} satisfies Meta<typeof SideColumn>;

export default meta;
type Story = StoryObj<typeof meta>;

export const PhasesTab: Story = {};

const progress: Phase[] = [
  {
    title: 'Project prototype',
    done: 5,
    steps: [
      'Map the workflow',
      'Sketch the layout',
      'Choose icons',
      'Check the spacing',
      'Review the prototype',
    ],
  },
  {
    title: 'Implement sidebar',
    done: 3,
    steps: [
      'Create layout',
      'Add navigation',
      'Connect session data',
      'Handle tab overflow',
      'Add keyboard shortcuts',
      'Check narrow widths',
      'Review the sidebar',
    ],
  },
  {
    title: 'Integration tests',
    done: 0,
    steps: ['Switch tabs', 'Expand phases', 'Resize sidebar', 'Restore selection'],
  },
].map(({ title, done, steps }) => ({
  title,
  state: done === steps.length ? 'done' : done ? 'doing' : 'next',
  items: steps.map((title, i) => ({
    title,
    state: i < done ? 'done' : i === done && done > 0 ? 'doing' : 'next',
  })),
}));

export const Compact: Story = {
  render: (args) => <Beside {...args} width={308} />,
  args: {
    overview: { ...meta.args.overview, status: { ...meta.args.overview.status, phases: progress } },
  },
};
export const Wide: Story = { ...Compact, render: Beside };

export const ArtifactsTab: Story = { args: { side: 'artifacts' } };

const asked = {
  id: 1,
  sessionId: 's1',
  artifactIds: [5, 6],
  note: 'Compare the plan with the settings page. The page allows 0 retries, and the plan does not mention that.',
  at: now,
};

/** The agent asked the owner to look at two artifacts. */
export const AgentAsks: Story = {
  args: { side: 'artifacts', overview: { ...meta.args.overview, artifactRequest: asked } },
};

/** The same request, while the owner looks at another tab. */
export const AgentAsksBehindATab: Story = {
  args: { side: 'phases', overview: { ...meta.args.overview, artifactRequest: asked } },
};

export const ActivityTab: Story = { args: { side: 'activity' } };

const jump = { entryId: null, missing: false, onJump: () => {} };
const message = activity.find(({ kind, sessionId }) => kind === 'message' && sessionId === 's1')!;

/** An agent whose terminal can scroll to a message, so each message is a button. */
export const MessagesToJumpTo: Story = { args: { side: 'activity', jump } };

/** The terminal shows the marked message. */
export const JumpedToAMessage: Story = {
  args: { side: 'activity', jump: { ...jump, entryId: message.id } },
};

/** The message is gone, for example after /clear. */
export const MessageIsGone: Story = {
  args: { side: 'activity', jump: { ...jump, entryId: message.id, missing: true } },
};
