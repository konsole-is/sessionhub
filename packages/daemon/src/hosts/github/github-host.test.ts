import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { withFirstOnPath, writeProgram } from '../../../test/fake-program.ts';
import { issueNode, prNode } from '../../../test/github-answers.ts';
import {
  HostUnavailableError,
  RateLimitError,
  MAY_HAVE_PUBLISHED_TEXT,
  PENDING_CHANGED_TEXT,
  PENDING_LEFT_TEXT,
  PENDING_REVIEW_TEXT,
  type PullRequestSnapshot,
  type ItemRef,
  type SubmitReviewInput,
} from '../code-host.ts';
import { GithubHost, ghGraphql, unavailableReason } from './github-host.ts';
import { GraphqlError } from './pull-requests.ts';

const ref = (number: number, kind: ItemRef['kind']): ItemRef => ({
  host: 'github',
  owner: 'acme',
  repo: 'widgets',
  number,
  kind,
});

/** Puts a fake gh first on PATH, which prints `stdout` and `stderr` and exits with `status`. */
async function withFakeGh<T>(
  output: { stdout?: string; stderr?: string; status: number },
  body: () => Promise<T>,
): Promise<T> {
  const bin = mkdtempSync(join(tmpdir(), 'sessionhub-gh-'));
  writeFileSync(join(bin, 'out'), output.stdout ?? '');
  writeFileSync(join(bin, 'err'), output.stderr ?? '');
  writeProgram(
    bin,
    'gh',
    `if [ "$2" = rate_limit ]; then echo '{"resources":{"graphql":{"remaining":0,"reset":1900000000}}}'; exit 0; fi\ncat '${join(bin, 'out')}'\ncat '${join(bin, 'err')}' >&2\nexit ${output.status}`,
  );
  return withFirstOnPath(bin, body);
}

describe('GithubHost.fetchItems', () => {
  it('reads a pull request, an issue, and a mention that GitHub says is an issue', async () => {
    const host = new GithubHost(async () => ({
      pr0: { pullRequest: prNode() },
      pr1: { issue: issueNode() },
      pr2: { item: { ...issueNode(), title: 'Mentioned' } },
    }));
    const reads = await host.fetchItems([ref(5, 'pr'), ref(7, 'issue'), ref(8, null)]);
    expect(
      [...reads.values()].map(
        (read) => typeof read === 'object' && 'kind' in read && [read.kind, read.title],
      ),
    ).toEqual([
      ['pr', 'Add widget export'],
      ['issue', 'Export widgets'],
      ['issue', 'Mentioned'],
    ]);
  });

  it('asks for the reviews of the owner by the login of the last read, in a variable', async () => {
    const calls: Array<{ query: string; variables: Record<string, string> | undefined }> = [];
    const host = new GithubHost(async (query, variables) => {
      calls.push({ query, variables });
      return { viewer: { login: 'mona' }, pr0: { pullRequest: prNode() } };
    });
    await host.fetchItems([ref(5, 'pr')]);
    await host.fetchItems([ref(5, 'pr')]);
    expect(calls[0]!.variables).toBeUndefined();
    expect(calls[0]!.query).not.toContain('$viewer');
    expect(calls[1]!.variables).toEqual({ viewer: 'mona' });
    expect(calls[1]!.query).toContain('query($viewer: String!)');
    expect(calls[1]!.query).not.toContain('mona');
  });

  it('reads the older comments and reviews only when asked', async () => {
    const at = '2026-12-13T10:00:00Z';
    const author = { login: 'mona', __typename: 'User' };
    const said = (id: string) => ({ id, body: id, createdAt: at, author });
    const reviewed = (id: string) => ({
      ...said(id),
      state: 'COMMENTED',
      submittedAt: at,
      viewerDidAuthor: true,
    });
    const more = (startCursor: string) => ({ hasPreviousPage: true, startCursor });
    const calls: string[] = [];
    const host = new GithubHost(async (query, variables) => {
      const before = variables?.before;
      if (!before)
        return {
          viewer: { login: 'mona' },
          pr0: {
            pullRequest: {
              ...prNode(),
              id: 'PR_5',
              comments: { totalCount: 3, nodes: [said('C_3')], pageInfo: more('c3') },
              reviews: { nodes: [reviewed('R_2')], pageInfo: more('r2') },
            },
          },
        };
      calls.push(before);
      const ofComments = query.includes('older: comments(last: 100');
      const pageInfo = before === 'c3' ? more('c2') : { hasPreviousPage: false, startCursor: 'x' };
      const nodes = ofComments ? [said(before === 'c3' ? 'C_2' : 'C_1')] : [reviewed('R_1')];
      return { node: { older: { nodes, pageInfo } } };
    });
    const read = async (older?: boolean) => {
      const reads = await host.fetchItems([ref(5, 'pr')], older);
      const { detail } = reads.get('github:acme/widgets#5') as PullRequestSnapshot;
      const ids = (items: Array<{ id: string }> = []) => items.map(({ id }) => id);
      return [ids(detail.comments), ids(detail.reviews), ids(detail.viewerReviews)];
    };
    expect(await read()).toEqual([['C_3'], ['R_2'], ['R_2']]);
    expect(calls).toEqual([]);
    const reviews = ['R_1', 'R_2'];
    expect(await read(true)).toEqual([['C_1', 'C_2', 'C_3'], reviews, reviews]);
    expect(calls).toEqual(['c3', 'c2', 'r2']);
  });

  it('tells whether GitHub has a commit, and rejects when it cannot tell', async () => {
    let repository: unknown = { object: { oid: 'a'.repeat(40) } };
    const host = new GithubHost(async () => ({ repository }));
    const has = () => host.hasCommit(ref(5, 'pr'), 'a'.repeat(40));
    expect(await has()).toBe(true);
    repository = { object: null };
    expect(await has()).toBe(false);
    repository = null;
    await expect(has()).rejects.toThrow('acme/widgets');
  });

  it('passes no login with a batch of issues alone, also after a read gave it', async () => {
    const calls: Array<{ query: string; variables: Record<string, string> | undefined }> = [];
    const host = new GithubHost(async (query, variables) => {
      calls.push({ query, variables });
      return { viewer: { login: 'mona' }, pr0: { issue: issueNode() } };
    });
    await host.fetchItems([ref(7, 'issue')]);
    await host.fetchItems([ref(7, 'issue')]);
    expect(calls[1]!.variables).toBeUndefined();
    expect(calls[1]!.query).not.toContain('$viewer');
  });

  it('reads a mention that GitHub says is a pull request as a pull request', async () => {
    const host = new GithubHost(async () => ({ pr0: { item: prNode() } }));
    const read = (await host.fetchItems([ref(8, null)])).get('github:acme/widgets#8');
    expect(read).toMatchObject({ kind: 'pr', title: 'Add widget export' });
  });

  it('rejects with the error of a host that cannot be read before any batch', async () => {
    const host = new GithubHost(async () => {
      throw new RateLimitError('API rate limit exceeded', 5000);
    });
    await expect(host.fetchItems([ref(5, 'pr')])).rejects.toBeInstanceOf(RateLimitError);
  });

  it('keeps the reads of earlier batches and gives the later items the rate limit', async () => {
    let call = 0;
    const host = new GithubHost(async (query) => {
      if (call++ > 0) throw new RateLimitError('API rate limit exceeded', 5000);
      return Object.fromEntries(
        [...query.matchAll(/(pr\d+):/g)].map((match) => [match[1], { pullRequest: prNode() }]),
      );
    });
    const refs = Array.from({ length: 25 }, (_, index) => ref(index + 1, 'pr'));
    const reads = [...(await host.fetchItems(refs)).values()];
    expect(reads.filter((read) => typeof read === 'object' && 'kind' in read)).toHaveLength(20);
    expect(reads.filter((read) => read instanceof RateLimitError)).toHaveLength(5);
  });
});

