import type { Meta, StoryObj } from '@storybook/react-vite';
import { PendingChanges } from './PendingChanges.tsx';
import { storyProject, storySessions, storyStop } from './storyData.ts';

const meta = {
  title: 'Projects/PendingChanges',
  component: PendingChanges,
  args: {
    pending: [storyStop],
    steps: storyProject.steps,
    sessions: storySessions,
    busy: false,
    error: null,
    onConfirm: () => {},
    onDrop: () => {},
  },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 640, padding: 16 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof PendingChanges>;

export default meta;
type Story = StoryObj<typeof meta>;

export const OneChangeOfAnAgent: Story = {};

export const TwoChanges: Story = {
  args: {
    pending: [
      storyStop,
      {
        ...storyStop,
        id: 'c2',
        changes: [{ kind: 'assign', stepId: 'button', sessionId: 'api' }],
        reason: null,
        requestedBy: null,
        touches: [
          {
            stepId: 'button',
            stepTitle: 'Export button in the session header',
            sessionId: 'button',
            sessionTitle: 'Export button',
            state: 'waiting',
            phasesDone: 1,
            phasesTotal: 2,
          },
        ],
      },
    ],
  },
};
