import type { HostItem } from '@sessionhub/protocol';

export function repositoryId(item: HostItem) {
  return item.host + ':' + item.repo;
}

/** Include the host when two hosts use the same path. */
export function repositoryNames(items: HostItem[]) {
  const names = new Map(items.map((item) => [repositoryId(item), item.repo]));
  const paths = new Set<string>();
  const repeated = new Set<string>();
  for (const path of names.values()) {
    if (paths.has(path)) repeated.add(path);
    paths.add(path);
  }
  for (const [id, path] of names) if (repeated.has(path)) names.set(id, id);
  return names;
}
