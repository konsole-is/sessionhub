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
  draft: false,
  reviewRequested: false,
  ...patch,
});

describe('GithubHost.openPullRequests', () => {
  it('reads the open pull requests of several repositories in one request', async () => {
    const queries: string[] = [];
    const host = new GithubHost(async (query) => {
      queries.push(query);
      return {
        viewer: { login: 'Owner' },
        r0: {
          pullRequests: {
            nodes: [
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
            ],
          },
        },
        r1: null,
      };
    });
    const rows = await host.openPullRequests(['acme/widgets', 'acme/gone']);
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain('repository(owner: "acme", name: "widgets")');
    expect(queries[0]).toContain('repository(owner: "acme", name: "gone")');
    expect(rows.get('acme/widgets')).toEqual([
      row(7, { draft: true, reviewRequested: true }),
      row(8, { author: 'ghost' }),
    ]);
    expect(rows.get('acme/gone')).toEqual([]);
    expect(host.viewer()).toBe('Owner');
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
        r1: { pullRequests: { nodes: [node(3)] } },
      });
    });
    const rows = await host.openPullRequests(['acme/private', 'acme/widgets']);
    expect(rows.get('acme/private')).toEqual([]);
    expect(rows.get('acme/widgets')).toEqual([row(3)]);
  });

  it('rejects when GitHub gives no data', async () => {
    const host = new GithubHost(async () => {
      throw new Error('gh failed');
    });
    await expect(host.openPullRequests(['acme/widgets'])).rejects.toThrow('gh failed');
  });
});

describe('GithubHost.reviewRequested', () => {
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
    expect(await host.reviewRequested()).toEqual([row(4, { reviewRequested: true })]);
    expect(queries[0]).toContain('is:open is:pr review-requested:@me');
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
    expect(await host.reviewRequested()).toEqual([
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
    expect(await host.reviewRequested()).toHaveLength(10);
    expect(calls).toBe(10);
  });
});
