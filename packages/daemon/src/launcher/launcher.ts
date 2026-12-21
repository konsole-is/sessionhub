import { existsSync, readdirSync, statSync } from 'node:fs';
import { access, readdir, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, sep } from 'node:path';
import { homedir } from 'node:os';
import {
  fuzzyScore,
  type Config,
  type LauncherEntry,
  type RepositoryRow,
} from '@sessionhub/protocol';
import { expandHome } from '../config.ts';
import { isSeparateMainCheckout, tryGit } from '../git/git.ts';
import { isWithin } from '../fs/folders.ts';

function remoteProvider(url: string): NonNullable<RepositoryRow['provider']> {
  const host =
    url.includes('://') && URL.canParse(url)
      ? new URL(url).hostname
      : url.match(/^(?:[^@/]+@)?([^/:]+):/)?.[1];
  switch (host?.toLowerCase()) {
    case 'github.com':
    case 'ssh.github.com':
      return 'github';
    case 'gitlab.com':
    case 'altssh.gitlab.com':
      return 'gitlab';
    case 'bitbucket.org':
    case 'altssh.bitbucket.org':
      return 'bitbucket';
    default:
      return 'other';
  }
}

const SKIP = new Set([
  'node_modules',
  '.git',
  'vendor',
  'dist',
  'build',
  'target',
  '.cache',
  '.venv',
]);
const CACHE_MS = 60_000;

export const SCAN_CONCURRENCY = 16;

export type Limiter = <T>(work: () => Promise<T>) => Promise<T>;

