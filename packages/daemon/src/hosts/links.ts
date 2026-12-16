import type { HostLinks, ItemRef, PullRequestRef, RepoRef } from './code-host.ts';
import { githubLinks } from './github/links.ts';

/** The links and remotes of every code host that sessionhub knows. */
export const hostLinks: readonly HostLinks[] = [githubLinks];

/** Reads a link to a pull request of any known host, or null for another link. */
export function parsePullRequestUrl(url: string): PullRequestRef | null {
  for (const host of hostLinks) {
    const ref = host.parseUrl(url);
    if (ref) return ref;
  }
  return null;
}

/** Reads a link to a pull request or an issue of any known host, or null for another link. */
export function parseItemLink(url: string): ItemRef | null {
  for (const host of hostLinks) {
    const ref = host.parseItemUrl(url);
    if (ref) return ref;
  }
  return null;
}

/** Whether `text` is exactly a link to a pull request of a known host, with nothing after it. */
export function isBarePullRequestUrl(text: string): boolean {
  return hostLinks.some((host) => new RegExp(`^${host.pullRequestLink.source}$`).test(text));
}

/** The links to pull requests of any known host in `text`, in the order of the text. */
export function pullRequestUrlsIn(text: string): string[] {
  return hostLinks
    .flatMap((host) => [...text.matchAll(new RegExp(host.pullRequestLink.source, 'g'))])
    .sort((a, b) => a.index - b.index)
    .map((match) => match[0]);
}

/** The repository of a git remote URL of any known host, or null. */
export function matchRemote(remoteUrl: string | null): RepoRef | null {
  for (const host of hostLinks) {
    const repo = host.matchRemote(remoteUrl);
    if (repo) return repo;
  }
  return null;
}

/** The repository of a remote URL that git can fetch from safely, of any known host, or null. */
export function matchFetchUrl(remoteUrl: string): RepoRef | null {
  for (const host of hostLinks) {
    const repo = host.matchFetchUrl(remoteUrl);
    if (repo) return repo;
  }
  return null;
}

/** The same key for two repositories that are one repository. */
export const repoKey = (repo: RepoRef) => `${repo.host}:${repo.slug}`;
