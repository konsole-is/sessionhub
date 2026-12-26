import type {
  Artifact,
  HostItem,
  LauncherEntry,
  Session,
  StatusReport,
} from '@sessionhub/protocol';

// The tours share one made-up shop: acme/storefront and acme/api.

export const STOREFRONT = '/home/you/code/acme/storefront';
export const API = '/home/you/code/acme/api';

/** The session that the sessions tour opens. */
export const CART = 'demo-cart';

export const PULL_REQUEST = {
  key: 'github:acme/storefront#214',
  url: 'https://github.com/acme/storefront/pull/214',
};

/** The review comment that auto-fix sent to the agent. */
export const FIXED_COMMENT = { kind: 'thread', id: 'demo-stock', threadId: 'demo-stock' } as const;

export const minute = 60_000;

export const session = (
  now: number,
  { minutes, ...rest }: Partial<Session> & Pick<Session, 'id' | 'title'> & { minutes: number },
): Session => ({
  cwd: STOREFRONT,
  agent: 'claude',
  state: 'working',
  outside: false,
  parentId: null,
  agentSessionId: null,
  configDir: null,
  transcriptPath: null,
  attention: null,
  needsReopen: false,
  hooksSeen: true,
  workspaces: [rest.cwd ?? STOREFRONT],
  repository: { name: 'storefront', path: STOREFRONT, worktree: null },
  projectId: null,
  createdAt: now - minutes * minute,
  updatedAt: now - 2 * minute,
  endedAt: null,
  ...rest,
});

export const QUESTION = 'How long do we keep the cart of a guest?';
export const ANSWERS = ['7 days', '30 days', '90 days'];

/** The sessions of the shop, with work of two agents in two repositories. */
export function demoSessions(now: number): Session[] {
  const api = {
    cwd: API,
    repository: { name: 'api', path: API, worktree: null },
  };
  return [
    session(now, {
      id: CART,
      title: 'Keep the cart after sign-in',
      minutes: 95,
      state: 'needs_you',
      attention: QUESTION,
      attentionKind: 'question',
      attentionOptions: ANSWERS,
    }),
    session(now, {
      id: 'demo-search',
      title: 'Speed up product search',
      minutes: 60,
      agent: 'codex',
      usesCodex: true,
    }),
    session(now, {
      id: 'demo-refunds',
      title: 'Add partial refunds',
      minutes: 40,
      state: 'waiting',
      attention: 'CI on #87',
      waitingSince: now - 4 * minute,
      ...api,
    }),
    session(now, {
      id: 'demo-refund-docs',
      title: 'Document the refund API',
      minutes: 20,
      parentId: 'demo-refunds',
      agent: 'codex',
      usesCodex: true,
      ...api,
    }),
    session(now, {
      id: 'demo-checkout',
      title: 'Explain the checkout steps',
      minutes: 10,
      state: 'idle',
    }),
    session(now, {
      id: 'demo-rounding',
      title: 'Fix rounding in order totals',
      minutes: 200,
      state: 'idle',
      done: {
        delivered: [{ item: 'Fix the totals', delivered: 'Totals now add up to the cent.' }],
        leftOut: [],
        summary: 'Order totals add up to the cent.',
        at: now - 30 * minute,
        clearedAt: null,
      },
      ...api,
    }),
  ];
}

export const launcherEntries: LauncherEntry[] = [
  { name: 'storefront', path: STOREFRONT, kind: 'repo', detail: '~/code/acme/storefront' },
  { name: 'api', path: API, kind: 'repo', detail: '~/code/acme/api' },
  {
    name: 'design-system',
    path: '/home/you/code/acme/design-system',
    kind: 'repo',
    detail: '~/code/acme/design-system',
  },
  {
    name: 'infrastructure',
    path: '/home/you/code/acme/infrastructure',
    kind: 'repo',
    detail: '~/code/acme/infrastructure',
  },
];

const CAUSE = 1;
const PREVIEW = 2;
const pullRequestLink = { kind: 'pr', url: PULL_REQUEST.url, number: 214 } as const;

/** What the cart session made for the user, apart from its pull request. */
export function cartArtifacts(now: number): Artifact[] {
  const shared = { sessionId: CART, savedCopy: false, pr: null };
  return [
    {
      ...shared,
      id: CAUSE,
      kind: 'file',
      title: 'Why the cart is lost at sign-in',
      url: null,
      path: `${STOREFRONT}/docs/cart-at-sign-in.md`,
      createdAt: now - 80 * minute,
    },
    {
      ...shared,
      id: PREVIEW,
      kind: 'other',
      title: 'Preview: the merged cart',
      url: 'http://localhost:5173/cart',
      path: null,
      createdAt: now - 45 * minute,
    },
  ];
}

