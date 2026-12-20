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
  artifact: Artifact | undefined;
  tracked: boolean;
}

function location(url: string) {
  const parsed = URL.parse(url);
  const match = parsed?.pathname.match(
    /^\/(.+?)\/(?:-\/)?(?:pull|issues|merge_requests)\/(\d+)\/?$/,
  );
  return {
    repo: match?.[1] ?? parsed?.host ?? 'Other links',
    number: match ? Number(match[2]) : null,
    host: parsed?.host ?? '',
  };
}

/** Keep artifact links usable before git.get returns and after a failed read. */
export function repositoryItems(items: HostItem[], artifacts: Artifact[], sessionId: string) {
  const byUrl = new Map(artifacts.map((a) => [a.url, a]));

  const rows: RepositoryItem[] = items.map((item) => {
    const host = URL.parse(item.url)?.host;
    const repo = host ? host + '/' + item.repo : repositoryId(item);
    const artifact = byUrl.get(item.url);

    return {
      key: item.url,
      url: item.url,
      title: item.title || artifact?.title || item.url,
      kind: item.kind,
      number: item.number,
      state: item.pullRequest || item.issue ? itemState(item) : (artifact?.pr?.state ?? 'unknown'),
      source: sourceSession(item, sessionId),
      repo,
      name: item.repo,
      base: item.pullRequest?.baseRefName ?? artifact?.pr?.baseRefName,
      artifact,
      tracked: true,
    };
  });
  const urls = new Set(items.map((item) => item.url));
  for (const artifact of artifacts) {
    if (artifact.url && urls.has(artifact.url)) continue;
    const url = artifact.url ?? '';
    const info = location(url);
    const repo = info.host + '/' + info.repo;
    rows.push({
      key: url || String(artifact.id),
      url,
      title: artifact.title || url,
      kind: artifact.kind === 'pr' ? 'pr' : 'issue',
      number: info.number,
      state: artifact.pr?.state ?? 'unknown',
      source: sessionId,
      repo,
      name: info.repo,
      base: artifact.pr?.baseRefName,
      artifact,
      tracked: false,
    });
  }
  const repos = Map.groupBy(rows, (row) => row.name);
  for (const group of repos.values()) {
    if (group.some((row) => row.repo !== group[0]!.repo))
      for (const row of group) row.name = row.repo;
  }
  return rows;
}
