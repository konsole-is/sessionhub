import type { CodeHost, ItemRef, PullRequestRef, RepoRef } from './code-host.ts';

/** The code hosts that the daemon can reach, by id. */
export class HostRegistry {
  private readonly hosts: Map<string, CodeHost>;

  constructor(hosts: CodeHost[]) {
    this.hosts = new Map(hosts.map((host) => [host.id, host]));
  }

  /** The host of an id, a pull request or a repository, or null when the daemon cannot reach it. */
  get(of: string | PullRequestRef | RepoRef): CodeHost | null {
    return this.hosts.get(typeof of === 'string' ? of : of.host) ?? null;
  }

  /** Reads a link to a pull request of a reachable host, or null for another link. */
  parseUrl(url: string): PullRequestRef | null {
    for (const host of this.hosts.values()) {
      const ref = host.parseUrl(url);
      if (ref) return ref;
    }
    return null;
  }

  /** Reads a link to a pull request or an issue of a reachable host, or null for another link. */
  parseItemUrl(url: string): ItemRef | null {
    for (const host of this.hosts.values()) {
      const ref = host.parseItemUrl(url);
      if (ref) return ref;
    }
    return null;
  }

  /** The repository of a URL that git can fetch from safely, on a reachable host, or null. */
  matchFetchUrl(remoteUrl: string): RepoRef | null {
    for (const host of this.hosts.values()) {
      const repo = host.matchFetchUrl(remoteUrl);
      if (repo) return repo;
    }
    return null;
  }

  /** Every reachable host. */
  all(): CodeHost[] {
    return [...this.hosts.values()];
  }

  /** The repository of a git remote URL of a reachable host, or null. */
  matchRemote(remoteUrl: string | null): RepoRef | null {
    for (const host of this.hosts.values()) {
      const repo = host.matchRemote(remoteUrl);
      if (repo) return repo;
    }
    return null;
  }
}
