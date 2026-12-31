import { expect, it } from 'vitest';
import { NOT_FOLLOWED, type Round } from './following.ts';
import { withRoundPoints } from './points.ts';

it('withRoundPoints takes the text of a stored review without `overall` from its body', () => {
  const round: Round = {
    reviewId: 'PRR_1',
    head: 'a1',
    known: [],
    body: '[Claude Autoreview]\n\nPlease add a test.\n\nAnd a note.',
    commentCount: 0,
    assessedAt: 1,
    comments: [],
    overallAt: 1,
  };
  const { points } = withRoundPoints({ ...NOT_FOLLOWED, rounds: [round] });
  const text = 'Please add a test.\n\nAnd a note.';
  expect(points).toMatchObject([{ commentId: 'PRR_1', text, quote: text, by: 'agent' }]);
});
