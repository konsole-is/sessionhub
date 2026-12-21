import type { Meta, StoryObj } from '@storybook/react-vite';
import { backupBriefing } from '../../stories/fixtures.ts';
import { Briefing } from './Briefing.tsx';

const meta = {
  title: 'Overview/Briefing',
  component: Briefing,
  args: { briefing: backupBriefing, onOpenLines: () => {} },
  decorators: [
    (Story) => (
      <div style={{ padding: 'var(--space-5) clamp(var(--space-4), 2.4vw, 36px)' }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Briefing>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Every section at once, as one path to read from top to bottom. */
export const Column: Story = {};

/**
 * Nothing that the session read states the bigger picture, so it says so instead of guessing,
 * and the session found no open questions.
 */
export const NotStated: Story = {
  args: {
    briefing: {
      ...backupBriefing,
      biggerPicture: { text: null, sources: [] },
      openQuestions: { points: [], sources: [] },
    },
  },
};
