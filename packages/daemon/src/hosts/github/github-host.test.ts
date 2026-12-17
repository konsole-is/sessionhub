import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { issueNode, prNode } from '../../../test/github-answers.ts';
import { HostUnavailableError, RateLimitError, type ItemRef } from '../code-host.ts';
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
  writeFileSync(
    join(bin, 'gh'),
    `#!/bin/sh\nif [ "$2" = rate_limit ]; then echo '{"resources":{"graphql":{"remaining":0,"reset":1900000000}}}'; exit 0; fi\ncat '${join(bin, 'out')}'\ncat '${join(bin, 'err')}' >&2\nexit ${output.status}\n`,
  );
  chmodSync(join(bin, 'gh'), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    return await body();
  } finally {
    process.env.PATH = path;
  }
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

describe('GithubHost.checkLog', () => {
  /** Puts a gh first on PATH that prints its arguments, or fails with `status`. */
  async function withEchoGh<T>(status: number, body: () => Promise<T>): Promise<T> {
    const bin = mkdtempSync(join(tmpdir(), 'sessionhub-gh-'));
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho "gh $*"\necho "end of log"\nexit ${status}\n`);
    chmodSync(join(bin, 'gh'), 0o755);
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    try {
      return await body();
    } finally {
      process.env.PATH = path;
    }
  }

  it('gives the log of the Actions job that the log id names', async () => {
    const log = await withEchoGh(0, () => new GithubHost().checkLog('acme/widgets', '4711'));
    expect(log).toBe('gh api repos/acme/widgets/actions/jobs/4711/logs\nend of log\n');
  });

  it('rejects when gh cannot download the log', async () => {
    await expect(
      withEchoGh(1, () => new GithubHost().checkLog('acme/widgets', '4711')),
    ).rejects.toThrow();
  });
});

describe('GithubHost.pullRequestForReview', () => {
  const answer = (patch: Record<string, unknown> = {}) => ({
    repository: {
      pullRequest: {
        url: 'https://github.com/acme/widgets/pull/7',
        title: 'Faster export',
        state: 'OPEN',
        isDraft: false,
        baseRefName: 'main',
        headRefName: 'faster-export',
        viewerDidAuthor: false,
        author: { login: 'mona' },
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
      headRefName: 'faster-export',
      state: 'open',
      viewerIsAuthor: true,
    });
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain('repository(owner: "acme", name: "widgets")');
    expect(queries[0]).toContain('pullRequest(number: 7)');
    expect(queries[0]).not.toMatch(/^mutation/);
  });

  it('gives the state of a draft, a merged and a closed pull request', async () => {
    const state = async (patch: Record<string, unknown>) =>
      (await new GithubHost(async () => answer(patch)).pullRequestForReview('acme/widgets', 7))!
        .state;
    expect(await state({ isDraft: true })).toBe('draft');
    expect(await state({ state: 'MERGED' })).toBe('merged');
    expect(await state({ state: 'CLOSED' })).toBe('closed');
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
