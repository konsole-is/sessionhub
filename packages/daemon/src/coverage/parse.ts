import { isAbsolute, join } from 'node:path';
import { pathInRepository } from '../fs/folders.ts';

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
    // A report can name any number, and a line past this one is no line of a file.
    if (!Number.isSafeInteger(line) || line < 1) return;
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
  return pathInRepository(root, absolute);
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

/** The quoted attributes of a tag, from the text between its name and `>`. */
function attributes(text: string): Map<string, string> {
  const found = new Map<string, string>();
  const name = /[\w:.-]+/y;
  let index = 0;
  while (index < text.length) {
    name.lastIndex = index;
    const match = name.exec(text);
    if (!match) {
      index++;
      continue;
    }
    index = name.lastIndex;
    while (/\s/.test(text[index] ?? '')) index++;
    if (text[index] !== '=') continue;
    index++;
    while (/\s/.test(text[index] ?? '')) index++;
    const quote = text[index];
    if (quote !== '"' && quote !== "'") continue;
    const end = text.indexOf(quote, index + 1);
    if (end === -1) break;
    if (!found.has(match[0])) found.set(match[0], text.slice(index + 1, end));
    index = end + 1;
  }
  return found;
}

/** Each tag `<name ...>` in `text` from `from` to `to`, with the index after its `>`. */
function* tags(
  text: string,
  name: string,
  from = 0,
  to = text.length,
): Generator<{ attributes: string; selfClosing: boolean; end: number }> {
  // Searches stop at `to`, so a scan of one class never reads the rest of the report.
  const part = to < text.length ? text.slice(from, to) : text;
  const offset = part === text ? 0 : from;
  let index = from - offset;
  while (index < part.length) {
    const start = part.indexOf(`<${name}`, index);
    if (start === -1) return;
    const after = part[start + name.length + 1];
    if (after !== undefined && !/[\s/>]/.test(after)) {
      index = start + name.length + 1;
      continue;
    }
    const close = part.indexOf('>', start);
    if (close === -1) return;
    const inner = part.slice(start + name.length + 1, close);
    const selfClosing = inner.endsWith('/');
    yield {
      attributes: selfClosing ? inner.slice(0, -1) : inner,
      selfClosing,
      end: offset + close + 1,
    };
    index = close + 1;
  }
}

export function parseCobertura(text: string, root: string): Coverage {
  const collector = new Collector();
  const sources = [...text.matchAll(/<source>([^<]*)<\/source>/g)].map((match) => match[1]!.trim());
  const base =
    sources.find((source) => isAbsolute(source)) ?? (sources[0] ? join(root, sources[0]) : root);
  let index = 0;
  for (;;) {
    const next = tags(text, 'class', index).next();
    if (next.done) break;
    const tag = next.value;
    index = tag.end;
    if (tag.selfClosing) continue;
    const close = text.indexOf('</class>', tag.end);
    // No later class can close either.
    if (close === -1) break;
    index = close + '</class>'.length;
    const filename = attributes(tag.attributes).get('filename');
    if (!filename) continue;
    const file = toRepoPath(filename, root, base);
    for (const line of tags(text, 'line', tag.end, close)) {
      const values = attributes(line.attributes);
      const number = values.get('number');
      const hits = values.get('hits');
      if (number && hits && /^\d+$/.test(number) && /^\d+$/.test(hits))
        collector.add(file, Number(number), Number(hits));
    }
  }
  return collector.result();
}

/** The most lines of one block of a Go cover profile, and of all its blocks together. */
const MAX_GO_BLOCK_LINES = 1_000_000;
const MAX_GO_LINES = 5_000_000;

/**
 * Parses a Go cover profile. Its paths start with a module path, which `modulePath`, the
 * module of the root's go.mod, removes. A path outside that module, such as a nested one,
 * becomes the file of `repoFiles` that ends with the longest part of it, when that part
 * holds a folder or no other file has the same name. Throws when a block does not start
 * at a line number, ends before it starts, or when a block or the whole profile names too
 * many lines.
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
  const entry = /^(.+):(\d{1,30})\.\d{1,30},(\d{1,30})\.\d{1,30} \d{1,30} (\d{1,30})$/;
  let total = 0;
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
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 1 ||
      end < start ||
      end - start >= MAX_GO_BLOCK_LINES
    )
      throw new Error(`the Go cover profile has a block of lines ${start} to ${end}`);
    total += end - start + 1;
    if (total > MAX_GO_LINES)
      throw new Error(`the Go cover profile names more than ${MAX_GO_LINES} lines`);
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
