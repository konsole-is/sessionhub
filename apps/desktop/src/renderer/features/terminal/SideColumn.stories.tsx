import { useState, type ComponentProps } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import type { Phase } from '@sessionhub/protocol';
import { activity, artifacts, now, session } from '../../stories/fixtures.ts';
import { phaseLinkContext } from '../overview/Phases.tsx';
import { SideColumn } from './SideColumn.tsx';

const phases: Phase[] = [
  { title: 'Find why restores fail', state: 'done' },
  { title: 'Retry failed restores', state: 'done' },
  { title: 'Show the retries in Settings', state: 'waiting', note: 'Waits for your look.' },
];

/** The column in the place and width that it has beside the agent terminal. */
function Beside(args: ComponentProps<typeof SideColumn>) {
  const [side, setSide] = useState(args.side);
  return (
    <div style={{ display: 'flex', width: 460, height: '100vh', background: 'var(--bg)' }}>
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
    sides: ['phases', 'artifacts', 'activity', 'shells'],
    side: 'phases',
    shellCount: 2,
    onSide: () => {},
    onOpenThreads: () => {},
  },
} satisfies Meta<typeof SideColumn>;

export default meta;
type Story = StoryObj<typeof meta>;

export const PhasesTab: Story = {};

export const ArtifactsTab: Story = { args: { side: 'artifacts' } };

export const ActivityTab: Story = { args: { side: 'activity' } };
