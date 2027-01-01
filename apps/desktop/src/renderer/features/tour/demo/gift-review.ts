import type {
  Activity,
  Briefing,
  Phase,
  ReviewComment,
  ReviewView,
  StatusReport,
} from '@sessionhub/protocol';
import { lineWith } from './diff.ts';
import { giftFiles, giftWorkspace } from './gift-code.ts';
import { GIFT_CARDS, GIFT_REVIEW, REVIEW_ROOT } from './reviews-story.ts';
import { minute } from './story.ts';

const HEAD = 'a91d3f7c20';
const BASE = '4be1c07e55';

const CARD = 'src/checkout/gift-card.ts';
const PAY = 'src/checkout/pay.ts';
const TEST = 'src/checkout/gift-card.test.ts';

const lineOf = (path: string, text: string) => lineWith(giftFiles.get(path)!, text);
const total = lineOf(CARD, 'order.total - card.balance');
const lookup = lineOf(CARD, 'api.get');
const spend = lineOf(PAY, 'await spendGiftCard');
const tested = lineOf(TEST, 'toBe(3000)');

export const giftActivity = (now: number): Activity[] => {
  const event = (id: number, minutes: number, text: string, kind: Activity['kind']): Activity => ({
    id,
    sessionId: GIFT_REVIEW,
    at: now - minutes * minute,
    text,
    tone: 'info',
    kind,
  });
  return [
    event(2, 12, 'Suggest comments for the problems that you found.', 'message'),
    event(1, 25, `Started claude in ${REVIEW_ROOT}`, 'event'),
  ];
};

const briefing: Briefing = {
  background: {
    text: 'A shopper pays for an order with a bank card. The checkout works out the total, and `pay` charges it.',
    sources: [{ label: 'docs/checkout.md' }, { label: 'code' }],
  },
  biggerPicture: {
    text: 'The shop starts to sell gift cards before the holidays. Shoppers must be able to spend them in the same checkout.',
    sources: [{ label: '#198', url: 'https://github.com/acme/storefront/issues/198' }],
  },
  intent: {
    text: 'This pull request lets a shopper type the code of a gift card. The card lowers the total, and the bank card pays the rest.',
    sources: [{ label: 'PR body' }],
  },
  howItWorks: {
    text: 'A new field finds the card by its code. The balance of the card comes off the total of the order. When the shopper pays, the checkout first spends the gift card and then charges the bank card.',
    sources: [{ label: 'PR body' }, { label: 'code' }],
  },
  consequences: {
    points: [
      {
        text: 'The gift card is empty before the bank card pays. If that payment fails, the shopper loses the money on the card.',
        lines: { path: PAY, line: spend },
      },
    ],
    sources: [{ label: 'code' }],
  },
  openQuestions: {
    points: [
      {
        text: 'What happens to the rest of a card that holds more than the order costs?',
        lines: { path: CARD, line: total },
      },
    ],
    sources: [{ label: 'code' }],
  },
};

export const giftStatus = (now: number, review: ReviewView): StatusReport => ({
  summary:
    'Maya adds gift cards to the checkout. A shopper types a code, and the balance of the card comes off the total. ' +
    'Look at the order of the two payments first, because a failed payment can empty the gift card.',
  phases: giftPhases(review),
  diagram: null,
  briefing,
  at: now - 18 * minute,
});

function giftPhases(review: ReviewView): Phase[] {
  const sent = review.host?.sentReviews.at(-1);
  const phases: Phase[] = [
    {
      title: 'Review the pull request',
      state: sent ? 'done' : 'waiting',
      pullRequest: GIFT_CARDS.url,
    },
  ];
  if (sent && sent.state !== 'approved')
    phases.push(
      { title: 'Wait for the author', state: 'doing' },
      { title: 'Review changes', state: 'next' },
    );
  phases.push({
    title: 'Approve the pull request',
    state: sent?.state === 'approved' ? 'done' : 'next',
  });
  return phases;
}

/** The review before the user decides anything: three suggestions, a comment of the user, and a thread of another reviewer. */
export function giftView(now: number): ReviewView {
  const suggestion = (id: number, path: string, toLine: number, body: string): ReviewComment => ({
    id,
    path,
    fromLine: null,
    toLine,
    replyTo: null,
    body,
    origin: 'agent',
    state: 'proposed',
    outdated: false,
    createdAt: now - 9 * minute,
    updatedAt: now - 9 * minute,
  });
  return {
    sessionId: GIFT_REVIEW,
    pullRequest: GIFT_CARDS,
    head: HEAD,
    base: BASE,
    reviewedHead: null,
    changedSinceReview: null,
    workspace: giftWorkspace,
    threads: [],
    hostThreads: [
      {
        id: 'demo-expired',
        path: CARD,
        startLine: null,
        line: lineOf(CARD, 'export async function findGiftCard'),
        resolved: false,
        outdated: false,
        reviewId: null,
        comments: [
          {
            id: 'demo-expired-1',
            author: { login: 'sam', bot: false },
            body: 'Does this also find a card that expired?',
            createdAt: now - 60 * minute,
            editedAt: null,
          },
        ],
      },
    ],
    comments: [
      suggestion(
        1,
        CARD,
        lookup,
        'A code with a slash or a space breaks this address. Use `encodeURIComponent(code)`.',
      ),
      suggestion(
        2,
        CARD,
        total,
        'The total goes below zero when the card holds more than the order costs. Take off the smaller of the two.',
      ),
      suggestion(
        3,
        PAY,
        spend,
        'If the payment on the next line fails, the gift card is already empty. Charge the bank card first.',
      ),
      // Without it, a user who decides on no suggestion has nothing to submit.
      {
        ...suggestion(4, TEST, tested, 'Can you also test a card that holds more than the order?'),
        origin: 'you',
        state: 'draft',
      },
    ],
    proposedOnce: true,
    pendingReview: false,
    overall: null,
    proposedReview: {
      body: 'The gift card works well for a normal order. In two cases a shopper or the shop loses money, so I ask for a change before the merge.',
      event: 'request_changes',
      at: now - 9 * minute,
      head: HEAD,
      base: BASE,
    },
    discussions: true,
    discards: true,
    settlesReplies: true,
    savesSuggestions: true,
    suggestions: { state: 'done', at: now - 12 * minute, found: 4 },
    concerns: [],
    approval: { permission: 'ask', onSubmit: true, waitsOn: 'review', sent: [] },
    reminder: { on: false, onSubmit: true, sent: [] },
    host: { viewer: 'you', comments: [], reviews: [], sentReviews: [] },
    newComments: [],
  };
}
