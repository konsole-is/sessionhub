/**
 * GraphQL answers in the shape that GitHub gives for the queries of `hosts/github`, with
 * made-up data. Tests change a copy of them.
 */

export function prNode() {
  return {
    __typename: 'PullRequest' as const,
    id: 'PR_5',
    title: 'Add widget export',
    state: 'OPEN' as 'OPEN' | 'CLOSED' | 'MERGED',
    isDraft: false,
    reviewDecision: 'REVIEW_REQUIRED' as const,
    baseRefName: 'main',
    headRefName: 'feat/export',
    headRefOid: 'c3',
    body: 'Closes #7\n\nSee also #8, acme/tools#9 and `#10`.\n\n```\n#11\n```',
    updatedAt: '2026-12-14T09:00:00Z',
    mergeable: 'CONFLICTING' as const,
    author: { login: 'alice', __typename: 'User' },
    baseRef: {
      branchProtectionRule: { requiredApprovingReviewCount: 1 },
      rules: {
        nodes: [{ parameters: { requiredApprovingReviewCount: 2 } }, { parameters: null }],
      },
    },
    latestOpinionatedReviews: {
      nodes: [
        { id: 'PRR_bob', state: 'APPROVED', author: { login: 'bob' } },
        { id: 'PRR_carol', state: 'CHANGES_REQUESTED', author: { login: 'carol' } },
      ],
    },
    commits: {
      nodes: [
        {
          commit: {
            oid: 'c3',
            statusCheckRollup: {
              contexts: {
                nodes: [
                  {
                    __typename: 'CheckRun',
                    name: 'test',
                    status: 'COMPLETED',
                    conclusion: 'FAILURE',
                    detailsUrl: 'https://github.com/acme/widgets/actions/runs/1/job/2',
                    databaseId: 2,
                    checkSuite: { app: { slug: 'github-actions' } },
                  },
                  {
                    __typename: 'CheckRun',
                    name: 'lint',
                    status: 'IN_PROGRESS',
                    conclusion: null,
                    detailsUrl: null,
                    databaseId: 3,
                    checkSuite: { app: { slug: 'circleci-checks' } },
                  },
                  {
                    __typename: 'StatusContext',
                    context: 'deploy',
                    state: 'SUCCESS',
                    targetUrl: 'https://deploy.example.com/5',
                  },
                ],
              },
            },
          },
        },
      ],
    },
    history: {
      totalCount: 140,
      nodes: [
        {
          commit: {
            oid: 'c2',
            messageHeadline: 'Export widgets as CSV',
            committedDate: '2026-12-13T10:00:00Z',
            author: { name: 'Alice', user: { login: 'alice' } },
          },
        },
        {
          commit: {
            oid: 'c3',
            messageHeadline: 'Fix the header row',
            committedDate: '2026-12-14T08:00:00Z',
            author: { name: 'Someone', user: null },
          },
        },
      ],
    },
    comments: {
      totalCount: 3,
      nodes: [
        {
          id: 'IC_1',
          body: 'Coverage went down.',
          createdAt: '2026-12-13T11:00:00Z',
          lastEditedAt: null,
          author: { login: 'coverage-bot', __typename: 'Bot' },
        },
        {
          id: 'IC_2',
          body: 'Can this also export JSON?',
          createdAt: '2026-12-13T12:00:00Z',
          lastEditedAt: '2026-12-13T12:05:00Z',
          author: { login: 'bob', __typename: 'User' },
        },
      ],
    },
    reviews: {
      nodes: [
        {
          id: 'R_1',
          state: 'APPROVED',
          body: '',
          submittedAt: '2026-12-13T13:00:00Z',
          createdAt: '2026-12-13T12:59:00Z',
          author: { login: 'bob', __typename: 'User' },
        },
        {
          id: 'R_2',
          state: 'CHANGES_REQUESTED',
          body: 'The header row is wrong.',
          submittedAt: '2026-12-13T14:00:00Z',
          createdAt: '2026-12-13T13:59:00Z',
          author: { login: 'carol', __typename: 'User' },
        },
      ],
    },
    closingIssuesReferences: {
      nodes: [
        {
          number: 7,
          url: 'https://github.com/acme/widgets/issues/7',
          title: 'Export widgets',
          repository: { nameWithOwner: 'acme/widgets' },
        },
      ],
    },
    reviewThreads: {
      nodes: [
        {
          id: 'T1',
          isResolved: false,
          isOutdated: false,
          path: 'export.go',
          line: 12,
          startLine: null,
          comments: {
            nodes: [
              {
                id: 'C1',
                body: 'Why a buffer?',
                createdAt: '2026-12-13T15:00:00Z',
                lastEditedAt: null,
                author: { login: 'copilot-pull-request-reviewer', __typename: 'Bot' },
              },
            ],
          },
        },
      ],
    },
  };
}

export function issueNode() {
  return {
    __typename: 'Issue' as const,
    id: 'I_7',
    title: 'Export widgets',
    state: 'OPEN' as 'OPEN' | 'CLOSED',
    body: 'Users want a file of their widgets.',
    updatedAt: '2026-12-12T09:00:00Z',
    author: { login: 'dave', __typename: 'User' },
    labels: { nodes: [{ name: 'feature' }, { name: 'export' }] },
    comments: {
      totalCount: 1,
      nodes: [
        {
          id: 'IC_9',
          body: 'CSV is enough for now.',
          createdAt: '2026-12-12T10:00:00Z',
          lastEditedAt: null,
          author: { login: 'alice', __typename: 'User' },
        },
      ],
    },
    closedByPullRequestsReferences: {
      nodes: [
        {
          number: 5,
          url: 'https://github.com/acme/widgets/pull/5',
          title: 'Add widget export',
          repository: { nameWithOwner: 'acme/widgets' },
        },
      ],
    },
    timelineItems: {
      nodes: [
        {
          willCloseTarget: true,
          source: {
            __typename: 'PullRequest',
            number: 5,
            url: 'https://github.com/acme/widgets/pull/5',
            title: 'Add widget export',
            repository: { nameWithOwner: 'acme/widgets' },
          },
        },
        { willCloseTarget: false, source: { __typename: 'Issue', number: 3, url: 'x' } },
        {
          willCloseTarget: false,
          source: {
            __typename: 'PullRequest',
            number: 6,
            url: 'https://github.com/acme/widgets/pull/6',
            title: 'Spike: export as JSON',
            repository: { nameWithOwner: 'acme/widgets' },
          },
        },
      ],
    },
  };
}
