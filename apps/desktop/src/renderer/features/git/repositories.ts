import type { HostItem } from '@sessionhub/protocol';

export function repositoryId(item: HostItem) {
  return (item.host + ':' + item.repo).toLowerCase();
}

/** Include the host when two hosts use the same path. */
export function repositoryNames(items: HostItem[]) {
  const names = new Map(items.map((item) => [repositoryId(item), item.repo]));
  const paths = new Set<string>();
  const repeated = new Set<string>();
  for (const path of names.values()) {
    const slug = path.toLowerCase();
    if (paths.has(slug)) repeated.add(slug);
    paths.add(slug);
  }
  for (const [id, path] of names)
    if (repeated.has(path.toLowerCase())) names.set(id, id.slice(0, id.indexOf(':') + 1) + path);
  return names;
}
