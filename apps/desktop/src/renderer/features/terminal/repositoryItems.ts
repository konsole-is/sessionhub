import type { Artifact, HostItem } from '@sessionhub/protocol';
import { repositoryId } from '../git/repositories.ts';
import { itemState, sourceSession, type ItemState } from '../git/git.ts';

export interface RepositoryItem {
  key: string;
  url: string;
  title: string;
  kind: 'pr' | 'issue';
  number: number | null;
  state: ItemState;
  source: string;
  repo: string;
  name: string;
  base: string | null | undefined;
  /** Null until the code host answers. */
  updatedAt: number | null;
  artifacts: Artifact[];
  pullRequestStatus?: HostItem['pullRequestStatus'];
  gitUrl: string | null;
  gitKey?: string;
}

export function isGitItemUrl(url: string) {
  return /\/(?:pull|issues|merge_requests)\/\d+\/?$/.test(url);
}

export function linkKey(url: string) {
  const parsed = URL.parse(url);
  return parsed?.hostname === 'github.com' &&
    /^\/[^/]+\/[^/]+\/(pull|issues)\/\d+\/?$/.test(parsed.pathname)
    ? parsed.origin + parsed.pathname.replace(/\/$/, '').toLowerCase() + parsed.search + parsed.hash
    : url;
}

function artifactKey(a: Artifact) {
  return a.url ? linkKey(a.url) : String(a.id);
}

export function repositoryRequestCount(artifacts: Artifact[], ids: number[]) {
  return new Set(artifacts.filter((a) => ids.includes(a.id)).map(artifactKey)).size;
}

function location(url: string) {
  const parsed = URL.parse(url);
  const match = parsed?.pathname.match(
    /^\/(.+?)\/(?:-\/)?(?:pull|issues|merge_requests)\/(\d+)(?:\/|$)/,
  );
  return {
    repo: match?.[1] ?? parsed?.host ?? 'Other links',
    number: match ? Number(match[2]) : null,
    host: parsed?.host ?? '',
  };
}

/** Keep artifact links usable before git.get returns and after a failed read. */
export function repositoryItems(
  items: HostItem[],
  artifacts: Artifact[],
  sessionId: string | null,
) {
  const byUrl = Map.groupBy(artifacts, artifactKey);

  const localLinks = new Map<string, string>();
  for (const [key, records] of byUrl) {
    const info = location(records[0]!.url ?? '');
    if (info.number)
      localLinks.set(info.host + '/' + info.repo.toLowerCase() + '#' + info.number, key);
  }
  const rows: RepositoryItem[] = items.map((item) => {
    const host = URL.parse(item.url)?.host;
    const repo = host ? host + '/' + item.repo.toLowerCase() : repositoryId(item);
    const identity = repo + '#' + item.number;
    const original = linkKey(item.url);
    const canonical = isGitItemUrl(item.url);
    const key =
      canonical || byUrl.has(original) ? original : (localLinks.get(identity) ?? original);
    const records = byUrl.get(key) ?? [];
    const artifact = records[0];
    const registration = sessionId !== null ? item.registration : undefined;
    const url = artifact?.url ?? (canonical ? item.url : (registration?.url ?? item.url));
    const label = registration && linkKey(registration.url) === linkKey(url) && registration.title;
    const cached =
      records.find((record) => record.pr)?.pr ??
      (sessionId !== null ? item.pullRequestStatus : null);
    byUrl.delete(key);

    return {
      key,
      gitKey: original,
      url,
      title: (key !== original && artifact?.title) || item.title || artifact?.title || label || url,
      kind: item.kind,
      number: item.number,
      state: item.pullRequest || item.issue ? itemState(item) : (cached?.state ?? 'unknown'),
      source: sessionId === null ? item.ownerSessionId : sourceSession(item, sessionId),
      repo,
      name: item.repo,
      base: item.pullRequest?.baseRefName ?? cached?.baseRefName,
      updatedAt: (item.pullRequest ?? item.issue)?.updatedAt ?? null,
      artifacts: records,
      pullRequestStatus: cached,
      gitUrl: item.url,
    };
  });
  for (const [key, group] of byUrl) {
    const artifact = group[0]!;
    const cached = group.find((record) => record.pr)?.pr;
    const url = artifact.url ?? '';
    const info = location(url);
    const repo = info.host + '/' + info.repo.toLowerCase();
    rows.push({
      key,
      url,
      title: artifact.title || url,
      kind: artifact.kind === 'pr' ? 'pr' : 'issue',
      number: info.number,
      state: cached?.state ?? 'unknown',
      source: artifact.sessionId,
      repo,
      name: info.repo,
      base: cached?.baseRefName,
      updatedAt: null,
      artifacts: group,
      pullRequestStatus: cached,
      gitUrl: null,
    });
  }
  const repos = Map.groupBy(rows, (row) => row.name.toLowerCase());
  for (const group of repos.values()) {
    if (group.some((row) => row.repo !== group[0]!.repo))
      for (const row of group) row.name = row.repo;
  }
  return rows;
}
