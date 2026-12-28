import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import type { ReviewView as View } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { reviewComment, reviewView } from '../../test/reviews.ts';
import { ReviewsView } from './ReviewsView.tsx';

const at = { head: '0123456789abcdef', base: 'fedcba9876543210' };
const suggestion = reviewComment({ state: 'proposed', origin: 'agent' });

it.each<[string, Partial<View>, string]>([
  ['nothing is written', {}, 'Write a review'],
  ['a comment waits', { comments: [reviewComment()] }, 'Continue your review'],
  ['a suggestion waits', { comments: [suggestion] }, 'Continue your review 1 suggestion to decide'],
  [
    'only an overall comment of the agent waits',
    { proposedReview: { body: 'Good.', event: 'comment', at: 1, ...at } },
    'Continue your review 1 suggestion to decide',
  ],
])('opens the review in Changes when %s', async (_, patch, name) => {
  installBridge({ 'reviews.get': () => reviewView(patch) });
  const onWrite = vi.fn();
  renderWithQueries(
    <ReviewsView sessionId="s1" agent="Claude" onOpenFile={() => {}} onWrite={onWrite} />,
  );
  expect(await screen.findByText('You did not send a review yet.')).toBeVisible();
  await userEvent.setup().click(screen.getByRole('button', { name }));
  expect(onWrite).toHaveBeenCalled();
});
