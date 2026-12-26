import type { Meta, StoryObj } from '@storybook/react-vite';
import { TourStory } from '../../stories/TourStory.tsx';
import { sessionsTour } from './sessions-tour.tsx';

const meta: Meta<typeof TourStory> = {
  title: 'Tour/Sessions',
  component: TourStory,
  args: { tour: sessionsTour },
};
export default meta;
type Story = StoryObj<typeof TourStory>;

export const FullTour: Story = {};
export const AllYourSessions: Story = { args: { stop: 'sidebar' } };
export const AnswerYourAgent: Story = { args: { stop: 'answer' } };
export const SeeWhereTheWorkStands: Story = { args: { stop: 'overview' } };
export const ReviewTheCode: Story = { args: { stop: 'changes' } };
export const FollowThePullRequest: Story = { args: { stop: 'git' } };
export const LetTheAgentHandleReviews: Story = { args: { stop: 'autofix' } };
