import type { ProjectRepository, Session } from '@sessionhub/protocol';
import type { RepositoryItem } from './repositoryItems.ts';

export interface RepositoryGroup {
  /** The host and the path of the repository, in lower case. */
  repo: string;
  /** The folder part of the path, or the whole path when two repositories share that part. */
  name: string;
  /** The whole path, such as "acme/widgets". */
  path: string;
  /** The base branch that all its pull requests share, else null. */
  base: string | null;
  /** Open items, drafts, and items whose state is not read yet. */
  open: RepositoryItem[];
  /** Merged and closed items. */
  past: RepositoryItem[];
}

const lastPart = (path: string) => path.split('/').at(-1)!;

export function isOpenItem(item: RepositoryItem): boolean {
  return item.state === 'open' || item.state === 'draft' || item.state === 'unknown';
}

/**
 * The items by repository. Repositories with open work come first, and then the names decide.
 * Open items start with the highest number, finished items with the latest update.
 */
export function groupRepositories(rows: RepositoryItem[]): RepositoryGroup[] {
  const groups = [...Map.groupBy(rows, (row) => row.repo)].map(([repo, items]) => {
    const bases = new Set(items.map((item) => item.base).filter((base) => base != null));
    const sorted = items.toSorted((a, b) => (b.number ?? 0) - (a.number ?? 0));
    const path = items[0]!.name;
    return {
      repo,
      path,
      name: lastPart(path),
      base: bases.size === 1 ? [...bases][0]! : null,
      open: sorted.filter(isOpenItem),
      past: sorted
        .filter((item) => !isOpenItem(item))
        .toSorted((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)),
    };
  });
  const names = Map.groupBy(groups, (group) => group.name.toLowerCase());
  return groups
    .map((group) => ({
      ...group,
      name: names.get(group.name.toLowerCase())!.length > 1 ? group.path : group.name,
    }))
    .toSorted(
      (a, b) =>
        Number(b.open.length > 0) - Number(a.open.length > 0) || a.name.localeCompare(b.name),
    );
}

/** True when each word of `query` is in `text`, in any case. */
export function hasWords(text: string, query: string): boolean {
  const lower = text.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => lower.includes(word));
}

/** True when each word of `query` is in the title, number, repository or session of the item. */
export function matchesQuery(
  item: RepositoryItem,
  query: string,
  session: string | undefined,
): boolean {
  const text = [item.title, item.number && '#' + item.number, item.name, session]
    .filter(Boolean)
    .join(' ');
  return hasWords(text, query);
}

/** The count of merged and closed items. `mixed` is the word for a list that holds both. */
export function pastCount(items: RepositoryItem[], mixed: string): string {
  const merged = items.filter((item) => item.state === 'merged').length;
  const word = merged === items.length ? 'merged' : merged === 0 ? 'closed' : mixed;
  return `${items.length} ${word}`;
}

export interface QuietRepository {
  /** The folder name, or the whole path when the project has two checkouts of that name. */
  label: string;
  path: string;
}

/**
 * The checkouts of a project that surely hold no pull request or issue. A checkout knows no
 * address on the code host. So one with an item of its own name, or with a session that owns
 * an item, is left out, unless that item belongs to another checkout of the same name.
 */
export function quietRepositories(
  checkouts: ProjectRepository[],
  rows: RepositoryItem[],
  sessions: Session[],
): QuietRepository[] {
  const byName = Map.groupBy(checkouts, (checkout) => checkout.name.toLowerCase());
  const folders = new Map(sessions.map((s) => [s.id, s.repository?.path ?? s.cwd]));
  return checkouts.flatMap(({ name, path }) => {
    const namesakes = byName.get(name.toLowerCase())!;
    const busy = rows.some((row) => {
      const folder = folders.get(row.source);
      if (namesakes.some((checkout) => checkout.path === folder)) return folder === path;
      return lastPart(row.name).toLowerCase() === name.toLowerCase();
    });
    return busy ? [] : [{ label: namesakes.length > 1 ? path : name, path }];
  });
}