/** Runs at most `slots` pieces of work at a time. */
export function limiter(slots: number): Limiter {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async (work) => {
    if (active < slots) active++;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await work();
    } finally {
      // A waiting call takes over the slot.
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

/**
 * Finds git repositories below a folder, without entering a repository once found.
 * Scans of several folders that share one `limited` share its slots.
 */
export async function findRepositories(
  root: string,
  depth: number,
  limited: Limiter = limiter(SCAN_CONCURRENCY),
): Promise<string[]> {
  const exists = (path: string) =>
    limited(() => access(path)).then(
      () => true,
      () => false,
    );
  const found: string[] = [];
  const walk = async (dir: string, level: number): Promise<void> => {
    if (await exists(join(dir, '.git'))) {
      found.push(dir);
      return;
    }
    if (level >= depth) return;
    let entries: string[];
    try {
      entries = await limited(() => readdir(dir));
    } catch {
      return;
    }
    await Promise.all(
      entries
        .filter((entry) => !entry.startsWith('.') && !SKIP.has(entry))
        .map(async (entry) => {
          const path = join(dir, entry);
          try {
            if ((await limited(() => stat(path))).isDirectory()) await walk(path, level + 1);
          } catch {
            // A broken link or a folder without permission.
          }
        }),
    );
  };
  await walk(root, 0);
  return found;
}

function listDir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function display(path: string): string {
  const home = homedir();
  return isWithin(home, path) ? '~' + path.slice(home.length) : path;
}

/** Lists the folders that match what the owner types into the launcher. */
export class Launcher {
  private readonly limitProbe = limiter(SCAN_CONCURRENCY);
  private readonly limitProvider = limiter(SCAN_CONCURRENCY / 2);
  private readonly pendingProviders = new Map<string, Promise<RepositoryRow['provider']>>();
  private readonly config: () => Config;
  private cache: { at: number; repos: Promise<string[]> } | null = null;

  constructor(config: () => Config) {
    this.config = config;
  }

  async search(query: string): Promise<LauncherEntry[]> {
    const trimmed = query.trim();
    if (/^[~/.]/.test(trimmed) || isAbsolute(trimmed)) return this.completePath(trimmed);
    const repositories = await this.scan();
    const pinned = this.config().pinned.map((path) => expandHome(path));
    const pinnedSet = new Set(pinned);
    const candidates: LauncherEntry[] = [
      ...pinned.map((path) => ({
        path,
        name: basename(path),
        kind: 'pinned' as const,
        detail: display(path),
      })),
      ...repositories
        .filter((path) => !pinnedSet.has(path))
        .map((path) => ({
          path,
          name: basename(path),
          kind: 'repo' as const,
          detail: display(dirname(path)),
        })),
    ];
    return candidates
      .map((entry) => ({ entry, score: fuzzyScore(trimmed, entry.name) }))
      .filter((item): item is { entry: LauncherEntry; score: number } => item.score !== null)
      .sort(
        (a, b) =>
          b.score - a.score ||
          Number(b.entry.kind === 'pinned') - Number(a.entry.kind === 'pinned') ||
          a.entry.path.localeCompare(b.entry.path),
      )
      .slice(0, 30)
      .map((item) => item.entry);
  }

  invalidate(): void {
    this.cache = null;
  }

  /**
   * The repositories of the Repositories settings tab: the main checkouts that the scan finds,
   * by their real path and without linked worktrees, and each repository with an entry in
   * `worktrees.repositories`, also when the scan does not find it. Sorted by path.
   */
  async repositories(): Promise<RepositoryRow[]> {
    const found = new Set<string>();
    await Promise.all(
      (await this.scan()).map((path) =>
        this.limitProbe(async () => {
          try {
            // A linked worktree, a submodule and a main checkout made with --separate-git-dir
            // each have a .git file, not a .git folder.
            const gitFolder = (await stat(join(path, '.git'))).isDirectory();
            if (gitFolder || (await isSeparateMainCheckout(path))) found.add(await realpath(path));
          } catch {
            // The folder went away after the scan.
          }
        }),
      ),
    );
    const paths = new Set([...found, ...Object.keys(this.config().worktrees.repositories)]);
    return [...paths]
      .sort()
      .map((path) => ({ name: basename(path), path, found: found.has(path) }));
  }

  /** Settings gets a display label for the parent folder and, when available, the provider. */
  async settingsRepositories(): Promise<RepositoryRow[]> {
    const rows = await this.repositories();
    await Promise.all(
      rows.map(async (row) => {
        row.parentLabel = display(dirname(row.path));
        if (!row.found) return;
        const provider = await this.providerFor(row.path);
        if (provider) row.provider = provider;
      }),
    );
    return rows;
  }

  private providerFor(path: string): Promise<RepositoryRow['provider']> {
    const pending = this.pendingProviders.get(path);
    if (pending) return pending;

    const probe = this.limitProvider(() =>
      this.limitProbe(async () => {
        const remotes = await tryGit(path, ['remote', '-v']);
        if (remotes === null) return undefined;
        if (!remotes) return 'local' as const;
        const lines = remotes.split('\n');
        const primary = lines.find((line) => line.startsWith('origin\t')) ?? lines[0]!;
        const url = primary.split('\t')[1]?.split(' ')[0];
        return remoteProvider(url ?? '');
      }),
    ).finally(() => this.pendingProviders.delete(path));
    this.pendingProviders.set(path, probe);
    return probe;
  }

  private scan(): Promise<string[]> {
    if (this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.repos;
    const { roots, scanDepth } = this.config();
    const limited = limiter(SCAN_CONCURRENCY);
    const repos = Promise.all(
      roots.map((root) => findRepositories(expandHome(root), scanDepth, limited)),
    ).then((found) => [...new Set(found.flat())].sort());
    this.cache = { at: Date.now(), repos };
    return repos;
  }

  private completePath(typed: string): LauncherEntry[] {
    const expanded = expandHome(typed);
    const endsWithSlash = expanded.endsWith('/') || expanded.endsWith(sep);
    const dir = endsWithSlash ? expanded : dirname(expanded);
    const prefix = endsWithSlash ? '' : basename(expanded);
    const entries: LauncherEntry[] = [];
    if (!endsWithSlash && existsSync(expanded) && statSync(expanded).isDirectory()) {
      entries.push({
        path: expanded,
        name: basename(expanded) || expanded,
        kind: 'folder',
        detail: display(expanded),
      });
    }
    for (const name of listDir(dir).sort()) {
      if (name.startsWith('.') && !prefix.startsWith('.')) continue;
      if (!name.toLowerCase().startsWith(prefix.toLowerCase())) continue;
      const path = join(dir, name);
      try {
        if (!statSync(path).isDirectory() || path === expanded) continue;
      } catch {
        continue;
      }
      entries.push({
        path,
        name,
        kind: existsSync(join(path, '.git')) ? 'repo' : 'folder',
        detail: display(path),
      });
      if (entries.length >= 30) break;
    }
    return entries;
  }
}
