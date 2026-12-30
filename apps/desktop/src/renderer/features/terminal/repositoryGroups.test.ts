import { describe, expect, it } from 'vitest';
import { session } from '../../test/fixtures.ts';
import type { ItemState } from '../git/git.ts';
import {
  groupRepositories,
  matchesQuery,
  pastCount,
  quietRepositories,
} from './repositoryGroups.ts';
import type { RepositoryItem } from './repositoryItems.ts';

const item = (
  name: string,
  number: number,
  state: ItemState,
  patch: Partial<RepositoryItem> = {},
): RepositoryItem => ({
  key: name + number,
  url: '',
  title: 'Change ' + number,
  kind: 'pr',
  number,
  state,
  source: 's1',
  repo: 'github.com/' + name,
  name,
  base: 'main',
  updatedAt: null,
  artifacts: [],
  gitUrl: null,
  ...patch,
});

describe('groupRepositories', () => {
  it('puts repositories with open work first, and sorts by name', () => {
    const rows = [
      item('acme/alpha', 1, 'merged'),
      item('acme/web', 2, 'open'),
      item('acme/docs', 3, 'draft'),
    ];
    expect(groupRepositories(rows).map((group) => group.name)).toEqual(['docs', 'web', 'alpha']);
  });

  it('parts open work from merged and closed items, with the highest number first', () => {
    const states: ItemState[] = [
      'open',
      'draft',
      'unknown',
      'merged',
      'closed',
      'completed',
      'not_planned',
    ];
    const [group] = groupRepositories(states.map((state, i) => item('acme/web', i + 1, state)));
    expect(group!.open.map((row) => row.number)).toEqual([3, 2, 1]);
    expect(group!.past.map((row) => row.number)).toEqual([7, 6, 5, 4]);
  });

  it('starts the finished items with the latest update, and the open ones with the highest number', () => {
    const [group] = groupRepositories([
      item('acme/web', 1, 'merged', { updatedAt: 9 }),
      item('acme/web', 2, 'merged', { updatedAt: 5 }),
      item('acme/web', 3, 'closed'),
      item('acme/web', 4, 'open', { updatedAt: 9 }),
      item('acme/web', 5, 'open', { updatedAt: 5 }),
    ]);
    expect(group!.past.map((row) => row.number)).toEqual([1, 2, 3]);
    expect(group!.open.map((row) => row.number)).toEqual([5, 4]);
  });

  it('shows the owner when two repositories share a name', () => {
    const rows = [
      item('acme/web', 1, 'open'),
      item('other/Web', 1, 'open'),
      item('acme/docs', 1, 'open'),
    ];
    expect(groupRepositories(rows).map((group) => group.name)).toEqual([
      'acme/web',
      'docs',
      'other/Web',
    ]);
  });

  it('names the base branch only when all pull requests share it', () => {
    const base = (...bases: (string | undefined)[]) =>
      groupRepositories(bases.map((base, i) => item('acme/web', i, 'open', { base })))[0]!.base;
    expect(base('main', undefined, 'main')).toBe('main');
    expect(base('main', 'release')).toBeNull();
    expect(base(undefined)).toBeNull();
  });
});

describe('matchesQuery', () => {
  const row = item('acme/web', 12, 'open', { title: 'Retry the export' });
  it.each(['RETRY', '#12', 'web', 'acme/web', 'nightly', 'export web', 'retry  12'])(
    'finds an item by %j',
    (query) => {
      expect(matchesQuery(row, query, 'Nightly job')).toBe(true);
    },
  );

  it('needs every word', () => {
    expect(matchesQuery(row, 'export docs', undefined)).toBe(false);
  });
});

describe('pastCount', () => {
  it.each([
    [['merged', 'merged'], '2 merged'],
    [['closed', 'completed'], '2 closed'],
    [['merged', 'closed'], '2 done'],
  ] as [ItemState[], string][])('counts %j as %j', (states, text) => {
    const items = states.map((state, i) => item('acme/web', i, state));
    expect(pastCount(items, 'done')).toBe(text);
  });
});

describe('quietRepositories', () => {
  const web = { name: 'web', path: '/work/web' };

  it('leaves out a checkout whose repository has an item', () => {
    const docs = { name: 'docs', path: '/work/docs' };
    expect(quietRepositories([web, docs], [item('acme/Web', 1, 'merged')], [])).toEqual([
      { label: 'docs', path: '/work/docs' },
    ]);
  });

  it('tells checkouts of the same name apart by the session that owns the item', () => {
    const other = { name: 'web', path: '/work/other/web' };
    const owner = session({ repository: { ...web, worktree: 'fix' } });
    expect(quietRepositories([web, other], [item('acme/web', 1, 'open')], [owner])).toEqual([
      { label: other.path, path: other.path },
    ]);
  });

  it('leaves out a checkout with another folder name when its session owns an item', () => {
    const clone = { name: 'frontend', path: '/work/frontend' };
    const owner = session({ repository: { ...clone, worktree: null } });
    expect(quietRepositories([clone], [item('acme/web', 1, 'open')], [owner])).toEqual([]);
  });

  it('leaves out a checkout with an item of its name that a session elsewhere owns', () => {
    const owner = session({ repository: { name: 'docs', path: '/work/docs', worktree: null } });
    expect(quietRepositories([web], [item('acme/web', 1, 'open')], [owner])).toEqual([]);
  });
});
