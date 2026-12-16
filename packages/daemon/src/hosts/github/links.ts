import type { HostLinks, RepoRef } from '../code-host.ts';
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

export const githubLinks: HostLinks = {
  id: 'github',
  displayName: 'GitHub',
  pullRequestLink: PULL_REQUEST_URL,
  issueLink: /https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/issues\/(\d+)/,
  parseUrl: parsePullRequestUrl,
  matchRemote: (remoteUrl) => repo(githubSlug(remoteUrl)),
  matchFetchUrl: (remoteUrl) =>
    GITHUB_FETCH_URL.test(remoteUrl) ? repo(githubSlug(remoteUrl)) : null,
};
