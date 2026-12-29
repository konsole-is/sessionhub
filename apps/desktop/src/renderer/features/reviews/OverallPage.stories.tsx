import type { Meta, StoryObj } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import type { ReviewOverall, ReviewView as View } from '@sessionhub/protocol';
import { reviewView } from '../../test/reviews.ts';
import { OverallPage } from './OverallPage.tsx';
import { ReviewContext } from './reviewState.ts';

const at = { at: 0, head: '0123456789abcdef', base: 'fedcba9876543210' };
const proposedReview: View['proposedReview'] = {
  body: 'The retry loop is clear, but it has **no limit**. A restore that always fails then blocks the queue.',
  event: 'request_changes',
  ...at,
};
const mine: ReviewOverall = { body: 'Please add a limit.', event: null, by: 'you', ...at };

const meta = {
  title: 'Reviews/OverallPage',
  component: OverallPage,
  parameters: { bridge: { handlers: {} }, view: reviewView() },
  decorators: [
    (Story, { parameters }) => (
      <ReviewContext
        value={{
          view: parameters.view as View,
          agent: 'Claude',
          editing: null,
          setEditing: () => {},
        }}
      >
        <Story />
      </ReviewContext>
    ),
  ],
} satisfies Meta<typeof OverallPage>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Nothing written yet. */
export const Empty: Story = {};

/** The agent suggests a text, which the owner did not decide on. */
export const Suggested: Story = { parameters: { view: reviewView({ proposedReview }) } };

/** The owner edits the suggestion: a save leaves it to decide. */
export const EditedSuggestion: Story = {
  parameters: { view: reviewView({ proposedReview }) },
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole('button', { name: 'Edit' }));
  },
};

/** The text of the owner. */
export const Written: Story = { parameters: { view: reviewView({ overall: mine }) } };

/** The agent wrote another text after the owner wrote theirs. */
export const NewerText: Story = {
  parameters: { view: reviewView({ overall: { ...mine, head: 'older' }, proposedReview }) },
};
