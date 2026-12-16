import type { HostLinks, ItemRef, RepoRef } from '../code-host.ts';
import { PULL_REQUEST_URL, parsePullRequestUrl } from './pull-requests.ts';

/** An HTTPS or SSH URL of a repository on github.com. */
const GITHUB_FETCH_URL =
  /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com(?::22)?\/)[\w.-]+\/[\w.-]+?(?:\.git)?\/?$/;

/** `owner/repo` of a GitHub remote URL, for SSH and HTTPS remotes. */
export function githubSlug(url: string | null): string | null {
  if (!url) return null;
  const match = url.match(/(?:^|@|\/\/)github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/);
  return match ? `${match[1]}/${match[2]}`.toLowerCase() : null;
}

const repo = (slug: string | null): RepoRef | null => (slug ? { host: 'github', slug } : null);

const ISSUE_URL = /https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/issues\/(\d+)/;

/** Reads a link to a pull request or an issue on github.com, or null for another link. */
function parseItemUrl(url: string): ItemRef | null {
  const pr = parsePullRequestUrl(url);
  if (pr) return { ...pr, kind: 'pr' };
  const match = url.match(new RegExp(`^${ISSUE_URL.source}(?:[/?#]|$)`));
  const number = Number(match?.[3]);
  if (!match || number < 1 || number > 2 ** 31 - 1) return null;
  return { host: 'github', owner: match[1]!, repo: match[2]!, number, kind: 'issue' };
}

export const githubLinks: HostLinks = {
  id: 'github',
  displayName: 'GitHub',
  pullRequestLink: PULL_REQUEST_URL,
  issueLink: ISSUE_URL,
  parseUrl: parsePullRequestUrl,
  parseItemUrl,
  matchRemote: (remoteUrl) => repo(githubSlug(remoteUrl)),
  matchFetchUrl: (remoteUrl) =>
    GITHUB_FETCH_URL.test(remoteUrl) ? repo(githubSlug(remoteUrl)) : null,
};
