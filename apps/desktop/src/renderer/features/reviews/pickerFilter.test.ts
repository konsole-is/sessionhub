import { describe, expect, it } from 'vitest';
import type { ReviewCandidate } from '@sessionhub/protocol';
import { filterPullRequests, isLink, matchRepositories } from './pickerFilter.ts';

const repository = (slug: string) => ({
  slug,
  name: slug.split('/')[1]!,
  path: `/work/${slug}`,
});

describe('isLink', () => {
  it('takes a web address, with spaces around it, and no name or filter', () => {
    expect(isLink(' https://github.com/acme/api/pull/7')).toBe(true);
    expect(isLink('http://example.com')).toBe(true);
    expect(isLink('acme/api')).toBe(false);
    expect(isLink('fix https')).toBe(false);
    expect(isLink('')).toBe(false);
  });
});

describe('matchRepositories', () => {
  const list = ['acme/my-web', 'acme/api', 'other/web'].map(repository);
  const slugs = (query: string) => matchRepositories(list, query).map(({ slug }) => slug);

  it('keeps the order for an empty query', () => {
    expect(slugs('  ')).toEqual(['acme/my-web', 'acme/api', 'other/web']);
  });

  it('puts the best match first, as the launcher does', () => {
    expect(slugs('web')).toEqual(['other/web', 'acme/my-web']);
  });

  it('matches the slug too', () => {
    expect(slugs('other/')).toEqual(['other/web']);
    expect(slugs('zzz')).toEqual([]);
  });
});

describe('filterPullRequests', () => {
  const pullRequest = (number: number, patch: Partial<ReviewCandidate>): ReviewCandidate => ({
    slug: 'acme/api',
    number,
    url: '',
    title: 'A change',
    author: 'sam',
    headRefName: 'feat/change',
    baseRefName: 'main',
    state: 'open',
    reviewRequested: false,
    repoPath: '/work/api',
    ...patch,
  });
  const list = [
    pullRequest(12, { title: 'Renew the lease', author: 'kim' }),
    pullRequest(14, { title: 'Keep the Lease', headRefName: 'fix/paused-worker' }),
    pullRequest(3, { slug: 'other/lib' }),
  ];
  const numbers = (query: string) => filterPullRequests(list, query).map(({ number }) => number);

  it.each([
    ['', [12, 14, 3]],
    ['lease', [12, 14]],
    ['#14', [14]],
    ['kim', [12]],
    ['paused-worker', [14]],
    ['other/lib', [3]],
    ['lease sam', [14]],
    ['lease nobody', []],
  ])('finds by "%s"', (query, expected) => {
    expect(numbers(query)).toEqual(expected);
  });
});