describe('GithubHost.pullRequestStates', () => {
  it('gives the state of each pull request in one request', async () => {
    const queries: string[] = [];
    const host = new GithubHost(async (query) => {
      queries.push(query);
      return {
        pr0: { pullRequest: { state: 'OPEN', isDraft: false } },
        pr1: { pullRequest: { state: 'OPEN', isDraft: true } },
        pr2: {
          pullRequest: {
            state: 'MERGED',
            isDraft: false,
            headRefName: 'feat/a',
            baseRefName: 'main',
            headRefOid: 'final',
            baseRefOid: 'tip',
            mergeCommit: { oid: 'landed' },
          },
        },
        pr3: { pullRequest: { state: 'CLOSED', isDraft: true } },
      };
    });
    const refs = [1, 2, 3, 4].map((number) => ref(number, 'pr'));
    expect([...(await host.pullRequestStates(refs)).values()]).toEqual([
      { state: 'open' },
      { state: 'draft' },
      {
        state: 'merged',
        headRefName: 'feat/a',
        baseRefName: 'main',
        headRefOid: 'final',
        baseRefOid: 'tip',
        mergeCommitOid: 'landed',
      },
      { state: 'closed' },
    ]);
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain('headRefName baseRefName headRefOid baseRefOid');
    expect(queries[0]).toContain('mergeCommit { oid }');
    expect(queries[0]).not.toMatch(/reviewThreads|comments/);
  });

  it('leaves out a pull request that GitHub does not find, and gives the others', async () => {
    const host = new GithubHost(async () => {
      throw new GraphqlError('Could not resolve', {
        pr0: null,
        pr1: { pullRequest: { state: 'MERGED', isDraft: false } },
      });
    });
    expect(await host.pullRequestStates([ref(1, 'pr'), ref(2, 'pr')])).toEqual(
      new Map([['github:acme/widgets#2', { state: 'merged' }]]),
    );
  });

  it('rejects when GitHub gives no data', async () => {
    const host = new GithubHost(async () => {
      throw new HostUnavailableError('gh is not logged in');
    });
    await expect(host.pullRequestStates([ref(1, 'pr')])).rejects.toThrow('gh is not logged in');
  });
});

