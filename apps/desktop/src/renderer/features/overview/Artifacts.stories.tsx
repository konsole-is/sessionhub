import type { Meta, StoryObj } from '@storybook/react-vite';
import { artifacts } from '../../stories/fixtures.ts';
import { Artifacts } from './Artifacts.tsx';

const meta = {
  title: 'Overview/Artifacts',
  component: Artifacts,
  args: { artifacts, onOpenThreads: () => {} },
  parameters: { layout: 'padded' },
} satisfies Meta<typeof Artifacts>;

export default meta;
type Story = StoryObj<typeof meta>;

export const EveryKind: Story = {};

export const OnePullRequest: Story = { args: { artifacts: artifacts.slice(0, 1) } };

export const Empty: Story = { args: { artifacts: [] } };
