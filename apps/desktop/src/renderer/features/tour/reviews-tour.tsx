import { Icon } from '../../components/Icon.tsx';
import type { CommentKind } from '../changes/threads.ts';
import { SENT_REVIEW } from './demo/delivery-review.ts';
import { DELIVERY_REVIEW, GIFT_REVIEW } from './demo/reviews-story.ts';
import { reviewsWorld } from './demo/reviews-world.ts';
import type { Tour, TourPlace, TourStop } from './tour.ts';
import styles from './TourLayer.module.css';

type SessionPlace = Extract<TourPlace, { kind: 'session' }>;
const inReview = (
  tab: SessionPlace['tab'],
  options: Partial<Pick<SessionPlace, 'sessionId' | 'review' | 'reviewPanel'>> = {},
): TourPlace => ({
  kind: 'session',
  sessionId: GIFT_REVIEW,
  tab,
  side: 'phases',
  ...options,
});

/** The color that a kind of comment has beside its lines. */
const Kind = ({ kind }: { kind: CommentKind }) => (
  <span className={styles.kind} data-comment-kind={kind} />
);

const concerns: Omit<TourStop, 'text'> = {
  id: 'concerns',
  place: inReview('reviews', {
    review: { kind: 'sent', id: SENT_REVIEW },
    sessionId: DELIVERY_REVIEW,
  }),
  target: 'session-reviews',
  corner: 'right',
  title: 'Follow your concerns',
  legend: [
    {
      mark: <Kind kind="suggestion" />,
      label: 'Needs you',
      text: 'The author asks or is done. You get a notification.',
    },
    { mark: <Kind kind="host" />, label: 'Waiting', text: 'It is the turn of the author.' },
    {
      mark: <Icon name="check" size={14} />,
      label: 'Settled',
      text: 'The agent found the fix, or you settled it.',
    },
  ],
};

/** The tour for a user whose default agent is `defaultAgent`. Only Claude Code can review. */
export const reviewsTour = (defaultAgent: string): Tour => ({
  world: reviewsWorld,
  stops: [
    {
      id: 'sidebar',
      place: inReview('terminal', { sessionId: DELIVERY_REVIEW }),
      target: 'sidebar-reviews',
      title: 'Review pull requests of others',
      text: 'Each review has its own session and working copy. Open Phases beside the terminal to see whose turn it is.',
    },
    {
      id: 'pick',
      place: { kind: 'launcher', starts: 'review' },
      target: 'review-launcher',
      title: 'Pick a pull request',
      text: '“Requested from you” lists every pull request that waits for your review. You can also pick a repository, or paste a link.',
    },
    {
      id: 'briefing',
      place: inReview('overview'),
      target: 'session-terminal',
      corner: 'left',
      title: 'Know the change before the code',
      text: 'Overview shows the review phases even before the briefing is ready. In the briefing, follow a risk or an open question to the code.',
    },
    {
      id: 'changes',
      place: inReview('review'),
      target: 'review-changes',
      corner: 'right',
      live: 'review-file',
      title: 'Ask about the code',
      text: 'Click a line to ask the agent a question, or to write a comment for your review. The color beside a line shows what is there.',
      legend: [
        { mark: <Kind kind="private" />, label: 'Private', text: 'Only you and the agent see it.' },
        { mark: <Kind kind="suggestion" />, label: 'Suggested', text: 'You decide on it.' },
        { mark: <Kind kind="review" />, label: 'In your review', text: 'It goes out with Submit.' },
        { mark: <Kind kind="host" />, label: 'On GitHub', text: 'Others can read it.' },
      ],
      tryIt: 'Try it: click a line number, and ask something.',
    },
    {
      id: 'suggestions',
      place: inReview('review', { reviewPanel: 'review' }),
      target: 'review-changes',
      corner: 'left',
      live: 'review-changes',
      liveParts: ['review-body', 'review-draft'],
      title: 'Decide on each suggestion',
      text: 'Your review on the right lists your drafts and the suggestions from your agent. Add, edit or reject each suggestion, or discuss it with your agent first.',
      tryIt: 'Try it: open a suggestion in the list, and decide on it.',
    },
    {
      id: 'submit',
      place: inReview('review', { reviewPanel: 'review' }),
      target: 'review-changes',
      corner: 'left',
      live: 'review-submit',
      title: 'Send your review',
      text: 'A reply or push can move your review from “Wait for the author” to “Review changes”. On your own PR, “Finish self-review” saves a clean review locally.',
      tryIt: 'Check the target branch under Approve, then submit. The demo sends nothing.',
    },
    defaultAgent === 'claude'
      ? {
          ...concerns,
          text: 'With your permission, the agent can approve once your concerns are settled. “Approve the pull request” shows Done when GitHub confirms it.',
        }
      : {
          ...concerns,
          text: 'Approval shows as done once GitHub confirms it. To start a review of your own, first make Claude Code the default agent.',
          action: { label: 'Open this setting', settings: 'agents' },
        },
  ],
});
