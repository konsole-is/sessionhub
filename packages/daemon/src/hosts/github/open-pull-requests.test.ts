import { describe, expect, it } from 'vitest';
import { GithubHost } from './github-host.ts';
import { GraphqlError } from './pull-requests.ts';

const node = (number: number, patch: Record<string, unknown> = {}) => ({
  number,
  url: `https://github.com/acme/widgets/pull/${number}`,
  title: `Change ${number}`,
  author: { login: 'ada' },
  headRefName: `feat/${number}`,
  baseRefName: 'main',
  isDraft: false,
  reviewRequests: { nodes: [] },
  ...patch,
});

const row = (number: number, patch: Record<string, unknown> = {}) => ({
  slug: 'acme/widgets',
  number,
  url: `https://github.com/acme/widgets/pull/${number}`,
  title: `Change ${number}`,
  author: 'ada',
  headRefName: `feat/${number}`,
  baseRefName: 'main',
  state: 'open',
  reviewRequested: false,
  ...patch,
});

/** A repository of the answer, with its current name and its open pull requests. */
const repo = (nameWithOwner: string, nodes: unknown[]) => ({
  nameWithOwner,
  pullRequests: { nodes },
});

/** The answer to a query, with each repository that it asks for found, and no pull request. */
const emptyAnswer = (query: string) =>
  Object.fromEntries(
    [...query.matchAll(/(r\d+): repository\(owner: "(.*?)", name: "(.*?)"\)/g)].map((m) => [
      m[1],
      repo(`${m[2]}/${m[3]}`, []),
    ]),
  );

