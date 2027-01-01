import { describe, expect, it } from 'vitest';
import { prNode } from '../../../test/github-answers.ts';
import type { ItemRef } from '../code-host.ts';
import {
  buildQuery,
  itemsQuery,
  parsePullRequestUrl,
  summarizeChecks,
  toSnapshot,
  type PullRequestNode,
  type ThreadNode,
} from './pull-requests.ts';

describe('parsePullRequestUrl', () => {
  it('reads owner, repository and number', () => {
    expect(parsePullRequestUrl('https://github.com/acme/widgets/pull/42')).toEqual({
      host: 'github',
      owner: 'acme',
      repo: 'widgets',
      number: 42,
    });
  });

  it('returns null for other links', () => {
    expect(parsePullRequestUrl('https://github.com/acme/widgets/issues/42')).toBeNull();
    expect(parsePullRequestUrl('https://evilgithub.com/acme/widgets/pull/42')).toBeNull();
    expect(parsePullRequestUrl('https://example.com/?u=https://github.com/a/b/pull/1')).toBeNull();
  });

  it('returns null for a number that GraphQL cannot hold', () => {
    expect(parsePullRequestUrl('https://github.com/acme/widgets/pull/2147483647')).not.toBeNull();
    expect(parsePullRequestUrl('https://github.com/acme/widgets/pull/2147483648')).toBeNull();
    expect(parsePullRequestUrl('https://github.com/acme/widgets/pull/0')).toBeNull();
  });
});