describe('ghGraphql', () => {
  it('says how to log in when gh is not logged in', async () => {
    const error = await withFakeGh(
      {
        stderr: 'To get started with GitHub CLI, please run:  gh auth login\n',
        status: 4,
      },
      () => ghGraphql('query { viewer { login } }').catch((reason: unknown) => reason),
    );
    expect(error).toBeInstanceOf(HostUnavailableError);
    expect((error as Error).message).toBe('gh is not logged in to GitHub. Run: gh auth login');
  });

  it('gives the time that GitHub lifts its rate limit', async () => {
    const error = await withFakeGh(
      {
        stdout: JSON.stringify({
          errors: [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded for user ID 1.' }],
        }),
        status: 1,
      },
      () => ghGraphql('query { viewer { login } }').catch((reason: unknown) => reason),
    );
    expect(error).toBeInstanceOf(RateLimitError);
    expect((error as RateLimitError).until).toBe(1_900_000_000_000);
  });

  it('keeps the errors of one request as a GraphQL error', async () => {
    const error = await withFakeGh(
      {
        stdout: JSON.stringify({
          data: { pr0: null },
          errors: [{ type: 'NOT_FOUND', message: 'gone' }],
        }),
        status: 1,
      },
      () => ghGraphql('query { viewer { login } }').catch((reason: unknown) => reason),
    );
    expect(error).not.toBeInstanceOf(HostUnavailableError);
    expect(error).not.toBeInstanceOf(RateLimitError);
    expect((error as Error).message).toBe('gone');
    expect((error as GraphqlError).types).toEqual(['NOT_FOUND']);
  });

  it.each([
    ['the reason that gh gives', 'gh: HTTP 502\n', 'gh: HTTP 502'],
    ['the exit code when gh gives no reason', '', 'gh failed with exit code 1'],
  ])('fails with %s, without the query', async (_, stderr, message) => {
    const error = await withFakeGh({ stderr, status: 1 }, () =>
      ghGraphql('query { viewer { login } }').catch((reason: unknown) => reason),
    );
    expect((error as Error).message).toBe(message);
  });
});

describe('unavailableReason', () => {
  it('says that gh is missing when it cannot start', () => {
    expect(unavailableReason({ code: 'ENOENT' }, '')).toMatch(
      /gh command line tool, which is not installed/,
    );
  });

  it('reads a failure of one request as no reason', () => {
    expect(unavailableReason({ code: 1 }, 'gh: Could not resolve to a Repository')).toBeNull();
  });
});

describe('GithubHost.updateDescription', () => {
  /** A GitHub that holds one pull request or issue of `typename`, and records the mutations. */
  function withItem(typename: 'PullRequest' | 'Issue', body: string) {
    const mutations: Array<{ query: string; variables: Record<string, string> }> = [];
    const host = new GithubHost(async (query, variables = {}) => {
      if (query.startsWith('mutation')) {
        mutations.push({ query, variables });
        return {};
      }
      return { repository: { issueOrPullRequest: { __typename: typename, id: 'NODE_1', body } } };
    });
    return { host, mutations };
  }

  it('replaces the description of a pull request that still has the expected text', async () => {
    const { host, mutations } = withItem('PullRequest', 'Old');
    await host.updateDescription(ref(5, 'pr'), 'New', 'Old');
    expect(mutations).toHaveLength(1);
    expect(mutations[0]!.query).toContain('updatePullRequest(input: { pullRequestId: $id');
    expect(mutations[0]!.variables).toEqual({ id: 'NODE_1', body: 'New' });
  });

  it('replaces the description of an issue', async () => {
    const { host, mutations } = withItem('Issue', 'Old');
    await host.updateDescription(ref(7, 'issue'), 'New', 'Old');
    expect(mutations[0]!.query).toContain('updateIssue(input: { id: $id');
  });

  it('changes nothing when the description changed on GitHub', async () => {
    const { host, mutations } = withItem('PullRequest', 'Someone else');
    await expect(host.updateDescription(ref(5, 'pr'), 'New', 'Old')).rejects.toThrow(
      'The description changed on GitHub',
    );
    expect(mutations).toEqual([]);
  });
});

describe('GithubHost.addComment', () => {
  it('posts a comment on the item and gives its id', async () => {
    const calls: Array<{ query: string; variables: Record<string, string> }> = [];
    const host = new GithubHost(async (query, variables = {}) => {
      calls.push({ query, variables });
      if (query.startsWith('mutation'))
        return { addComment: { commentEdge: { node: { id: 'IC_42' } } } };
      return { repository: { issueOrPullRequest: { __typename: 'Issue', id: 'I_7', body: '' } } };
    });
    expect(await host.addComment(ref(7, 'issue'), 'Thanks.')).toBe('IC_42');
    expect(calls[1]!.variables).toEqual({ subject: 'I_7', body: 'Thanks.' });
  });
});

describe('GithubHost.findOwnComment', () => {
  it('finds the newest comment of the owner with the text, since the time and not yet held', async () => {
    const node = (id: string, login: string, body: string, createdAt: string) => ({
      id,
      body,
      createdAt,
      author: { login },
    });
    const host = new GithubHost(async () => ({
      viewer: { login: 'owner' },
      repository: {
        pullRequest: {
          comments: {
            nodes: [
              node('IC_1', 'owner', 'Done.', '2026-12-01T10:00:00Z'),
              node('IC_2', 'owner', 'Done.', '2026-12-17T10:00:00Z'),
              node('IC_3', 'owner', 'Done.', '2026-12-17T10:01:00Z'),
              node('IC_4', 'mona', 'Done.', '2026-12-17T10:02:00Z'),
              node('IC_5', 'owner', 'Other.', '2026-12-17T10:03:00Z'),
            ],
          },
        },
      },
    }));
    const since = Date.parse('2026-12-17T09:59:00Z');
    const find = (held: string[]) =>
      host.findOwnComment(ref(5, 'pr'), 'Done.', since, new Set(held));
    expect(await find([])).toBe('IC_3');
    expect(await find(['IC_3'])).toBe('IC_2');
    expect(await find(['IC_2', 'IC_3'])).toBeNull();
  });
});

describe('GithubHost.hasPendingReview', () => {
  it.each([0, 1])('reads %i pending reviews', async (totalCount) => {
    const host = new GithubHost(async () => ({
      repository: { pullRequest: { reviews: { totalCount } } },
    }));
    expect(await host.hasPendingReview(ref(5, 'pr'))).toBe(totalCount > 0);
  });
});

describe('GithubHost.checkLog', () => {
  async function checkLog(script: string): Promise<string> {
    const bin = mkdtempSync(join(tmpdir(), 'sessionhub-gh-'));
    writeProgram(bin, 'gh', script);
    return withFirstOnPath(bin, () => new GithubHost().checkLog('acme/widgets', '4711'));
  }

  it('reads the requested Actions job as plain text when gh blocks terminal escapes', async () => {
    const log = await checkLog(`
      if [ "$3" != --allow-escape-sequences ]; then
        echo 'the response contains terminal escape sequences' >&2
        exit 1
      fi
      echo "$1 $2"
      printf '\\033[31mfailed\\033[0m\\n\\tline 2\\007\\033'
    `);
    expect(log).toBe('api repos/acme/widgets/actions/jobs/4711/logs\nfailed\n\tline 2');
  });

  it('keeps errors between an interrupted terminal title and a later hyperlink', async () => {
    const log = await checkLog(`
      printf '\\033]0;building\\nerror: missing file\\n\\033]8;;https://example.com\\007details\\033]8;;\\007\\n'
    `);
    expect(log).toContain('\nerror: missing file\ndetails\n');
  });

  it('keeps diagnostics after repeated unfinished titles on one line', async () => {
    const log = await checkLog(`
      printf '\\033]0;build\\033]0;test\\033[31mfailed\\033[0m\\033]0;done\\007\\n'
    `);
    expect(log).toContain('failed\n');
  });

  it('reads formatted logs with older versions of gh', async () => {
    const log = await checkLog(`
      if [ -n "$3" ]; then
        echo "unknown flag: $3" >&2
        exit 1
      fi
      printf '\\033[31mfailed\\033[0m\\n'
    `);
    expect(log).toBe('failed\n');
  });

  it('propagates a download error without retrying it as a flag error', async () => {
    await expect(
      checkLog(`
      if [ -z "$3" ]; then exit 0; fi
      echo 'gh: HTTP 404' >&2
      exit 1
    `),
    ).rejects.toThrow('HTTP 404');
  });
});

describe('GithubHost.pullRequestForReview', () => {
  const answer = (patch: Record<string, unknown> = {}) => ({
    viewer: { login: 'owner' },
    repository: {
      pullRequest: {
        url: 'https://github.com/acme/widgets/pull/7',
        title: 'Faster export',
        state: 'OPEN',
        isDraft: false,
        baseRefName: 'main',
        baseRefOid: 'b'.repeat(40),
        headRefName: 'faster-export',
        headRefOid: 'a'.repeat(40),
        viewerDidAuthor: false,
        author: { login: 'mona' },
        reviewRequests: { nodes: [] },
        ...patch,
      },
    },
  });

  it('reads the pull request with one query, and tells whether the owner wrote it', async () => {
    const queries: string[] = [];
    const host = new GithubHost(async (query) => {
      queries.push(query);
      return answer({ viewerDidAuthor: true });
    });
    expect(await host.pullRequestForReview('acme/widgets', 7)).toEqual({
      url: 'https://github.com/acme/widgets/pull/7',
      title: 'Faster export',
      author: 'mona',
      baseRefName: 'main',
      baseRefOid: 'b'.repeat(40),
      headRefName: 'faster-export',
      headRefOid: 'a'.repeat(40),
      state: 'open',
      viewerIsAuthor: true,
      reviewRequested: false,
    });
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain('repository(owner: "acme", name: "widgets")');
    expect(queries[0]).toContain('pullRequest(number: 7)');
    expect(queries[0]).not.toMatch(/^mutation/);
  });

  it('lets the next read of the pull request ask for the reviews of the owner by login', async () => {
    const sent: Array<Record<string, unknown> | undefined> = [];
    const host = new GithubHost(async (_query, variables) => {
      sent.push(variables);
      return answer();
    });
    await host.pullRequestForReview('acme/widgets', 7);
    await host.fetchItems([
      { host: 'github', owner: 'acme', repo: 'widgets', number: 7, kind: 'pr' },
    ]);
    expect(sent).toEqual([undefined, { viewer: 'owner' }]);
  });

  it('gives the state of a draft, a merged and a closed pull request', async () => {
    const state = async (patch: Record<string, unknown>) =>
      (await new GithubHost(async () => answer(patch)).pullRequestForReview('acme/widgets', 7))!
        .state;
    expect(await state({ isDraft: true })).toBe('draft');
    expect(await state({ state: 'MERGED' })).toBe('merged');
    expect(await state({ state: 'CLOSED' })).toBe('closed');
  });

  it('tells whether the pull request asks the owner for a review', async () => {
    const reviewRequests = {
      nodes: [{ requestedReviewer: {} }, { requestedReviewer: { login: 'Owner' } }],
    };
    const host = new GithubHost(async () => answer({ reviewRequests }));
    expect((await host.pullRequestForReview('acme/widgets', 7))!.reviewRequested).toBe(true);
  });

  it('gives null when GitHub answers NOT_FOUND, and rejects on any other error', async () => {
    const notFound = new GithubHost(async () => {
      throw new GraphqlError(
        'Could not resolve to a PullRequest with the number of 7.',
        { repository: { pullRequest: null } },
        ['NOT_FOUND'],
      );
    });
    expect(await notFound.pullRequestForReview('acme/widgets', 7)).toBeNull();
    const forbidden = new GithubHost(async () => {
      throw new GraphqlError('Resource not accessible', null, ['FORBIDDEN']);
    });
    await expect(forbidden.pullRequestForReview('acme/widgets', 7)).rejects.toThrow(
      'Resource not accessible',
    );
  });

  it('gives null for a pull request that GitHub does not have', async () => {
    const host = new GithubHost(async () => ({ repository: { pullRequest: null } }));
    expect(await host.pullRequestForReview('acme/widgets', 7)).toBeNull();
    const noRepo = new GithubHost(async () => ({ repository: null }));
    expect(await noRepo.pullRequestForReview('acme/widgets', 7)).toBeNull();
  });
});

describe('GithubHost.discardPending', () => {
  /** A host with the pending review `review`, and the ids of the reviews that it deleted. */
  function pendingHost(review: { body: string; comments: string[]; total?: number } | null) {
    const deleted: string[] = [];
    const host = new GithubHost(async (query, variables = {}) => {
      if (query.includes('deletePullRequestReview')) {
        deleted.push(variables.review!);
        return {};
      }
      const nodes = review
        ? [
            {
              id: 'PRR_1',
              body: review.body,
              comments: {
                totalCount: review.total ?? review.comments.length,
                nodes: review.comments.map((body) => ({ body })),
              },
            },
          ]
        : [];
      return { repository: { pullRequest: { reviews: { nodes } } } };
    });
    return { host, deleted };
  }

  it('deletes the review when all of its texts are ours', async () => {
    const { host, deleted } = pendingHost({ body: '', comments: ['One', 'Two'] });
    const seen: string[][] = [];
    const isOurs = (texts: string[]) => seen.push(texts) > 0;
    expect(await host.discardPending('acme/widgets', 7, isOurs)).toBe(true);
    expect(seen).toEqual([['One', 'Two']]);
    expect(deleted).toEqual(['PRR_1']);
  });

  it('keeps a review with another text, also in its overall comment', async () => {
    const { host, deleted } = pendingHost({ body: 'Mine', comments: ['One'] });
    const isOurs = (texts: string[]) => texts.every((text) => text === 'One');
    expect(await host.discardPending('acme/widgets', 7, isOurs)).toBe(false);
    expect(deleted).toEqual([]);
  });

  it('keeps a review with more comments than one read gives', async () => {
    const { host, deleted } = pendingHost({ body: '', comments: ['One'], total: 101 });
    expect(await host.discardPending('acme/widgets', 7, () => true)).toBe(false);
    expect(deleted).toEqual([]);
  });

  it('is done when nothing is pending', async () => {
    const { host, deleted } = pendingHost(null);
    expect(await host.discardPending('acme/widgets', 7, () => false)).toBe(true);
    expect(deleted).toEqual([]);
  });
});

describe('GithubHost.submitReview', () => {
  const input = (patch: Partial<SubmitReviewInput> = {}): SubmitReviewInput => ({
    slug: 'acme/widgets',
    number: 7,
    commit: 'c'.repeat(40),
    event: 'approve',
    body: 'Looks good.',
    threads: [
      { path: 'src/a.ts', line: 3, startLine: null, body: 'One line "quoted" }' },
      { path: 'src/b.ts', line: 9, startLine: 5, body: 'A range' },
    ],
    replies: [],
    ...patch,
  });

  /** What a review holds on GitHub: its overall comment and its other comments. */
  interface Held {
    body?: string;
    comments: string[];
    baseRefName?: string;
  }
  /**
   * A host whose GraphQL answers each call by its operation, and records each call. `held` gives
   * what the review of this call holds on GitHub, from the texts that the call sent.
   */
  function recordingHost(
    fail: (query: string) => Error | null = () => null,
    reviews: (read: number) => unknown[] = () => [],
    reviewState = 'PENDING',
    held: (sent: string[]) => Held = (comments) => ({ comments }),
  ) {
    const sentTexts = () =>
      calls.flatMap(({ query, variables }) =>
        /addPullRequestReview(ThreadReply)?\(/.test(query)
          ? Object.entries(variables).flatMap(([name, text]) =>
              name.startsWith('body') ? text : [],
            )
          : [],
      );
    let reads = 0;
    const calls: Array<{ query: string; variables: Record<string, string> }> = [];
    const host = new GithubHost(async (query, variables = {}) => {
      calls.push({ query, variables });
      const failure = fail(query);
      if (failure) throw failure;
      if (query.includes('reviews('))
        return {
          viewer: { login: 'owner' },
          repository: { pullRequest: { reviews: { nodes: reviews(reads++) } } },
        };
      if (query.includes('node(id:')) {
        const { body = '', comments, baseRefName = 'main' } = held(sentTexts());
        const end = Number(variables.after ?? 0) + 100;
        const page = {
          pageInfo: { hasNextPage: end < comments.length, endCursor: String(end) },
          nodes: comments.slice(end - 100, end).map((text) => ({ body: text })),
        };
        const pullRequest = {
          state: 'OPEN',
          isDraft: false,
          headRefOid: 'c'.repeat(40),
          baseRefName,
          baseRefOid: 'b'.repeat(40),
        };
        return { node: { state: reviewState, body, comments: page, pullRequest } };
      }
      if (query.includes('pullRequest(number: 7)'))
        return { repository: { pullRequest: { id: 'PR_7' } } };
      if (query.includes('addPullRequestReview('))
        return { addPullRequestReview: { pullRequestReview: { id: 'PRR_1' } } };
      return {};
    });
    return { host, calls };
  }
  const flat = (query: string) => query.replace(/\s+/g, ' ');

  it('sends one review with the event, the commit and the threads, side RIGHT', async () => {
    const { host, calls } = recordingHost();
    await host.submitReview(input());
    const mutations = calls.filter((call) => /^\s*mutation/.test(call.query));
    expect(mutations).toHaveLength(1);
    const [{ query, variables }] = mutations as [(typeof calls)[number]];
    expect(flat(query)).toContain('event: APPROVE');
    expect(variables).toMatchObject({ pr: 'PR_7', commit: 'c'.repeat(40), body: 'Looks good.' });
    expect(flat(query)).toContain('{ path: $path0, line: 3, side: RIGHT, body: $body0 }');
    expect(flat(query)).toContain(
      '{ path: $path1, line: 9, side: RIGHT, startLine: 5, startSide: RIGHT, body: $body1 }',
    );
    expect(variables).toMatchObject({ path0: 'src/a.ts', body0: 'One line "quoted" }' });
  });

  it.each([
    ['of threads', []],
    ['of replies', [{ threadId: 'PRRT_1', body: 'Agreed.' }]],
  ])('asks after its last read if a review %s can still go out', async (_, replies) => {
    const { host, calls } = recordingHost();
    const kinds = () => calls.map(({ query }) => /^\s*(\w+)/.exec(query)![1]);
    const beforeWrite = vi.fn(async () => {
      expect(kinds()).toEqual(['query', 'query']);
    });
    await host.submitReview(input({ replies, beforeWrite }));
    expect(beforeWrite).toHaveBeenCalledOnce();
    expect(kinds().slice(2)).toContain('mutation');
    calls.length = 0;
    const stopped = async () => {
      throw new Error('stop');
    };
    await expect(host.submitReview(input({ replies, beforeWrite: stopped }))).rejects.toThrow(
      'stop',
    );
    expect(kinds()).toEqual(['query', 'query']);
  });

  it('gives the event in the enum of GitHub', async () => {
    for (const [event, name] of [
      ['approve', 'APPROVE'],
      ['request_changes', 'REQUEST_CHANGES'],
      ['comment', 'COMMENT'],
    ] as const) {
      const { host, calls } = recordingHost();
      await host.submitReview(input({ event }));
      expect(flat(calls.at(-1)!.query)).toContain(`event: ${name}`);
    }
  });

  it('adds replies to a pending review, then submits it', async () => {
    const { host, calls } = recordingHost();
    await host.submitReview(
      input({ event: 'comment', replies: [{ threadId: 'PRRT_1', body: 'Agreed.' }] }),
    );
    const steps = calls.filter((call) => /^\s*mutation/.test(call.query));
    expect(steps.map((call) => /(\w+)\(\s*input/.exec(call.query)![1])).toEqual([
      'addPullRequestReview',
      'addPullRequestReviewThreadReply',
      'submitPullRequestReview',
    ]);
    expect(flat(steps[0]!.query)).not.toContain('event:');
    expect(steps[1]!.variables).toEqual({ review: 'PRR_1', thread: 'PRRT_1', body: 'Agreed.' });
    expect(flat(steps[2]!.query)).toContain('event: COMMENT');
    expect(steps[2]!.variables).toEqual({ review: 'PRR_1', body: 'Looks good.' });
  });

  it('starts publication without yielding after checking the final pending target', async () => {
    const { host, calls } = recordingHost();
    const replies = [{ threadId: 'PRRT_1', body: 'Agreed.' }];
    let published = false;
    await host.submitReview(
      input({
        replies,
        checkPendingTarget: () => {
          queueMicrotask(() => {
            published = calls.some(({ query }) => query.includes('submitPullRequestReview'));
          });
        },
      }),
    );
    expect(published).toBe(true);
  });

  it('checks the target from the final page of pending comments before publishing', async () => {
    let first = true;
    const { host, calls } = recordingHost(undefined, undefined, 'PENDING', (comments) => {
      const baseRefName = first ? 'main' : 'release';
      first = false;
      return { comments, baseRefName };
    });
    const replies = [{ threadId: 'PRRT_1', body: 'Agreed.' }];
    const threads = Array.from({ length: 100 }, () => input().threads[0]!);
    const checkPendingTarget = vi.fn((target) => {
      if (target?.baseRefName !== 'main') throw new Error('target changed');
      return undefined;
    });
    await expect(
      host.submitReview(input({ replies, threads, checkPendingTarget })),
    ).rejects.toThrow('target changed');
    expect(checkPendingTarget).toHaveBeenCalledExactlyOnceWith({
      state: 'open',
      headRefOid: 'c'.repeat(40),
      baseRefName: 'release',
      baseRefOid: 'b'.repeat(40),
    });
    const pages = calls.filter(({ query }) => query.includes('node(id:'));
    expect(flat(pages[1]!.query)).toContain(
      'pullRequest { state isDraft headRefOid baseRefName baseRefOid }',
    );
    expect(calls.some(({ query }) => query.includes('submitPullRequestReview'))).toBe(false);
    expect(calls.at(-1)!.query).toContain('deletePullRequestReview');
  });

  it('deletes the pending review when a reply fails, and rejects', async () => {
    const { host, calls } = recordingHost((query) =>
      query.includes('addPullRequestReviewThreadReply') ? new Error('thread is gone') : null,
    );
    await expect(
      host.submitReview(input({ replies: [{ threadId: 'PRRT_1', body: 'Agreed.' }] })),
    ).rejects.toThrow('thread is gone');
    expect(calls.at(-1)!.query).toContain('deletePullRequestReview');
    expect(calls.at(-1)!.variables).toEqual({ review: 'PRR_1' });
  });

  it('asks again before it publishes a review with replies, and deletes the review on a no', async () => {
    const { host, calls } = recordingHost();
    const steps = () =>
      calls
        .filter(({ query }) => /^\s*mutation/.test(query))
        .map(({ query }) => /(\w+)\(\s*input/.exec(query)![1]);
    const beforePublish = vi.fn(async () => {
      expect(steps()).toEqual(['addPullRequestReview', 'addPullRequestReviewThreadReply']);
      throw new Error('stop');
    });
    const replies = [{ threadId: 'PRRT_1', body: 'Agreed.' }];
    await expect(host.submitReview(input({ replies, beforePublish }))).rejects.toThrow('stop');
    expect(steps()).toEqual([
      'addPullRequestReview',
      'addPullRequestReviewThreadReply',
      'deletePullRequestReview',
    ]);
  });

  describe('with a text of the owner in the pending review of replies', () => {
    const replies = [{ threadId: 'PRRT_1', body: 'Agreed.' }];
    const isSent = (calls: Array<{ query: string }>, mutation: string) =>
      calls.some(({ query }) => query.includes(mutation));

    it.each<[string, (sent: string[]) => Held]>([
      ['a new comment', (sent) => ({ comments: [...sent, 'My draft.'] })],
      ['an edited comment', (sent) => ({ comments: ['My edit.', ...sent.slice(1)] })],
      ['an overall comment', (sent) => ({ comments: sent, body: 'My draft.' })],
      ['a copy of a comment', (sent) => ({ comments: [...sent, sent[0]!] })],
      [
        'a copy in place of another comment',
        (sent) => ({ comments: [sent[0]!, ...sent.slice(0, 2)] }),
      ],
    ])('publishes and deletes nothing: %s', async (_, held) => {
      const { host, calls } = recordingHost(undefined, undefined, 'PENDING', held);
      await expect(host.submitReview(input({ replies }))).rejects.toMatchObject({
        code: 'pending_review',
        message: PENDING_REVIEW_TEXT,
      });
      expect(isSent(calls, 'submitPullRequestReview')).toBe(false);
      expect(isSent(calls, 'deletePullRequestReview')).toBe(false);
    });

    it.each([
      ['a reply failed', 'addPullRequestReviewThreadReply', () => []],
      [
        'the answer was lost',
        'addPullRequestReview(',
        (read: number) => (read ? [review({ state: 'PENDING' })] : []),
      ],
    ])('deletes nothing after %s', async (_, match, reviews) => {
      const { host, calls } = recordingHost(lost(match), reviews, 'PENDING', (sent) => ({
        comments: [...sent, 'My draft.'],
      }));
      await expect(host.submitReview(input({ replies }))).rejects.toMatchObject({
        code: 'pending_review',
      });
      expect(isSent(calls, 'deletePullRequestReview')).toBe(false);
    });
  });

  it.each([
    ['publishes a review with more comments than one page', 'Text 150', 'submitPullRequestReview'],
    ['leaves an edited comment on the second page alone', 'My edit.', null],
  ])('%s', async (_, text, last) => {
    const threads = Array.from({ length: 150 }, (_, index) => ({
      path: 'src/a.ts',
      line: index + 1,
      startLine: null,
      body: `Text ${index + 1}`,
    }));
    const { host, calls } = recordingHost(undefined, undefined, 'PENDING', (sent) => ({
      comments: sent.map((each) => (each === 'Text 150' ? text : each)),
    }));
    const sent = host.submitReview(
      input({ threads, replies: [{ threadId: 'PRRT_1', body: 'Agreed.' }] }),
    );
    if (last) await sent;
    else await expect(sent).rejects.toMatchObject({ code: 'pending_review' });
    const mutations = calls.filter(({ query }) => /(submit|delete)PullRequestReview/.test(query));
    expect(mutations.map(({ query }) => /(\w+)\(\s*input/.exec(query)![1])).toEqual(
      last ? [last] : [],
    );
  });

  it('publishes no review from which the owner deleted a comment, and deletes the rest', async () => {
    const { host, calls } = recordingHost(undefined, undefined, 'PENDING', (sent) => ({
      comments: sent.slice(0, -1),
    }));
    const replies = [{ threadId: 'PRRT_1', body: 'Agreed.' }];
    await expect(host.submitReview(input({ replies }))).rejects.toMatchObject({
      code: 'unavailable',
      message: PENDING_CHANGED_TEXT,
    });
    expect(calls.some(({ query }) => query.includes('submitPullRequestReview'))).toBe(false);
    expect(calls.at(-1)!.query).toContain('deletePullRequestReview');
  });

  it('publishes a review with replies when GitHub changed only the line ends', async () => {
    const { host, calls } = recordingHost(undefined, undefined, 'PENDING', (sent) => ({
      comments: sent.map((text) => text.trim().replaceAll('\n', '\r\n')),
    }));
    const replies = [{ threadId: 'PRRT_1', body: 'One.\n\nTwo.\n' }];
    await host.submitReview(input({ replies }));
    expect(calls.at(-1)!.query).toContain('submitPullRequestReview');
  });

  it('rejects with pending_review while the owner has a pending review, and deletes nothing', async () => {
    const { host, calls } = recordingHost((query) =>
      query.includes('addPullRequestReview(')
        ? new GraphqlError('User can only have one pending review per pull request', null)
        : null,
    );
    await expect(
      host.submitReview(input({ replies: [{ threadId: 'PRRT_1', body: 'Agreed.' }] })),
    ).rejects.toMatchObject({
      code: 'pending_review',
      message:
        'You have a pending review on this pull request on GitHub. Submit or discard it there first.',
    });
    expect(calls.some((call) => call.query.includes('deletePullRequestReview'))).toBe(false);
  });

  /** A review of the owner on GitHub, as the reads around the publishing call give it. */
  const review = (patch: Record<string, unknown> = {}) => ({
    id: 'PRR_new',
    state: 'APPROVED',
    body: 'Looks good.',
    commit: { oid: 'c'.repeat(40) },
    author: { login: 'owner' },
    comments: { totalCount: 2 },
    ...patch,
  });
  /** The reviews before the publishing call, then `after` on each later read. */
  const beforeAndAfter =
    (before: unknown[], after: unknown[]) =>
    (read: number): unknown[] =>
      read === 0 ? before : [...before, ...after];
  const isCheck = (query: string) => query.includes('reviews(') || query.includes('node(id:');
  const lost = (match: string) => (query: string) =>
    query.includes(match) ? new Error('gh: context deadline exceeded') : null;

  it('ends as a success when the answer is lost but GitHub has the new review of this Submit', async () => {
    const { host, calls } = recordingHost(
      lost('addPullRequestReview('),
      beforeAndAfter([review({ id: 'PRR_old', state: 'COMMENTED' })], [review()]),
    );
    expect(await host.submitReview(input())).toBe(review().id);
    expect(calls.filter((call) => call.query.includes('addPullRequestReview('))).toHaveLength(1);
  });

  it('rejects with the lost error when no review is new with the state, body, head and comment count', async () => {
    for (const after of [
      [],
      [review({ state: 'COMMENTED' })],
      [review({ body: 'Another text.' })],
      [review({ commit: { oid: 'd'.repeat(40) } })],
      [review({ comments: { totalCount: 1 } })],
      [review({ author: { login: 'mona' } })],
    ]) {
      const { host } = recordingHost(lost('addPullRequestReview('), beforeAndAfter([], after));
      await expect(host.submitReview(input())).rejects.toThrow('context deadline exceeded');
    }
  });

  it('does not take an older review with the same body and head for this Submit', async () => {
    const old = review({ id: 'PRR_old' });
    const { host } = recordingHost(lost('addPullRequestReview('), () => [old]);
    await expect(host.submitReview(input())).rejects.toThrow('context deadline exceeded');
  });

  it('fails before it sends anything when the reviews before the Submit cannot be read', async () => {
    const { host, calls } = recordingHost((query) =>
      query.includes('reviews(') ? new Error('gh: connection reset') : null,
    );
    await expect(host.submitReview(input())).rejects.toThrow('connection reset');
    expect(calls.some((call) => call.query.includes('addPullRequestReview('))).toBe(false);
  });

  it('checks the pending review of this Submit by its id after a lost submitPullRequestReview', async () => {
    const replies = [{ threadId: 'PRRT_1', body: 'Agreed.' }];
    const published = recordingHost(lost('submitPullRequestReview'), undefined, 'COMMENTED');
    const id = await published.host.submitReview(input({ event: 'comment', replies }));
    expect(id).toEqual(expect.any(String));
    const check = published.calls.find((call) => call.query.includes('node(id:'))!;
    expect(check.variables).toEqual({ review: 'PRR_1' });
    expect(published.calls.filter((call) => call.query.includes('reviews('))).toHaveLength(1);
    expect(published.calls.some((call) => call.query.includes('deletePullRequestReview'))).toBe(
      false,
    );
    for (const state of ['PENDING', 'APPROVED']) {
      const unsent = recordingHost(lost('submitPullRequestReview'), undefined, state);
      await expect(unsent.host.submitReview(input({ event: 'comment', replies }))).rejects.toThrow(
        'context deadline exceeded',
      );
    }
  });

  it('rejects a clear refusal of GitHub without a check', async () => {
    const { host, calls } = recordingHost((query) =>
      query.includes('addPullRequestReview(')
        ? new GraphqlError('Path could not be resolved', null)
        : null,
    );
    await expect(host.submitReview(input())).rejects.toThrow('Path could not be resolved');
    expect(calls.filter((call) => isCheck(call.query))).toHaveLength(1);
  });

  it('says that the review may have been published when the check fails too', async () => {
    let reads = 0;
    const { host } = recordingHost((query) =>
      query.includes('addPullRequestReview(') || (query.includes('reviews(') && reads++ > 0)
        ? new Error('gh: connection reset')
        : null,
    );
    await expect(host.submitReview(input())).rejects.toThrow(
      'GitHub may have published the review. Look at the pull request on GitHub before you submit again.',
    );
  });

  describe('a lost answer when the pending review of replies is created', () => {
    const replies = [{ threadId: 'PRRT_1', body: 'Agreed.' }];
    const lostCreate = (query: string) =>
      query.includes('addPullRequestReview(') ? new Error('gh: context deadline exceeded') : null;
    const deletes = (calls: Array<{ query: string; variables: Record<string, string> }>) =>
      calls
        .filter((call) => call.query.includes('deletePullRequestReview'))
        .map((call) => call.variables.review);

    it('deletes the new pending review of this Submit, and rejects with the lost error', async () => {
      const { host, calls } = recordingHost(
        lostCreate,
        beforeAndAfter(
          [review({ id: 'PRR_old', state: 'COMMENTED' })],
          [review({ id: 'PRR_new', state: 'PENDING' })],
        ),
      );
      await expect(host.submitReview(input({ replies }))).rejects.toThrow(
        'context deadline exceeded',
      );
      expect(deletes(calls)).toEqual(['PRR_new']);
    });

    it('never deletes a pending review that was there before', async () => {
      const { host, calls } = recordingHost(lostCreate, () => [
        review({ id: 'PRR_old', state: 'PENDING' }),
      ]);
      await expect(host.submitReview(input({ replies }))).rejects.toThrow(
        'context deadline exceeded',
      );
      expect(deletes(calls)).toEqual([]);
    });

    it('says that GitHub may hold a pending review when the read after the lost answer fails', async () => {
      let reads = 0;
      const { host } = recordingHost(
        (query) =>
          lostCreate(query) ??
          (query.includes('reviews(') && reads++ > 0 ? new Error('reset') : null),
      );
      await expect(host.submitReview(input({ replies }))).rejects.toMatchObject({
        code: 'unavailable',
        message: PENDING_LEFT_TEXT,
      });
    });

    it('says so too when the delete of the new pending review fails', async () => {
      const { host } = recordingHost(
        (query) =>
          lostCreate(query) ??
          (query.includes('deletePullRequestReview') ? new Error('reset') : null),
        beforeAndAfter([], [review({ id: 'PRR_new', state: 'PENDING' })]),
      );
      await expect(host.submitReview(input({ replies }))).rejects.toMatchObject({
        code: 'unavailable',
        message: PENDING_LEFT_TEXT,
      });
    });

    it('fails before it sends anything when the reviews before cannot be read', async () => {
      const { host, calls } = recordingHost((query) =>
        query.includes('reviews(') ? new Error('gh: connection reset') : null,
      );
      await expect(host.submitReview(input({ replies }))).rejects.toThrow('connection reset');
      expect(calls.some((call) => call.query.includes('addPullRequestReview('))).toBe(false);
    });

    it('reads nothing more after a clear refusal of GitHub', async () => {
      const { host, calls } = recordingHost((query) =>
        query.includes('addPullRequestReview(')
          ? new GraphqlError('Path could not be resolved', null)
          : null,
      );
      await expect(host.submitReview(input({ replies }))).rejects.toThrow(
        'Path could not be resolved',
      );
      expect(calls.filter((call) => call.query.includes('reviews('))).toHaveLength(1);
      expect(deletes(calls)).toEqual([]);
    });
  });

  describe('a failed cleanup of the pending review of replies', () => {
    const replies = [{ threadId: 'PRRT_1', body: 'Agreed.' }];
    const failing =
      (...matches: string[]) =>
      (query: string) =>
        matches.some((match) => query.includes(match)) ? new Error('gh: connection reset') : null;

    it('says that GitHub may hold a pending review when a reply and the delete fail', async () => {
      const { host } = recordingHost(
        failing('addPullRequestReviewThreadReply', 'deletePullRequestReview'),
      );
      await expect(host.submitReview(input({ replies }))).rejects.toMatchObject({
        code: 'unavailable',
        message: PENDING_LEFT_TEXT,
      });
    });

    it('keeps the error of the reply when the delete works', async () => {
      const { host } = recordingHost(failing('addPullRequestReviewThreadReply'));
      await expect(host.submitReview(input({ replies }))).rejects.toThrow('connection reset');
    });

    it('says that GitHub may have published the review when the final answer, the check and the delete fail', async () => {
      let isSubmitted = false;
      const { host } = recordingHost((query) => {
        isSubmitted ||= query.includes('submitPullRequestReview');
        return isSubmitted ? new Error('gh: connection reset') : null;
      });
      await expect(host.submitReview(input({ replies }))).rejects.toMatchObject({
        code: 'unavailable',
        message: MAY_HAVE_PUBLISHED_TEXT,
      });
    });
  });
});
