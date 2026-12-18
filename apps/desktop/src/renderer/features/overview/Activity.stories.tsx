import type { Meta, StoryObj } from '@storybook/react-vite';
import { activity } from '../../stories/fixtures.ts';
import { Activity } from './Activity.tsx';

const meta = {
  title: 'Overview/Activity',
  component: Activity,
  args: { sessionId: 's1', activity },
  parameters: { layout: 'padded' },
} satisfies Meta<typeof Activity>;

export default meta;
type Story = StoryObj<typeof meta>;

export const MessagesAndEvents: Story = {};

export const Empty: Story = { args: { activity: [] } };
