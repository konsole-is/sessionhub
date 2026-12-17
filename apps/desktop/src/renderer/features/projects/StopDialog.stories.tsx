import type { Meta, StoryObj } from '@storybook/react-vite';
import { StopDialog } from './StopDialog.tsx';
import { storyStop } from './storyData.ts';

const meta = {
  title: 'Projects/StopDialog',
  component: StopDialog,
  args: {
    pending: storyStop,
    changes: ['Remove the step "sessionhub export command"'],
    busy: false,
    error: null,
    onConfirm: () => {},
    onDrop: () => {},
    onClose: () => {},
  },
} satisfies Meta<typeof StopDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const AChangeThatNeedsTheStop: Story = {};

export const RefusedByTheDaemon: Story = {
  args: { error: 'the step is gone' },
};
