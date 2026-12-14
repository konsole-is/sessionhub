import { isAbsolute, join, normalize, relative } from 'node:path';

export type CoverageFormat = 'lcov' | 'cobertura' | 'go';

/** Lines that ran and lines that did not, for one file. */
export interface FileCoverage {
  ran: number[];
  missed: number[];
}

/** Coverage per path relative to the repository root. */
export type Coverage = Record<string, FileCoverage>;

export function detectFormat(text: string): CoverageFormat | null {
  const start = text.trimStart();
  if (start.startsWith('mode:')) return 'go';
  if (start.startsWith('<?xml') || start.startsWith('<coverage')) return 'cobertura';
  if (/^(TN:|SF:)/m.test(start)) return 'lcov';
  return null;
}

class Collector {
  private readonly files = new Map<string, { ran: Set<number>; missed: Set<number> }>();

  add(path: string, line: number, hits: number): void {
    const entry = this.files.get(path) ?? { ran: new Set(), missed: new Set() };
    this.files.set(path, entry);
    if (hits > 0) {
      entry.ran.add(line);
      entry.missed.delete(line);
    } else if (!entry.ran.has(line)) {
      entry.missed.add(line);
    }
  }

  result(): Coverage {
    const coverage: Coverage = {};
    for (const [path, entry] of this.files) {
      coverage[path] = {
        ran: [...entry.ran].sort((a, b) => a - b),
        missed: [...entry.missed].sort((a, b) => a - b),
      };
    }
    return coverage;
  }
}

/** Makes a path from a report relative to the repository root. */
function toRepoPath(path: string, root: string, base = root): string {
  const absolute = isAbsolute(path) ? path : join(base, path);
  return normalize(relative(root, absolute));
}

export function parseLcov(text: string, root: string): Coverage {
  const collector = new Collector();
  let file: string | null = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('SF:')) file = toRepoPath(line.slice(3), root);
    else if (line.startsWith('DA:') && file) {
      const [lineNo, hits] = line.slice(3).split(',');
      collector.add(file, Number(lineNo), Number(hits));
    } else if (line === 'end_of_record') file = null;
  }
  return collector.result();
}

function attribute(attributes: string, name: string): string | null {
  return (
    attributes
      .match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`))
      ?.slice(1)
      .find((value) => value !== undefined) ?? null
  );
}

export function parseCobertura(text: string, root: string): Coverage {
  const collector = new Collector();
  const sources = [...text.matchAll(/<source>([^<]*)<\/source>/g)].map((match) => match[1]!.trim());
  const base =
    sources.find((source) => isAbsolute(source)) ?? (sources[0] ? join(root, sources[0]) : root);
  for (const match of text.matchAll(/<class\b([^>]*?)(?:\/>|>([\s\S]*?)<\/class>)/g)) {
    const filename = attribute(match[1]!, 'filename');
    if (!filename || !match[2]) continue;
    const file = toRepoPath(filename, root, base);
    for (const line of match[2].matchAll(/<line\b([^>]*)>/g)) {
      const number = attribute(line[1]!, 'number');
      const hits = attribute(line[1]!, 'hits');
      if (number && hits && /^\d+$/.test(number) && /^\d+$/.test(hits))
        collector.add(file, Number(number), Number(hits));
    }
  }
  return collector.result();
}

/**
 * Parses a Go cover profile. Its paths start with a module path, which `modulePath`, the
 * module of the root's go.mod, removes. A path outside that module, such as a nested one,
 * becomes the file of `repoFiles` that ends with the longest part of it, when that part
 * holds a folder or no other file has the same name.
 */
export function parseGoProfile(
  text: string,
  modulePath: string | null,
  repoFiles: string[] = [],
): Coverage {
  const known = new Set(repoFiles);
  const byName = Map.groupBy(repoFiles, (file) => file.slice(file.lastIndexOf('/') + 1));
  const matched = new Map<string, string>();
  const collector = new Collector();
  const entry = /^(.+):(\d+)\.\d+,(\d+)\.\d+ \d+ (\d+)$/;
  for (const raw of text.split('\n').slice(1)) {
    const match = raw.trim().match(entry);
    if (!match) continue;
    let file = match[1]!;
    const inModule = modulePath !== null && file.startsWith(modulePath + '/');
    if (inModule) file = file.slice(modulePath.length + 1);
    if (!inModule && known.size > 0 && !known.has(file)) {
      const path = match[1]!;
      if (!matched.has(path)) matched.set(path, matchBySuffix(path, byName) ?? file);
      file = matched.get(path)!;
    }
    const start = Number(match[2]);
    const end = Number(match[3]);
    const hits = Number(match[4]);
    for (let line = start; line <= end; line++) collector.add(file, line, hits);
  }
  return collector.result();
}

function matchBySuffix(path: string, byName: Map<string, string[]>): string | null {
  const sameName = byName.get(path.slice(path.lastIndexOf('/') + 1)) ?? [];
  let best: string | null = null;
  for (const file of sameName) {
    if ((path === file || path.endsWith('/' + file)) && file.length > (best?.length ?? 0))
      best = file;
  }
  if (best && !best.includes('/') && sameName.length > 1) return null;
  return best;
}

export function parseCoverage(
  text: string,
  root: string,
  modulePath: string | null,
  repoFiles: string[] = [],
): { format: CoverageFormat; coverage: Coverage } {
  const format = detectFormat(text);
  if (format === 'go') return { format, coverage: parseGoProfile(text, modulePath, repoFiles) };
  if (format === 'cobertura') return { format, coverage: parseCobertura(text, root) };
  if (format === 'lcov') return { format, coverage: parseLcov(text, root) };
  throw new Error('the file is not an LCOV report, a Cobertura XML report or a Go cover profile');
}

/** Turns sorted line numbers into ranges of consecutive lines. */
export function toRanges(lines: number[]): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  for (const line of lines) {
    const last = ranges.at(-1);
    if (last && line === last[1] + 1) last[1] = line;
    else ranges.push([line, line]);
  }
  return ranges;
}