describe('buildQuery', () => {
  it('requests direct links for issue comments, PR comments, reviews and code threads', () => {
    const ref = { host: 'github', owner: 'acme', repo: 'widgets', number: 5 };
    const issue = buildQuery([{ ...ref, kind: 'issue' }]);
    const pr = buildQuery([{ ...ref, kind: 'pr' }]);
    const comments = /comments\(last: 100\) \{ totalCount nodes \{ [^{}]*\burl\b/;
    expect(issue).toMatch(comments);
    expect(pr).toMatch(comments);
    expect(pr).toMatch(/reviews\(last: 100\) \{ nodes \{ [^{}]*\burl\b/);
    expect(pr).toMatch(/comments\(first: 50\) \{ pageInfo \{[^}]*\} nodes \{ [^{}]*\burl\b/);
  });

  it('asks for every pull request in one query, one alias each', () => {
    const query = buildQuery([
      { host: 'github', owner: 'acme', repo: 'a', number: 1, kind: 'pr' },
      { host: 'github', owner: 'acme', repo: 'b', number: 2, kind: 'pr' },
    ]);
    expect(query).toContain('pr0: repository(owner: "acme", name: "a") { pullRequest(number: 1)');
    expect(query).toContain('pr1: repository(owner: "acme", name: "b") { pullRequest(number: 2)');
  });
});

describe('summarizeChecks', () => {
  it('counts passed, failed and running checks and names the failing ones', () => {
    expect(
      summarizeChecks([
        { __typename: 'CheckRun', name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE' },
        { __typename: 'CheckRun', name: 'test', status: 'IN_PROGRESS', conclusion: null },
        { __typename: 'CheckRun', name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS' },
        { __typename: 'StatusContext', context: 'ci/legacy', state: 'PENDING' },
      ]),
    ).toEqual({ total: 4, passed: 1, failed: 1, running: 2, failing: ['lint'] });
  });
});

describe('toSnapshot', () => {
  it('maps a pull request to its status and review threads', () => {
    const snapshot = toSnapshot(
      {
        title: 'Add restore',
        state: 'OPEN',
        isDraft: true,
        baseRefName: 'main',
        headRefName: 'feat/restore',
        headRefOid: 'c9',
        reviewDecision: 'CHANGES_REQUESTED',
        commits: { nodes: [{ commit: { statusCheckRollup: null } }] },
        reviewThreads: {
          nodes: [
            {
              id: 'T1',
              isResolved: false,
              isOutdated: false,
              path: 'a.go',
              line: 38,
              startLine: 36,
              comments: {
                nodes: [
                  {
                    id: 'C1',
                    body: 'Why?',
                    createdAt: '2026-12-13T10:00:00Z',
                    author: { login: 'octocat' },
                  },
                ],
              },
            },
          ],
        },
      },
      99,
    );
    expect(snapshot!.status).toEqual({
      state: 'draft',
      reviewDecision: 'changes_requested',
      checks: { total: 0, passed: 0, failed: 0, running: 0, failing: [] },
      unresolvedThreads: 1,
      fetchedAt: 99,
      baseRefName: 'main',
      headRefName: 'feat/restore',
      headRefOid: 'c9',
      baseRefOid: null,
    });
    expect(snapshot.detail.threads[0]).toMatchObject({
      id: 'T1',
      path: 'a.go',
      startLine: 36,
      line: 38,
    });
    expect(snapshot.detail.threads[0]!.comments[0]).toMatchObject({
      author: { login: 'octocat', bot: false },
      body: 'Why?',
    });
  });

  it('reads the review that started each thread, or none', () => {
    const thread = (id: string, reviewOf: ThreadNode['reviewOf']) => ({
      id,
      isResolved: false,
      isOutdated: false,
      path: 'a.go',
      line: 1,
      startLine: null,
      comments: { nodes: [] },
      reviewOf,
    });
    const snapshot = toSnapshot(
      {
        title: 'Add restore',
        state: 'OPEN',
        isDraft: false,
        baseRefName: 'main',
        headRefName: 'feat/restore',
        headRefOid: 'c9',
        reviewDecision: null,
        commits: { nodes: [] },
        reviewThreads: {
          nodes: [
            thread('T1', { nodes: [{ pullRequestReview: { id: 'R1' } }] }),
            thread('T2', { nodes: [{ pullRequestReview: null }] }),
            thread('T3', { nodes: [] }),
            thread('T4', undefined),
          ],
        },
      },
      99,
    );
    expect(snapshot.detail.threads.map((t) => t.reviewId)).toEqual(['R1', null, null, null]);
  });

  it('keeps the review id of each comment in a thread when the host reports it', () => {
    const node = prNode() as PullRequestNode;
    node.reviewThreads.nodes[0]!.comments.nodes[0]!.pullRequestReview = { id: 'R1' };
    node.reviewThreads.nodes[0]!.comments.nodes.push({
      id: 'C2',
      body: 'Follow-up reply',
      createdAt: '2026-01-01T01:00:00Z',
      author: { login: 'owner' },
      pullRequestReview: { id: 'R2' },
    });
    const [thread] = toSnapshot(node, 1).detail.threads;
    expect(thread?.comments.map((c) => c.reviewId)).toEqual(['R1', 'R2']);
  });
});

describe('buildQuery for items', () => {
  it('reads an issue as an issue, and a mention of unknown kind as what GitHub holds', () => {
    const query = buildQuery([
      { host: 'github', owner: 'acme', repo: 'widgets', number: 7, kind: 'issue' },
      { host: 'github', owner: 'acme', repo: 'widgets', number: 8, kind: null },
    ]);
    expect(query).toContain(
      'pr0: repository(owner: "acme", name: "widgets") { issue: issue(number: 7)',
    );
    expect(query).toContain(
      'pr1: repository(owner: "acme", name: "widgets") { item: issueOrPullRequest(number: 8)',
    );
  });
});

describe('toSnapshot detail', () => {
  const detail = () =>
    toSnapshot(prNode() as PullRequestNode, 1, { owner: 'acme', repo: 'widgets' }).detail;

  it('keeps the GitHub links to comments, reviews and code discussions', () => {
    const node = prNode() as PullRequestNode;
    const pr = 'https://github.com/acme/widgets/pull/5';
    node.comments!.nodes[0]!.url = pr + '#issuecomment-12';
    node.reviews!.nodes[1]!.url = pr + '#pullrequestreview-34';
    node.reviewThreads.nodes[0]!.comments.nodes[0]!.url = pr + '#discussion_r56';

    const { comments, reviews, threads } = toSnapshot(node, 1).detail;
    expect(comments[0]?.url).toBe(pr + '#issuecomment-12');
    expect(reviews[0]?.url).toBe(pr + '#pullrequestreview-34');
    expect(threads[0]?.comments[0]?.url).toBe(pr + '#discussion_r56');
  });

  it('reads the author, the description, the branches and the time of the last change', () => {
    expect(detail()).toMatchObject({
      state: 'open',
      author: { login: 'alice', bot: false },
      body: prNode().body,
      baseRefName: 'main',
      headRefName: 'feat/export',
      headRefOid: 'c3',
      updatedAt: Date.parse('2026-12-14T09:00:00Z'),
    });
  });

  it('reads when the pull request merged or closed, or null while it is open', () => {
    const closedAt = (at: string | null) =>
      toSnapshot({ ...(prNode() as PullRequestNode), closedAt: at }, 1).detail.closedAt;
    expect(closedAt('2026-12-15T09:00:00Z')).toBe(Date.parse('2026-12-15T09:00:00Z'));
    expect(closedAt(null)).toBeNull();
  });

  it('marks only a comment of a review that is not submitted as pending', () => {
    const node = prNode() as PullRequestNode;
    const [thread] = node.reviewThreads!.nodes;
    const [first] = thread!.comments.nodes;
    thread!.comments.nodes = [
      { ...first!, state: 'SUBMITTED' },
      { ...first!, id: 'C2', state: 'PENDING' },
    ];
    const { comments } = toSnapshot(node, 1).detail.threads[0]!;
    expect(comments.map((comment) => comment.pending ?? false)).toEqual([false, true]);
  });

  it('counts the approvals and takes the most approvals that a rule or a ruleset requires', () => {
    expect(detail()).toMatchObject({
      reviewDecision: 'review_required',
      approvals: 1,
      approvalIds: ['PRR_bob'],
      requiredApprovals: 2,
    });
  });

  it('gives no required approvals when the base branch has no rule that GitHub shows', () => {
    const node = { ...prNode(), baseRef: { branchProtectionRule: null, rules: { nodes: [] } } };
    const { requiredApprovals, lastPushApproval } = toSnapshot(node as PullRequestNode, 1).detail;
    expect([requiredApprovals, lastPushApproval]).toEqual([null, null]);
  });

  it('tells whether a rule or a ruleset wants an approval of the last push', () => {
    const wanted = (branch: boolean, ruleset: boolean) => {
      const baseRef = {
        branchProtectionRule: { requiredApprovingReviewCount: 1, requireLastPushApproval: branch },
        rules: {
          nodes: [
            { parameters: {} },
            { parameters: { requiredApprovingReviewCount: 1, requireLastPushApproval: ruleset } },
          ],
        },
      };
      return toSnapshot({ ...prNode(), baseRef } as PullRequestNode, 1).detail.lastPushApproval;
    };
    expect([wanted(false, false), wanted(true, false), wanted(false, true)]).toEqual([
      false,
      true,
      true,
    ]);
  });

  it('reads a conflict, without files, because GitHub does not name them', () => {
    expect(detail()).toMatchObject({ mergeable: 'conflicting', conflictFiles: null });
  });

  it('lists the commits newest first, with the count of all commits', () => {
    expect(detail().commits).toEqual([
      {
        oid: 'c3',
        message: 'Fix the header row',
        author: 'Someone',
        committedAt: Date.parse('2026-12-14T08:00:00Z'),
      },
      {
        oid: 'c2',
        message: 'Export widgets as CSV',
        author: 'alice',
        committedAt: Date.parse('2026-12-13T10:00:00Z'),
      },
    ]);
    expect(detail().commitCount).toBe(140);
  });

  it('lists each check with its state, the link to its page and the id of its log', () => {
    expect(detail().checks).toEqual([
      {
        name: 'test',
        state: 'failed',
        url: 'https://github.com/acme/widgets/actions/runs/1/job/2',
        logId: '2',
      },
      { name: 'lint', state: 'running', url: null, logId: null },
      { name: 'deploy', state: 'passed', url: 'https://deploy.example.com/5', logId: null },
    ]);
  });

  it('names the commit whose checks it read', () => {
    expect(detail().checksCommit).toBe('c3');
    expect(detail().checksTruncated).toBe(false);
  });

  it('says when the commit has more checks than one page holds', () => {
    const node = prNode() as PullRequestNode;
    node.commits.nodes[0]!.commit.statusCheckRollup!.contexts.pageInfo = { hasNextPage: true };
    const read = toSnapshot(node, 1, { owner: 'acme', repo: 'widgets' }).detail;
    expect(read.checksTruncated).toBe(true);
  });

  it('asks GitHub for the commit of the checks and the job id of each check run', () => {
    const query = buildQuery([{ host: 'github', owner: 'a', repo: 'b', number: 1, kind: 'pr' }]);
    expect(query).toContain('commit { oid statusCheckRollup');
    expect(query).toContain('contexts(first: 100) { pageInfo { hasNextPage }');
    expect(query).toContain('databaseId checkSuite { app { slug } }');
  });

  it('reads the comments, marks bots and edits, and keeps only reviews with a text', () => {
    const { comments, commentCount, reviews } = detail();
    expect(comments.map((comment) => [comment.id, comment.author.bot, comment.editedAt])).toEqual([
      ['IC_1', true, null],
      ['IC_2', false, Date.parse('2026-12-13T12:05:00Z')],
    ]);
    expect(commentCount).toBe(3);
    expect(reviews).toEqual([
      {
        id: 'R_2',
        author: { login: 'carol', bot: false },
        state: 'changes_requested',
        body: 'The header row is wrong.',
        submittedAt: Date.parse('2026-12-13T14:00:00Z'),
        commitOid: null,
      },
    ]);
  });

  it('asks for the submitted reviews and the pending review of the owner by a variable', () => {
    const refs = [{ host: 'github', owner: 'a', repo: 'b', number: 1, kind: 'pr' as const }];
    const query = buildQuery(refs, true);
    expect(query).toMatch(/^query\(\$viewer: String!\) \{/);
    expect(query).toContain(
      'ownReviews: reviews(last: 100, author: $viewer, states: [APPROVED, CHANGES_REQUESTED, COMMENTED, DISMISSED])',
    );
    expect(query).toContain('ownPending: reviews(first: 1, author: $viewer, states: [PENDING])');
    expect(buildQuery(refs)).not.toContain('$viewer');
  });

  describe('itemsQuery', () => {
    const item = (number: number, kind: ItemRef['kind']): ItemRef => ({
      host: 'github',
      owner: 'a',
      repo: 'b',
      number,
      kind,
    });

    it('declares and passes the login only when a pull request can be in the batch', () => {
      for (const refs of [[item(1, 'pr')], [item(1, 'issue'), item(2, 'pr')], [item(3, null)]]) {
        const { query, variables } = itemsQuery(refs, 'mona');
        expect(query).toMatch(/^query\(\$viewer: String!\) \{/);
        expect(query).toContain('author: $viewer');
        expect(variables).toEqual({ viewer: 'mona' });
      }
    });

    it('declares no login for a batch of issues alone, which no field of it would use', () => {
      const { query, variables } = itemsQuery([item(1, 'issue'), item(2, 'issue')], 'mona');
      expect(query).not.toContain('$viewer');
      expect(variables).toBeUndefined();
      expect(buildQuery([item(1, 'issue')], true)).not.toContain('$viewer');
    });

    it('declares no login before a read gave it', () => {
      const { query, variables } = itemsQuery([item(1, 'pr')], null);
      expect(query).not.toContain('$viewer');
      expect(variables).toBeUndefined();
    });
  });

  it('asks GitHub for the commit and the author of each review, and the base tip', () => {
    const query = buildQuery([{ host: 'github', owner: 'a', repo: 'b', number: 1, kind: 'pr' }]);
    expect(query).toContain('baseRefOid');
    expect(query).toMatch(/reviews\(last: 100\) \{ nodes \{[^}]*commit \{ oid \} viewerDidAuthor/);
  });

  describe('the reviews of the owner', () => {
    const review = (
      id: string,
      state: string,
      oid: string,
      at: string,
      viewerDidAuthor: boolean,
      body = '',
    ) => ({
      id,
      state,
      body,
      submittedAt: state === 'PENDING' ? null : at,
      createdAt: at,
      commit: { oid },
      viewerDidAuthor,
      author: { login: viewerDidAuthor ? 'owner' : 'bob', __typename: 'User' },
    });
    const read = (nodes: ReturnType<typeof review>[]) =>
      toSnapshot({ ...prNode(), reviews: { nodes } } as PullRequestNode, 1).detail;

    it('gives the commit of the newest submitted review of the owner, also one without a text', () => {
      const detail = read([
        review('R_1', 'COMMENTED', 'c1', '2026-12-13T10:00:00Z', true, 'First pass.'),
        review('R_2', 'APPROVED', 'c2', '2026-12-13T11:00:00Z', true),
        review('R_3', 'APPROVED', 'c3', '2026-12-13T12:00:00Z', false),
        review('R_4', 'PENDING', 'c3', '2026-12-13T13:00:00Z', true),
      ]);
      expect(detail.viewerReviews?.at(-1)?.commitOid).toBe('c2');
      expect(detail.reviews.map((each) => [each.id, each.commitOid])).toEqual([['R_1', 'c1']]);
    });

    it('gives the ids of all submitted reviews of the owner, also of one that holds only a reply', () => {
      const { detail, viewerReviewIds } = toSnapshot(
        {
          ...prNode(),
          reviews: {
            nodes: [
              review('R_1', 'COMMENTED', 'c1', '2026-12-13T10:00:00Z', true, 'First pass.'),
              review('R_2', 'COMMENTED', 'c1', '2026-12-13T11:00:00Z', true),
              review('R_3', 'APPROVED', 'c1', '2026-12-13T12:00:00Z', false),
              review('R_4', 'PENDING', 'c1', '2026-12-13T13:00:00Z', true),
            ],
          },
        } as PullRequestNode,
        1,
      );
      expect(viewerReviewIds).toEqual(['R_1', 'R_2']);
      expect(detail.viewerReviews?.map(({ id }) => id)).toEqual(['R_1']);
    });

    it('says when the owner has a review that is not submitted', () => {
      expect(
        read([review('R_4', 'PENDING', 'c3', '2026-12-13T13:00:00Z', true)]).viewerHasPendingReview,
      ).toBe(true);
      expect(
        read([review('R_4', 'PENDING', 'c3', '2026-12-13T13:00:00Z', false)])
          .viewerHasPendingReview,
      ).toBe(false);
    });

    it('keeps a review of the owner that many direct replies pushed out of the list apart', () => {
      const own = (id: string, commit: string, at: string) =>
        review(id, 'APPROVED', commit, at, true);
      const { viewerReviews } = toSnapshot(
        {
          ...prNode(),
          reviews: {
            nodes: [
              own('R_1', 'c1', '2026-12-11T10:00:00Z'),
              own('R_2', 'c2', '2026-12-13T10:00:00Z'),
            ],
          },
          ownReviews: { nodes: [own('R_2', 'c2', '2026-12-13T10:00:00Z')] },
        } as PullRequestNode,
        1,
      ).detail;
      expect(viewerReviews?.map(({ id }) => id)).toEqual(['R_1', 'R_2']);
    });

    it('takes the review of the owner that GitHub gives apart, also when the last 100 lack it', () => {
      const detail = toSnapshot(
        {
          ...prNode(),
          reviews: { nodes: [review('R_3', 'APPROVED', 'c3', '2026-12-13T12:00:00Z', false)] },
          ownReviews: { nodes: [review('R_0', 'APPROVED', 'c0', '2026-12-12T12:00:00Z', true)] },
          ownPending: { totalCount: 1 },
        } as PullRequestNode,
        1,
      ).detail;
      expect(detail.viewerReviews?.at(-1)?.commitOid).toBe('c0');
      expect(detail.viewerHasPendingReview).toBe(true);
      const none = toSnapshot(
        {
          ...prNode(),
          reviews: { nodes: [review('R_1', 'APPROVED', 'c1', '2026-12-13T10:00:00Z', false)] },
          ownReviews: { nodes: [] },
          ownPending: { totalCount: 0 },
        } as PullRequestNode,
        1,
      ).detail;
      expect(none.viewerReviews).toEqual([]);
      expect(none.viewerHasPendingReview).toBe(false);
    });

    it('leaves out the reviews of another account that GitHub gives apart', () => {
      const { detail, viewerReviewIds } = toSnapshot(
        {
          ...prNode(),
          reviews: { nodes: [review('R_2', 'APPROVED', 'c2', '2026-12-13T10:00:00Z', true)] },
          ownReviews: { nodes: [review('R_9', 'APPROVED', 'c9', '2026-12-13T12:00:00Z', false)] },
        } as PullRequestNode,
        1,
      );
      expect(viewerReviewIds).toEqual(['R_2']);
      expect(detail.viewerReviews?.map(({ id }) => id)).toEqual(['R_2']);
    });

    it('gives none before the first review of the owner', () => {
      const detail = read([review('R_3', 'APPROVED', 'c3', '2026-12-13T12:00:00Z', false)]);
      expect(detail.viewerReviews).toEqual([]);
      expect(detail.viewerHasPendingReview).toBe(false);
    });
  });

  describe('the request for a review of the owner', () => {
    const asked = (login: string | undefined, by: string | null, at: string) => ({
      __typename: 'ReviewRequestedEvent' as const,
      createdAt: at,
      actor: by === null ? null : { login: by },
      requestedReviewer: login === undefined ? {} : { login },
    });
    const read = (
      own: string | null,
      ...nodes: NonNullable<PullRequestNode['reviewEvents']>['nodes']
    ) =>
      toSnapshot(
        {
          ...prNode(),
          ownRequest: own === null ? null : { requestedReviewer: { login: own } },
          reviewEvents: { nodes },
        } as PullRequestNode,
        1,
      ).detail;
    const [first, second, third] = ['2026-12-01', '2026-12-02', '2026-12-03'].map(
      (day) => `${day}T10:00:00Z`,
    ) as [string, string, string];

    it('is the newest event that asked the owner, with the person who asked', () => {
      const detail = read(
        'owner',
        asked('owner', 'mona', first),
        asked('owner', 'lee', second),
        asked('kai', 'mona', third),
        asked(undefined, 'mona', third),
      );
      expect(detail.viewerReviewRequest).toEqual({ by: 'lee', at: Date.parse(second) });
    });

    it('is null once GitHub no longer asks the owner', () => {
      expect(read(null, asked('owner', 'mona', first)).viewerReviewRequest).toBeNull();
    });

    it('comes with the last time that the draft was marked as ready', () => {
      const ready = (createdAt: string) => ({
        __typename: 'ReadyForReviewEvent' as const,
        createdAt,
      });
      expect(read(null, ready(first), ready(third)).readyAt).toBe(Date.parse(third));
      expect(read(null).readyAt).toBeNull();
    });
  });

  it('lists the issue that it closes first, then those that its description mentions', () => {
    expect(detail().issues.map((link) => [link.repo, link.number, link.closes])).toEqual([
      ['acme/widgets', 7, true],
      ['acme/widgets', 8, false],
      ['acme/tools', 9, false],
    ]);
  });

  it('reads an answer from before the new fields with empty defaults', () => {
    const { detail: old } = toSnapshot(
      {
        title: 'Old',
        state: 'OPEN',
        isDraft: false,
        baseRefName: 'main',
        headRefName: 'b',
        reviewDecision: null,
        commits: { nodes: [] },
        reviewThreads: { nodes: [] },
      },
      1,
    );
    expect(old).toMatchObject({
      body: '',
      author: { login: 'ghost', bot: false },
      commits: [],
      comments: [],
      reviews: [],
      issues: [],
      mergeable: 'unknown',
      requiredApprovals: null,
      checksCommit: null,
    });
  });
});
