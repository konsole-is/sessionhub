import { describe, expect, it } from 'vitest';
import { queryKey } from '../code-host.ts';
import { findPullRequests } from './find-pull-requests.ts';

describe('findPullRequests', () => {
  it('asks for every branch in one query and maps the states', async () => {
    const queries: string[] = [];
    const graphql = async (query: string) => {
      queries.push(query);
      return {
        r0: {
          b0: {
            nodes: [
              {
                url: 'https://github.com/acme/widgets/pull/7',
                number: 7,
                state: 'OPEN',
                isDraft: true,
                headRefOid: 'c7',
                headRepositoryOwner: { login: 'Acme' },
              },
            ],
          },
          b1: { nodes: [] },
        },
        r1: null,
      };
    };
    const a = { slug: 'acme/widgets', branch: 'feat/a' };
    const b = { slug: 'acme/widgets', branch: 'feat/"b"' };
    const c = { slug: 'acme/gone', branch: 'feat/c' };
    const found = await findPullRequests(graphql, [a, b, c]);
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain('headRefName: "feat/\\"b\\""');
    expect(found.get(queryKey(a))).toEqual([
      {
        url: 'https://github.com/acme/widgets/pull/7',
        number: 7,
        state: 'draft',
        headRefOid: 'c7',
        headOwner: 'acme',
      },
    ]);
    expect(found.get(queryKey(b))).toEqual([]);
    expect(found.get(queryKey(c))).toEqual([]);
  });

  it('asks nothing for no branches', async () => {
    const found = await findPullRequests(async () => {
      throw new Error('no query expected');
    }, []);
    expect(found.size).toBe(0);
  });
});