describe('GithubHost.openPullRequests', () => {
  it('reads the open pull requests of several repositories in one request', async () => {
    const queries: string[] = [];
    const host = new GithubHost(async (query) => {
      queries.push(query);
      return {
        viewer: { login: 'Owner' },
        r0: repo('acme/widgets', [
          node(7, {
            isDraft: true,
            reviewRequests: {
              nodes: [
                { requestedReviewer: { login: 'someone' } },
                { requestedReviewer: { login: 'owner' } },
              ],
            },
          }),
          node(8, { author: null, reviewRequests: { nodes: [{ requestedReviewer: {} }] } }),
        ]),
        r1: null,
      };
    });
    const read = await host.openPullRequests(['acme/widgets', 'acme/gone']);
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain('repository(owner: "acme", name: "widgets")');
    expect(queries[0]).toContain('repository(owner: "acme", name: "gone")');
    expect(queries[0]).toContain('pullRequests(states: OPEN, first: 100,');
    expect(read.get('acme/widgets')).toEqual({
      slug: 'acme/widgets',
      pullRequests: [
        row(7, { state: 'draft', reviewRequested: true }),
        row(8, { author: 'ghost' }),
      ],
    });
    expect(read.has('acme/gone')).toBe(false);
    expect(host.viewer()).toBe('Owner');
  });

  it('gives the rows of a renamed repository its current name', async () => {
    const host = new GithubHost(async () => ({
      viewer: { login: 'owner' },
      r0: repo('Acme/Widgets', [node(3), node(4, { author: { login: 'Owner' } })]),
    }));
    const read = await host.openPullRequests(['acme/old-widgets']);
    expect(read.get('acme/old-widgets')).toEqual({
      slug: 'acme/widgets',
      pullRequests: [row(3), row(4, { author: 'Owner', isOwn: true })],
    });
  });

  it('asks for at most 25 repositories per query', async () => {
    const queries: string[] = [];
    const host = new GithubHost(async (query) => {
      queries.push(query);
      return { viewer: { login: 'owner' }, ...emptyAnswer(query) };
    });
    const slugs = Array.from({ length: 30 }, (_, index) => `acme/repo${index}`);
    const read = await host.openPullRequests(slugs);
    expect(queries.map((query) => query.match(/repository\(/g)?.length)).toEqual([25, 5]);
    expect([...read.keys()]).toEqual(slugs);
  });

  it('keeps the other batches when one batch fails', async () => {
    let calls = 0;
    const host = new GithubHost(async (query) => {
      if (calls++ === 0) throw new Error('gh failed');
      return { viewer: { login: 'owner' }, ...emptyAnswer(query) };
    });
    const slugs = Array.from({ length: 30 }, (_, index) => `acme/repo${index}`);
    const read = await host.openPullRequests(slugs);
    expect([...read.keys()]).toEqual(slugs.slice(25));
  });

  it('asks nothing for no repositories', async () => {
    const host = new GithubHost(async () => {
      throw new Error('no query expected');
    });
    expect((await host.openPullRequests([])).size).toBe(0);
  });

  it('keeps the repositories that GitHub read when it fails another', async () => {
    const host = new GithubHost(async () => {
      throw new GraphqlError('Could not resolve to a Repository', {
        viewer: { login: 'owner' },
        r0: null,
        r1: repo('acme/widgets', [node(3)]),
      });
    });
    const read = await host.openPullRequests(['acme/private', 'acme/widgets']);
    expect(read.has('acme/private')).toBe(false);
    expect(read.get('acme/widgets')?.pullRequests).toEqual([row(3)]);
  });

  it('rejects when every batch fails', async () => {
    const host = new GithubHost(async () => {
      throw new Error('gh failed');
    });
    const slugs = Array.from({ length: 30 }, (_, index) => `acme/repo${index}`);
    await expect(host.openPullRequests(slugs)).rejects.toThrow('gh failed');
  });
});

describe('GithubHost.reviewRequested', () => {
  it('keeps the rows that GitHub gives when it withholds others, with its message', async () => {
    const host = new GithubHost(async () => {
      throw new GraphqlError(
        'Resource protected by organization SAML enforcement.',
        {
          search: { nodes: [{ ...node(4), repository: { nameWithOwner: 'acme/widgets' } }, null] },
        },
        ['FORBIDDEN'],
      );
    });
    expect(await host.reviewRequested()).toEqual({
      rows: [row(4, { reviewRequested: true })],
      incomplete: 'Resource protected by organization SAML enforcement.',
    });
  });

  it('rejects when GitHub gives no data', async () => {
    const host = new GithubHost(async () => {
      throw new GraphqlError('Something went wrong', null, []);
    });
    await expect(host.reviewRequested()).rejects.toThrow('Something went wrong');
  });

  it('searches the open pull requests that ask the owner for a review', async () => {
    const queries: string[] = [];
    const host = new GithubHost(async (query) => {
      queries.push(query);
      return {
        search: {
          nodes: [{ ...node(4), repository: { nameWithOwner: 'Acme/Widgets' } }, {}],
        },
      };
    });
    expect(await host.reviewRequested()).toEqual({
      rows: [row(4, { reviewRequested: true })],
      incomplete: null,
    });
    expect(queries[0]).toContain('is:open is:pr review-requested:@me');
    expect(queries[0]).toContain('first: 50');
  });

  it('reads every page of the search', async () => {
    const queries: string[] = [];
    const repository = { nameWithOwner: 'acme/widgets' };
    const host = new GithubHost(async (query) => {
      queries.push(query);
      return queries.length === 1
        ? {
            search: {
              nodes: [{ ...node(4), repository }],
              pageInfo: { hasNextPage: true, endCursor: 'page2' },
            },
          }
        : {
            search: {
              nodes: [{ ...node(5), repository }],
              pageInfo: { hasNextPage: false, endCursor: 'end' },
            },
          };
    });
    expect((await host.reviewRequested()).rows).toEqual([
      row(4, { reviewRequested: true }),
      row(5, { reviewRequested: true }),
    ]);
    expect(queries).toHaveLength(2);
    expect(queries[0]).not.toContain('after:');
    expect(queries[1]).toContain('after: "page2"');
  });

  it('stops after ten pages', async () => {
    let calls = 0;
    const host = new GithubHost(async () => {
      calls += 1;
      return {
        search: {
          nodes: [{ ...node(calls), repository: { nameWithOwner: 'acme/widgets' } }],
          pageInfo: { hasNextPage: true, endCursor: `page${calls + 1}` },
        },
      };
    });
    expect((await host.reviewRequested()).rows).toHaveLength(10);
    expect(calls).toBe(10);
  });
});

describe('GithubHost.currentSlugs', () => {
  it('gives the current name of each repository, in lower case, and leaves out a missing one', async () => {
    const queries: string[] = [];
    const host = new GithubHost(async (query) => {
      queries.push(query);
      throw new GraphqlError(
        'Could not resolve to a Repository.',
        { r0: { nameWithOwner: 'Acme/Widgets' }, r1: null },
        ['NOT_FOUND'],
      );
    });
    expect(await host.currentSlugs(['acme/old-widgets', 'acme/gone'])).toEqual(
      new Map([['acme/old-widgets', 'acme/widgets']]),
    );
    expect(queries).toHaveLength(1);
    expect(queries[0]).not.toContain('pullRequests');
  });

  it('asks for at most 100 repositories per query, and rejects when a query fails', async () => {
    let calls = 0;
    const host = new GithubHost(async () => {
      if (calls++ === 1) throw new Error('gh failed');
      return {};
    });
    const slugs = Array.from({ length: 101 }, (_, index) => `acme/repo${index}`);
    await expect(host.currentSlugs(slugs)).rejects.toThrow('gh failed');
    expect(calls).toBe(2);
  });
});
