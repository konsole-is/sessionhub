import type { Meta, StoryObj } from '@storybook/react-vite';
import { TourStory } from '../../stories/TourStory.tsx';
import { reviewsTour } from './reviews-tour.tsx';

const meta: Meta<typeof TourStory> = {
  title: 'Tour/Reviews',
  component: TourStory,
  args: { tour: reviewsTour('claude') },
};
export default meta;
type Story = StoryObj<typeof TourStory>;

export const FullTour: Story = {};
export const PickAPullRequest: Story = { args: { stop: 'pick' } };
export const KnowTheChange: Story = { args: { stop: 'briefing' } };
export const AskAboutTheCode: Story = { args: { stop: 'changes' } };
export const DecideOnEachSuggestion: Story = { args: { stop: 'suggestions' } };
export const SendYourReview: Story = { args: { stop: 'submit' } };
export const SeeWhatTheAuthorAnswers: Story = { args: { stop: 'answers' } };
/** The last stop for a user whose default agent cannot review. */
export const AnotherDefaultAgent: Story = {
  args: { tour: reviewsTour('codex'), stop: 'answers' },
};
