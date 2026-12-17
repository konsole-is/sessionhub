import type { RepositoryRow, ReviewCandidate, ReviewCandidates } from '@sessionhub/protocol';
import type { CodeHost } from '../hosts/code-host.ts';

/**
 * The pull requests that the owner can review on `host`: the open ones of each repository
 * of `repositories` whose `origin` is on that host, and the ones in any repository that ask
 * the owner for a review. A repository with two clones counts once, at its first path. A
 * pull request in both lists appears once, as requested. A pull request of a repository
 * without a clone has `repoPath` null. When a read of the host fails, `error` holds its
 * message and the lists hold what the other read gave.
 */
export async function reviewCandidates(
  host: CodeHost,
  repositories: RepositoryRow[],
  originOf: (path: string) => Promise<string | null>,
): Promise<ReviewCandidates> {
  const slugs = await Promise.all(
    repositories.map(async (row) => {
      const origin = await originOf(row.path);
      return origin === null ? null : (host.matchFetchUrl(origin)?.slug ?? null);
    }),
  );
  const local = new Map<string, RepositoryRow>();
  repositories.forEach((row, index) => {
    const slug = slugs[index];
    if (slug && !local.has(slug)) local.set(slug, row);
  });
  const [open, requested] = await Promise.allSettled([
    host.openPullRequests([...local.keys()]),
    host.reviewRequested(),
  ]);
  const pullRequests = new Map<string, ReviewCandidate>();
  const add = (row: Omit<ReviewCandidate, 'repoPath'>) => {
    const key = `${row.slug}#${row.number}`;
    const known = pullRequests.get(key);
    if (known) known.reviewRequested ||= row.reviewRequested;
    else pullRequests.set(key, { ...row, repoPath: local.get(row.slug)?.path ?? null });
  };
  if (open.status === 'fulfilled') for (const rows of open.value.values()) rows.forEach(add);
  if (requested.status === 'fulfilled') requested.value.forEach(add);
  const errors = new Set(
    [open, requested].flatMap((read) =>
      read.status === 'rejected' ? [(read.reason as Error).message] : [],
    ),
  );
  return {
    repositories: [...local].map(([slug, row]) => ({ slug, name: row.name, path: row.path })),
    pullRequests: [...pullRequests.values()],
    error: errors.size > 0 ? [...errors].join('; ') : null,
  };
}
