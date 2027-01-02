import type {
  ReviewCandidate,
  ReviewPullRequest,
  ReviewRepository,
  ReviewView,
  Session,
} from '@sessionhub/protocol';
import { waitingIn } from '../../reviews/review.ts';
import { API, STOREFRONT, session } from './story.ts';

/** The review that the reviews tour goes through. */
export const GIFT_REVIEW = 'demo-gift-review';
/** A review that the user sent yesterday, which the author answered. */
export const DELIVERY_REVIEW = 'demo-delivery-review';

export const REVIEW_ROOT = '/home/you/.local/state/sessionhub/reviews/storefront';

const pullRequest = (
  number: number,
  title: string,
  author: string,
  headRefName: string,
): ReviewPullRequest => ({
  slug: 'acme/storefront',
  number,
  url: `https://github.com/acme/storefront/pull/${number}`,
  title,
  author,
  baseRefName: 'main',
  headRefName,
  state: 'open',
  isOwn: false,
});

export const GIFT_CARDS = pullRequest(
  221,
  'Pay with a gift card at checkout',
  'maya',
  'feat/gift-cards',
);
export const DELIVERY_DATE = pullRequest(
  209,
  'Show the delivery date in the cart',
  'sam',
  'feat/delivery-date',
);

const reviewSession = (now: number, view: ReviewView, minutes: number): Session => {
  const { slug, number, title, author } = view.pullRequest;
  return session(now, {
    id: view.sessionId,
    title: `Review ${slug}#${number}`,
    minutes,
    cwd: REVIEW_ROOT,
    state: 'needs_you',
    attention: waitingIn(view).label,
    attentionKind: 'review',
    review: { slug, number, title, author },
  });
};

/** Two reviews: one waits for decisions, and a concern of the other one needs the user. */
export const demoReviews = (now: number, gift: ReviewView, delivery: ReviewView): Session[] => [
  reviewSession(now, gift, 25),
  reviewSession(now, delivery, 1500),
];

export const reviewRepositories: ReviewRepository[] = [
  { slug: 'acme/storefront', name: 'storefront', path: STOREFRONT },
  { slug: 'acme/api', name: 'api', path: API },
  {
    slug: 'acme/design-system',
    name: 'design-system',
    path: '/home/you/code/acme/design-system',
  },
  {
    slug: 'acme/infrastructure',
    name: 'infrastructure',
    path: '/home/you/code/acme/infrastructure',
  },
];

export const reviewCandidates: ReviewCandidate[] = [GIFT_CARDS, DELIVERY_DATE].map(
  ({ isOwn: _, ...rest }) => ({ ...rest, reviewRequested: true, repoPath: STOREFRONT }),
);
