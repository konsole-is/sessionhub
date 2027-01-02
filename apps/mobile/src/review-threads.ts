import type { GitItem, GitState } from './git-items';
import type { SessionView } from './session-work';
import type { SampleSession } from './sessions';

export const reviewFilters = ['All', 'Needs you', 'Auto-fixed'] as const;
export type ReviewFilter = (typeof reviewFilters)[number];
export type ReviewSide = 'private' | 'public';
type ReviewStatus = 'Needs you' | 'Open' | 'Resolved' | 'Auto-fixed';
type Message = { author: string; body: string; suggestion?: boolean };
export type ThreadState = {
  status: ReviewStatus;
  discussion: boolean;
  privateDraft: string;
  publicDraft: string;
  replies: Message[];
  messages: Message[];
};
type Review = {
  id: string;
  path: string;
  line: number;
  author: string;
  body: string;
  answer: string;
  fix: string;
  excerpt?: string;
  question?: string;
  status?: ReviewStatus;
};
export type ReviewThread = Review & { state: ThreadState };

export type Discussion = Pick<ReviewThread, 'id' | 'state' | 'author' | 'body' | 'answer'>;
function emptyState(): ThreadState {
  return {
    status: 'Open',
    discussion: false,
    privateDraft: '',
    publicDraft: '',
    replies: [],
    messages: [],
  };
}

export function pullDiscussion(item: GitItem, view: SessionView): Discussion {
  const id = item.number + '/general';
  return {
    id,
    author: item.author,
    body: item.title,
    answer: item.description,
    state: view.threads?.[id] ?? emptyState(),
  };
}

const reviews: Record<string, Record<number, Review[]>> = {
  icon: {
    84: [
      {
        id: 'mask',
        path: 'app.json',
        line: 13,
        author: 'maya',
        body: 'The tips of the tentacles look clipped on a round launcher. Can we keep the artwork inside the safe area?',
        question: 'Should I shrink the foreground or adjust just the round mask?',
        answer:
          'The foreground extends past the 66 dp safe area. We can scale the foreground once and keep both launcher masks.',
        fix: 'Scaled the foreground to the 66 dp safe area. The round and square previews both keep the tips visible.',
        status: 'Needs you',
      },
      {
        id: 'radius',
        path: 'src/brand.ts',
        line: 3,
        author: 'sam',
        body: 'Will the larger corner radius change the icon on iOS too?',
        answer:
          'Only the in-app preview uses this radius. iOS applies its own mask to the exported image.',
        fix: 'Kept the new corner radius in the preview only and checked the iOS export.',
        status: 'Needs you',
      },
      {
        id: 'name',
        path: 'src/brand.test.ts',
        line: 4,
        author: 'maya',
        body: 'Please cover the home screen name without the space.',
        answer: 'The test now checks the exact label SessionHub.',
        fix: 'Added an assertion for the SessionHub label and ran the brand tests.',
        status: 'Auto-fixed',
      },
    ],
    81: [
      {
        id: 'dark',
        excerpt: "+  background: '#191A29',",
        path: 'src/brand.ts',
        line: 4,
        author: 'alex',
        body: 'Can we include the 40 px icon on the dark background?',
        answer: 'We can show the 40 px preview alongside the larger sizes.',
        fix: 'Added a 40 px preview for the dark background.',
        status: 'Needs you',
      },
    ],
    83: [
      {
        id: 'foreground',
        excerpt: '+ exportLayer("foreground", artwork)',
        path: 'scripts/icons.ts',
        line: 28,
        author: 'sam',
        body: 'Can you separate the foreground from the background?',
        answer: 'The two layers now export separately.',
        fix: 'Exported the foreground and checked both masks.',
        status: 'Auto-fixed',
      },
    ],
    78: [
      {
        id: 'export',
        excerpt: '+ const sizes = [40, 60, 76, 1024]',
        path: 'scripts/export.ts',
        line: 17,
        author: 'sam',
        body: 'Please include the high resolution export.',
        answer: 'The export includes the highest resolution.',
        fix: 'Added a 1024 px export.',
        status: 'Auto-fixed',
      },
    ],
  },
  checkout: {
    135: [
      {
        id: 'total',
        path: 'src/checkout.css',
        line: 2,
        author: 'alex',
        body: 'Does the order total cover the last form field on a phone?',
        answer: 'The sticky total needs extra bottom spacing on shorter screens.',
        fix: 'Added space below the form and verified the last field is visible.',
        status: 'Needs you',
      },
    ],
  },
  cart: {
    217: [
      {
        id: 'restore',
        path: 'src/cart.ts',
        line: 3,
        author: 'maya',
        body: 'Will a second reconnect double the quantities?',
        answer: 'Restore replaces the saved quantities. Repeating the restore is safe.',
        fix: 'Added a test for a second reconnect with a saved cart.',
      },
    ],
  },
};
function sessionReviews(session: SampleSession) {
  return reviews[session.exampleId ?? session.id] ?? {};
}
export function reviewThreads(
  number: number,
  view: SessionView,
  session: SampleSession,
): ReviewThread[] {
  const { agent } = session;
  return (sessionReviews(session)[number] ?? []).map((review) => {
    const id = number + '/' + review.id;
    const state = view.threads?.[id] ?? {
      ...emptyState(),
      status: review.status ?? 'Open',
      discussion: !!review.question,
      replies: review.status === 'Auto-fixed' ? [{ author: agent, body: review.fix }] : [],
      messages: review.question ? [{ author: agent, body: review.question }] : [],
    };
    return { ...review, id, state };
  });
}

export function reviewFlags(item: GitItem, view: SessionView, session: SampleSession) {
  if (!item.branch) return item;
  const threads = reviewThreads(item.number, view, session);
  return {
    ...item,
    needsReview: threads.some((t) => t.state.status === 'Needs you'),
    autoFixed: threads.some((t) => t.state.status === 'Auto-fixed'),
  };
}

export function reviewAlerts(session: SampleSession, view: SessionView = {}) {
  if (session.launch || session.state === 'ended') return [];
  const numbers = Object.keys(sessionReviews(session))
    .map(Number)
    .sort((a, b) => b - a);
  return numbers.flatMap((number) =>
    reviewThreads(number, view, session)
      .filter((t) => t.state.status === 'Needs you')
      .map((thread) => ({ number, thread })),
  );
}

export function openReview(selected: number, thread: string): GitState {
  return {
    selected,
    thread,
    filter: 'Pull requests',
    section: 'Conversation',
    threadFilter: 'Needs you',
  };
}