/** The report of the cart session, before and after the user answers its question. */
export const cartStatus = (now: number, answer: string | null): StatusReport => ({
  summary:
    'Shoppers lost their cart when they signed in, because the account cart replaced the cart of the guest. ' +
    'The two carts now merge at sign-in, and a guest cart survives a closed browser. ' +
    (answer === null
      ? 'It is still open how long to keep the cart of a guest.'
      : `A guest cart stays for ${answer}.`),
  phases: [
    {
      title: 'Find out why the cart is lost',
      state: 'done',
      links: [{ kind: 'artifact', artifactId: CAUSE }],
    },
    {
      title: 'Merge the two carts at sign-in',
      state: 'done',
      links: [pullRequestLink],
      items: [
        { title: 'Add up the quantities of the same product', state: 'done' },
        { title: 'Stop at the stock that is left', state: 'done' },
      ],
    },
    {
      title: 'Keep the cart of a guest',
      state: answer === null ? 'waiting' : 'done',
      items: [
        {
          title: 'Keep the cart when the browser closes',
          state: 'done',
          links: [
            pullRequestLink,
            { kind: 'file', path: 'src/cart/guest-cart.ts' },
            { kind: 'artifact', artifactId: PREVIEW },
          ],
        },
        {
          title: 'Decide how long a guest cart stays',
          state: answer === null ? 'waiting' : 'done',
          ...(answer === null ? {} : { note: `It stays for ${answer}.` }),
        },
      ],
    },
    {
      title: 'Get the pull request merged',
      state: answer === null ? 'next' : 'doing',
      items: [
        {
          title: 'Answer the review comments',
          state: answer === null ? 'next' : 'doing',
          links: [pullRequestLink],
        },
        { title: 'Merge after the approval', state: 'next' },
      ],
    },
  ],
  diagram: null,
  at: now - 2 * minute,
});

const check = (name: string) => ({ name, state: 'passed' as const, url: null });
const reviewer = { login: 'maya', bot: false };

/** The pull request of the cart session: one comment waits, and auto-fix handled another one. */
export const demoPullRequest = (now: number): HostItem => ({
  ...PULL_REQUEST,
  host: 'github',
  hostName: 'GitHub',
  repo: 'acme/storefront',
  number: 214,
  kind: 'pr',
  title: 'Keep the cart after sign-in',
  ownerSessionId: CART,
  sessionIds: [CART],
  linkedOnly: false,
  fetchedAt: now - minute,
  error: null,
  pullRequest: {
    state: 'open',
    author: { login: 'you', bot: false },
    baseRefName: 'main',
    headRefName: 'fix/keep-cart-after-sign-in',
    headRefOid: '7c1e0b4d92',
    updatedAt: now - 6 * minute,
    body: 'The cart of a guest now merges into the cart of the account at sign-in. The cart of a guest also survives a closed browser.',
    reviewDecision: 'review_required',
    approvals: 0,
    requiredApprovals: 1,
    mergeable: 'clean',
    conflictFiles: null,
    commits: [
      {
        oid: '7c1e0b4d92',
        message: 'Stop at the stock that is left',
        author: 'you',
        committedAt: now - 14 * minute,
      },
      {
        oid: '1f86aa20c3',
        message: 'Merge the guest cart at sign-in',
        author: 'you',
        committedAt: now - 50 * minute,
      },
    ],
    commitCount: 2,
    checks: ['Unit tests', 'Browser tests', 'Lint', 'Build'].map(check),
    comments: [
      {
        id: 'demo-release',
        author: reviewer,
        body: 'This works well for me. Do you want it in before the sale on Friday, or after it?',
        createdAt: now - 6 * minute,
        editedAt: null,
      },
    ],
    commentCount: 1,
    reviews: [],
    threads: [
      {
        id: FIXED_COMMENT.threadId,
        path: 'src/cart/merge-carts.ts',
        startLine: null,
        line: 16,
        resolved: true,
        outdated: false,
        reviewId: null,
        comments: [
          {
            id: FIXED_COMMENT.id,
            author: reviewer,
            body: 'The merged quantity can be higher than the stock that is left. Then the checkout fails.',
            createdAt: now - 22 * minute,
            editedAt: null,
          },
        ],
      },
    ],
    issues: [],
  },
  issue: null,
  waiting: [
    {
      kind: 'comment',
      id: 'demo-release',
      threadId: null,
      author: reviewer,
      at: now - 6 * minute,
    },
  ],
  autoFixed: [{ id: FIXED_COMMENT.id, threadId: FIXED_COMMENT.threadId, at: now - 14 * minute }],
  mergeStatus: { kind: 'needs_approval', text: 'Needs 1 approval' },
});
