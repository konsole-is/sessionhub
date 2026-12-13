import { existsSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { homedir } from 'node:os';
import type { Config, LauncherEntry } from '@sessionhub/protocol';
import { expandHome } from '../config.ts';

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

/** Finds git repositories below a folder, without entering a repository once found. */
export function findRepositories(root: string, depth: number): string[] {
  const found: string[] = [];
  const walk = (dir: string, level: number) => {
    if (existsSync(join(dir, '.git'))) {
      found.push(dir);
      return;
    }
    if (level >= depth) return;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.startsWith('.') || SKIP.has(entry)) continue;
      const path = join(dir, entry);
      try {
        if (statSync(path).isDirectory()) walk(path, level + 1);
      } catch {
        // A broken link or a folder without permission.
      }
    }
  };
  walk(root, 0);
  return found;
}

/**
 * Scores how well a query matches a name: every query letter must appear in order.
 * A match at the start and consecutive letters score higher. Null means no match.
 */
export function fuzzyScore(query: string, name: string): number | null {
  if (!query) return 0;
  const q = query.toLowerCase();
  const n = name.toLowerCase();
  if (n.startsWith(q)) return 1000 - n.length;
  if (n.includes(q)) return 500 - n.indexOf(q) - n.length;
  let score = 0;
  let position = -1;
  for (const char of q) {
    const next = n.indexOf(char, position + 1);
    if (next === -1) return null;
    score += next === position + 1 ? 5 : 1;
    position = next;
  }
  return score - n.length;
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
  return path.startsWith(home) ? '~' + path.slice(home.length) : path;
}

/** Lists the folders that match what the owner types into the launcher. */
export class Launcher {
  private readonly config: () => Config;
  private cache: { at: number; repos: string[] } | null = null;

  constructor(config: () => Config) {
    this.config = config;
  }

  search(query: string): LauncherEntry[] {
    const trimmed = query.trim();
    if (/^[~/.]/.test(trimmed)) return this.completePath(trimmed);
    const pinned = this.config().pinned.map((path) => expandHome(path));
    const pinnedSet = new Set(pinned);
    const candidates: LauncherEntry[] = [
      ...pinned.map((path) => ({
        path,
        name: basename(path),
        kind: 'pinned' as const,
        detail: display(path),
      })),
      ...this.repositories()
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
      .sort((a, b) => b.score - a.score || (a.entry.kind === 'pinned' ? -1 : 1))
      .slice(0, 30)
      .map((item) => item.entry);
  }

  invalidate(): void {
    this.cache = null;
  }

  private repositories(): string[] {
    if (this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.repos;
    const { roots, scanDepth } = this.config();
    const repos = roots.flatMap((root) => findRepositories(expandHome(root), scanDepth));
    this.cache = { at: Date.now(), repos: [...new Set(repos)].sort() };
    return this.cache.repos;
  }

  private completePath(typed: string): LauncherEntry[] {
    const expanded = expandHome(typed);
    const endsWithSlash = expanded.endsWith('/');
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
