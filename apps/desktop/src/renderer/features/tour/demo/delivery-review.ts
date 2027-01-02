import type { HostReviewThread, ReviewView, StatusReport, Workspace } from '@sessionhub/protocol';
import { change, demoFile, file, lineWith } from './diff.ts';
import { DELIVERY_DATE, DELIVERY_REVIEW, REVIEW_ROOT } from './reviews-story.ts';
import { minute } from './story.ts';

const DELIVERY_PATH = 'src/cart/delivery-date.ts';

const source = (format: string) => `+import type { Cart } from './cart.ts';
+
+/** The day on which the last parcel of the cart arrives, as the shopper reads it. */
+export function deliveryDate(cart: Cart, locale: string): string {
+  const last = Math.max(...cart.lines.map((line) => line.arrivesAt));
+  return ${format};
+}`;

/** The file at the commit that the user reviewed. */
const reviewed = demoFile(DELIVERY_PATH, source('new Date(last).toDateString()'));

/** The file after the author answered the review. */
const current = demoFile(
  DELIVERY_PATH,
  source("new Date(last).toLocaleDateString(locale, { dateStyle: 'full' })"),
);

const workspace: Workspace = {
  sessionId: DELIVERY_REVIEW,
  root: REVIEW_ROOT,
  name: 'storefront',
  isGit: true,
  base: '4be1c07',
  baseRef: 'origin/main',
  branch: DELIVERY_DATE.headRefName,
  diff: [current.diff],
  changes: [
    change(
      'date',
      'Show the delivery date in the cart',
      'The cart shows the day on which the last parcel arrives.',
      [file(DELIVERY_PATH, { readOrder: 1 })],
    ),
  ],
  coverageAt: null,
  coverageStale: false,
  pullRequest: null,
};

/** The content of the file now, and at the commit that the user reviewed. */
export const deliveryFile = { current: current.content, reviewed: reviewed.content };

export const deliveryStatus = (now: number): StatusReport => ({
  summary:
    'Sam shows the delivery date in the cart. The date now follows the language of the shopper, as you asked. Sam asks you if one date is enough.',
  phases: [
    { title: 'Review the pull request', state: 'done', pullRequest: DELIVERY_DATE.url },
    { title: 'Wait for the author', state: 'done' },
    { title: 'Review changes', state: 'waiting', note: 'Sam asks if one date is enough.' },
    { title: 'Approve the pull request', state: 'next' },
  ],
  diagram: null,
  at: now - 30 * minute,
});

/** The review that the user sent yesterday. */
export const SENT_REVIEW = 'demo-sent-delivery';

const HEAD = 'e07c44b1d8';

/** The review after the author fixed one of the three concerns of the user, and answered another. */
export function deliveryView(now: number): ReviewView {
  const yesterday = now - 24 * 60 * minute;
  const commit = '5d20be9a14';
  const answer = (id: string, body: string): HostReviewThread['comments'][number] => ({
    id,
    author: { login: 'sam', bot: false },
    body,
    createdAt: now - 32 * minute,
    editedAt: null,
  });
  const thread = (
    id: string,
    text: string,
    body: string,
    answers: HostReviewThread['comments'] = [],
  ): HostReviewThread => {
    const line = lineWith(reviewed.content, text);
    return {
      id,
      path: DELIVERY_PATH,
      startLine: null,
      line,
      originalStartLine: null,
      originalLine: line,
      resolved: false,
      outdated: false,
      reviewId: SENT_REVIEW,
      comments: [
        {
          id: `${id}-1`,
          author: { login: 'you', bot: false },
          body,
          createdAt: yesterday,
          editedAt: null,
        },
        ...answers,
      ],
    };
  };
  return {
    sessionId: DELIVERY_REVIEW,
    pullRequest: DELIVERY_DATE,
    head: HEAD,
    base: '4be1c07e55',
    reviewedHead: commit,
    changedSinceReview: [DELIVERY_PATH],
    workspace,
    threads: [],
    hostThreads: [
      thread(
        'demo-language',
        'toDateString',
        'This always shows the date in English. Can it follow the language of the shopper?',
        [answer('demo-language-2', 'Good catch. It now uses the language of the shopper.')],
      ),
      thread(
        'demo-parcels',
        'The day on which',
        'Can we show the first parcel too, when they arrive on different days?',
        [answer('demo-parcels-2', 'Two dates do not fit on a phone. Is the last date enough?')],
      ),
      thread(
        'demo-empty',
        'Math.max',
        'An empty cart has no last parcel. What does the shopper see then?',
      ),
    ],
    concerns: [
      {
        id: 'demo-language',
        kind: 'thread',
        group: 'settled',
        settledBy: 'agent',
        note: 'The date now follows the language of the shopper.',
        assessedAt: now - 30 * minute,
        fix: {
          commit: HEAD,
          path: DELIVERY_PATH,
          line: lineWith(current.content, 'toLocaleDateString'),
        },
      },
      {
        id: 'demo-parcels',
        kind: 'thread',
        group: 'needs_you',
        note: 'Sam asks if one date is enough. The code still shows only the last date, so this is your decision.',
        assessedAt: now - 30 * minute,
        suggestedReply: 'The last date is enough for now. Thanks for the check on a phone.',
      },
      { id: 'demo-empty', kind: 'thread', group: 'waiting' },
    ],
    approval: {
      permission: 'after_review',
      onSubmit: true,
      waitsOn: 'concerns',
      sent: [],
    },
    reminder: { on: true, onSubmit: true, sent: [] },
    comments: [],
    proposedOnce: false,
    pendingReview: false,
    overall: null,
    proposedReview: null,
    discussions: true,
    discards: true,
    settlesReplies: true,
    savesSuggestions: true,
    suggestions: null,
    host: {
      viewer: 'you',
      comments: [],
      reviews: [],
      sentReviews: [
        {
          id: SENT_REVIEW,
          author: { login: 'you', bot: false },
          state: 'changes_requested',
          body: 'Useful for shoppers. The language of the date needs a fix before the merge.',
          submittedAt: yesterday,
          commitOid: commit,
        },
      ],
    },
    newComments: ['demo-parcels-2'],
  };
}
