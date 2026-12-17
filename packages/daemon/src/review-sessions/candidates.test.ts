import { describe, expect, it } from 'vitest';
import type { RepositoryRow } from '@sessionhub/protocol';
import { FakeCodeHost } from '../../test/fake-code-host.ts';
import { HostUnavailableError, type HostPullRequestRow } from '../hosts/code-host.ts';
import { reviewCandidates } from './candidates.ts';

const repository = (path: string): RepositoryRow => ({
  name: path.split('/').at(-1)!,
  path,
  found: true,
});

const pr = (slug: string, number: number, reviewRequested = false): HostPullRequestRow => ({
  slug,
  number,
  url: `https://github.com/${slug}/pull/${number}`,
  title: `Change ${number}`,
  author: 'ada',
  headRefName: `feat/${number}`,
  baseRefName: 'main',
  draft: false,
  reviewRequested,
});

const origins: Record<string, string | null> = {
  '/code/widgets': 'git@github.com:acme/widgets.git',
  '/code/widgets-copy': 'https://github.com/acme/widgets.git',
  '/code/gadgets': 'https://github.com/Acme/Gadgets',
  '/code/internal': 'git@gitlab.example.com:acme/internal.git',
  '/code/scratch': null,
};
const originOf = async (path: string) => origins[path] ?? null;

describe('reviewCandidates', () => {
  it('lists the open pull requests of the local repositories on GitHub only', async () => {
    const host = new FakeCodeHost();
    host.open.set('acme/widgets', [pr('acme/widgets', 1), pr('acme/widgets', 2, true)]);
    const result = await reviewCandidates(
      host,
      [repository('/code/internal'), repository('/code/scratch'), repository('/code/widgets')],
      originOf,
    );
    expect(host.openReads).toEqual([['acme/widgets']]);
    expect(result).toEqual({
      repositories: [{ slug: 'acme/widgets', name: 'widgets', path: '/code/widgets' }],
      pullRequests: [
        { ...pr('acme/widgets', 1), repoPath: '/code/widgets' },
        { ...pr('acme/widgets', 2, true), repoPath: '/code/widgets' },
      ],
      error: null,
    });
  });

  it('gives a requested pull request of a repository without a clone no path', async () => {
    const host = new FakeCodeHost();
    host.requested = [pr('other/thing', 9, true)];
    const result = await reviewCandidates(host, [repository('/code/widgets')], originOf);
    expect(result.pullRequests).toEqual([{ ...pr('other/thing', 9, true), repoPath: null }]);
  });

  it('gives a requested pull request of a listed repository the path of its clone', async () => {
    const host = new FakeCodeHost();
    host.requested = [pr('acme/gadgets', 4, true)];
    const result = await reviewCandidates(host, [repository('/code/gadgets')], originOf);
    expect(result.pullRequests).toEqual([
      { ...pr('acme/gadgets', 4, true), repoPath: '/code/gadgets' },
    ]);
  });

  it('shows a pull request in both lists once, as requested', async () => {
    const host = new FakeCodeHost();
    host.open.set('acme/widgets', [pr('acme/widgets', 1)]);
    host.requested = [pr('acme/widgets', 1, true)];
    const result = await reviewCandidates(host, [repository('/code/widgets')], originOf);
    expect(result.pullRequests).toEqual([
      { ...pr('acme/widgets', 1, true), repoPath: '/code/widgets' },
    ]);
  });

  it('lists a repository with two clones once, at the first path', async () => {
    const host = new FakeCodeHost();
    host.open.set('acme/widgets', [pr('acme/widgets', 1)]);
    const result = await reviewCandidates(
      host,
      [repository('/code/widgets'), repository('/code/widgets-copy')],
      originOf,
    );
    expect(host.openReads).toEqual([['acme/widgets']]);
    expect(result.repositories).toEqual([
      { slug: 'acme/widgets', name: 'widgets', path: '/code/widgets' },
    ]);
    expect(result.pullRequests).toEqual([{ ...pr('acme/widgets', 1), repoPath: '/code/widgets' }]);
  });

  it('keeps the local rows when the search for requested reviews fails', async () => {
    const host = new FakeCodeHost();
    host.open.set('acme/widgets', [pr('acme/widgets', 1)]);
    host.requestedFail = new Error('search failed');
    const result = await reviewCandidates(host, [repository('/code/widgets')], originOf);
    expect(result.error).toBe('search failed');
    expect(result.pullRequests).toEqual([{ ...pr('acme/widgets', 1), repoPath: '/code/widgets' }]);
    expect(result.repositories).toHaveLength(1);
  });

  it('keeps the requested rows when the read of the local repositories fails', async () => {
    const host = new FakeCodeHost();
    host.openFail = new Error('read failed');
    host.requested = [pr('other/thing', 9, true)];
    const result = await reviewCandidates(host, [repository('/code/widgets')], originOf);
    expect(result.error).toBe('read failed');
    expect(result.repositories).toEqual([
      { slug: 'acme/widgets', name: 'widgets', path: '/code/widgets' },
    ]);
    expect(result.pullRequests).toEqual([{ ...pr('other/thing', 9, true), repoPath: null }]);
  });

  it('gives one message when both reads fail for the same reason', async () => {
    const host = new FakeCodeHost();
    const offline = new HostUnavailableError('gh is not logged in to GitHub. Run: gh auth login');
    host.openFail = offline;
    host.requestedFail = offline;
    const result = await reviewCandidates(host, [repository('/code/widgets')], originOf);
    expect(result.error).toBe('gh is not logged in to GitHub. Run: gh auth login');
    expect(result.pullRequests).toEqual([]);
  });

  it('files the pull requests of a renamed repository under its current name', async () => {
    const host = new FakeCodeHost();
    host.renamed.set('acme/old-widgets', 'acme/widgets');
    host.open.set('acme/widgets', [pr('acme/widgets', 1)]);
    host.requested = [pr('acme/widgets', 1, true), pr('acme/widgets', 2, true)];
    const result = await reviewCandidates(
      host,
      [repository('/code/old-widgets')],
      async () => 'git@github.com:acme/old-widgets.git',
    );
    expect(result.repositories).toEqual([
      { slug: 'acme/widgets', name: 'old-widgets', path: '/code/old-widgets' },
    ]);
    expect(result.pullRequests).toEqual([
      { ...pr('acme/widgets', 1, true), repoPath: '/code/old-widgets' },
      { ...pr('acme/widgets', 2, true), repoPath: '/code/old-widgets' },
    ]);
  });

  it('reads at most 16 origins at a time', async () => {
    let active = 0;
    let most = 0;
    const slowOrigin = async () => {
      most = Math.max(most, ++active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active--;
      return null;
    };
    const many = Array.from({ length: 40 }, (_, index) => repository(`/code/r${index}`));
    await reviewCandidates(new FakeCodeHost(), many, slowOrigin);
    expect(most).toBe(16);
  });
});
