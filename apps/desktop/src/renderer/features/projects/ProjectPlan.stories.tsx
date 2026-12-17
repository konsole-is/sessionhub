import type { Meta, StoryObj } from '@storybook/react-vite';
import { ProjectPlan } from './ProjectPlan.tsx';
import { storyProject, storySessions } from './storyData.ts';

const meta = {
  title: 'Projects/ProjectPlan',
  component: ProjectPlan,
  args: {
    steps: storyProject.steps,
    sessions: storySessions,
    onChange: async () => true,
    onOpenSession: () => {},
  },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 760, padding: 16 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ProjectPlan>;

export default meta;
type Story = StoryObj<typeof meta>;

export const EveryState: Story = {};

export const EmptyPlan: Story = { args: { steps: [] } };
