import type { RepositoryRow, ReviewCandidate } from '@sessionhub/protocol';
import type { CodeHost, HostPullRequestRow, RepoRef } from '../hosts/code-host.ts';
import type { HostRegistry } from '../hosts/registry.ts';
import { limiter, SCAN_CONCURRENCY } from '../launcher/launcher.ts';

/** The main checkout `path` of a repository on a code host, under the name that `origin` has. */
export interface Clone extends RepoRef {
  name: string;
  path: string;
}

/**
 * The clones among `repositories` whose `origin` is on a host of `hosts`, in the same order. A
 * repository with two clones counts once, at its first path.
 */
export async function localClones(
  hosts: HostRegistry,
  repositories: RepositoryRow[],
  originOf: (path: string) => Promise<string | null>,
): Promise<Clone[]> {
  const limited = limiter(SCAN_CONCURRENCY);
  const origins = await Promise.all(repositories.map(({ path }) => limited(() => originOf(path))));
  const clones = new Map<string, Clone>();
  repositories.forEach(({ name, path }, index) => {
    const origin = origins[index];
    const repo = origin && hosts.matchFetchUrl(origin);
    if (!repo) return;
    const key = `${repo.host}:${repo.slug}`;
    if (!clones.has(key)) clones.set(key, { ...repo, name, path });
  });
  return [...clones.values()];
}

/**
 * The pull requests `rows` of `host`, each with the path of the clone of its repository, or null
 * when no clone has it. It finds the clone of a renamed repository too, and reads the host for
 * that only when a row has no clone under its own name. Rejects when that read fails.
 */
export async function withClones(
  host: CodeHost,
  rows: HostPullRequestRow[],
  clones: Clone[],
): Promise<ReviewCandidate[]> {
  const onHost = clones.filter((clone) => clone.host === host.id);
  const paths = new Map(onHost.map(({ slug, path }) => [slug, path]));
  if (onHost.length > 0 && rows.some(({ slug }) => !paths.has(slug))) {
    const current = await host.currentSlugs([...paths.keys()]);
    for (const { slug, path } of onHost) {
      const name = current.get(slug);
      if (name && !paths.has(name)) paths.set(name, path);
    }
  }
  return rows.map((row) => ({ ...row, repoPath: paths.get(row.slug) ?? null }));
}
