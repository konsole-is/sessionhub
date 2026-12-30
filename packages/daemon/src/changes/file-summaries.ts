import { createHash } from 'node:crypto';
import { lstatSync, readlinkSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { RpcError, type ChangeFile, type DiffFile } from '@sessionhub/protocol';
import { toRanges } from '../coverage/parse.ts';
import { readRegularFile, readRegularFileAsync } from '../fs/regular-file.ts';
import {
  classifyFile,
  fileMoves,
  importCandidates,
  mayChangeImports,
  type Classification,
} from '../git/classify.ts';
import {
  addedLines,
  parseDiff,
  untrackedFileDiff,
  type UntrackedContent,
} from '../git/diff-parser.ts';
import {
  changedPaths,
  diffAttributes,
  diffCounts,
  diffText,
  filesAt,
  filesOnRef,
  MAX_FILE_DIFF,
  throwIfGitStopped,
  tryGit,
  untrackedFiles,
  withoutRepoFilters,
  type Base,
  type ChangedPath,
  type DiffCounts,
} from '../git/git.ts';
import type { CoverageRecord } from '../store/store.ts';

const MAX_UNTRACKED_BYTES = 1_000_000;
/** Git takes a file for binary when one of its first bytes, this many, is NUL. */
const BINARY_CHECK_BYTES = 8000;

const COUNT_STEP = 1024 * 1024;

/**
 * The most files whose observations stay in memory, at less than 1 KB each. Below the number of
 * files that a session changes, each load would push out what the next one needs.
 */
const MAX_CACHED_FILES = 32_768;

/** Lets the daemon handle other requests between two steps. */
async function countLines(bytes: Buffer): Promise<number> {
  let lines = bytes.at(-1) === 10 ? 0 : 1;
  for (let start = 0; start < bytes.length; start += COUNT_STEP) {
    for (const byte of bytes.subarray(start, start + COUNT_STEP)) if (byte === 10) lines++;
    await setImmediate();
  }
  return lines;
}

/**
 * An untracked file as `git add` would store it: the target path of a symlink, or the content
 * of a regular file. Undefined for anything else, such as a FIFO, which git cannot add. `diff` is
 * the value of that git attribute, which can say whether a regular file is binary.
 */
export async function untrackedContent(
  full: string,
  diff?: string,
): Promise<UntrackedContent | undefined> {
  let stat;
  try {
    stat = lstatSync(full);
  } catch {
    return undefined;
  }
  if (stat.isSymbolicLink()) {
    try {
      return readlinkSync(full, 'utf8');
    } catch {
      return undefined;
    }
  }
  if (!stat.isFile()) return undefined;
  if (diff === 'unset') return null;
  const countable = stat.size > MAX_UNTRACKED_BYTES && stat.size <= MAX_FILE_DIFF;
  const start = await readRegularFileAsync(full, countable ? MAX_FILE_DIFF : MAX_UNTRACKED_BYTES);
  if (!start) return undefined;
  if (diff !== 'set' && start.bytes.subarray(0, BINARY_CHECK_BYTES).includes(0)) return null;
  if (start.truncated) return { additions: 0 };
  if (countable) return { additions: await countLines(start.bytes) };
  return start.bytes.toString('utf8');
}

function coverageFor(coverage: CoverageRecord | null, path: string) {
  return coverage && Object.hasOwn(coverage.lines, path) ? coverage.lines[path] : undefined;
}

/** Added lines that the newest full coverage report saw not run, as ranges. Null when the report does not cover the file. */
export function uncoveredRanges(
  file: DiffFile,
  coverage: CoverageRecord | null,
): Array<[number, number]> | null {
  const entry = coverageFor(coverage, file.path);
  if (!entry) return null;
  const missed = new Set(entry.missed);
  return toRanges(addedLines(file).filter((line) => missed.has(line)));
}

export interface FileDetails {
  classification: Classification;
  uncovered: ChangeFile['uncovered'];
  landed: boolean;
}

export type SummaryRequest =
  | { mode: 'summary'; coverageId: number | null }
  | { mode: 'details'; coverage: CoverageRecord | null };

interface Cached {
  counts: DiffCounts & Pick<DiffFile, 'tooLarge'>;
  details?: FileDetails & {
    tip: string | null;
    coverage: number | null;
    imports?: { moves: string; candidates: string[]; present: string[] };
  };
}

interface Entry extends ChangedPath {
  version: string;
  state: ReturnType<typeof stamp>;
  gitlinkHead: string | null;
  generated: boolean;
  /** The value of the git attribute `diff`. */
  diff: string | undefined;
  cached?: Cached;
}

function fingerprint(...values: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(values)).digest('base64url');
}

function stamp(full: string) {
  try {
    const stat = lstatSync(full, { bigint: true });
    return {
      id: [stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeNs, stat.ctimeNs].join(':'),
      symlink: stat.isSymbolicLink(),
    };
  } catch {
    return null;
  }
}

function gitlinkHead(root: string, path: string) {
  return tryGit(root, ['--git-dir', `${path}/.git`, 'rev-parse', '--verify', 'HEAD']);
}

function sourceVersion(root: string, path: string, state: Entry['state']) {
  return fingerprint(root, path, state?.id) + '.';
}

export function checkSourceVersion(root: string, path: string, version: string) {
  const state = stamp(join(root, path));
  if (!state || state.symlink || !version.startsWith(sourceVersion(root, path, state)))
    throw outdated();
}

function present(root: string, path: string) {
  try {
    return statSync(join(root, path)).isFile();
  } catch {
    return false;
  }
}

function pathsFor(files: { path: string; oldPath: string | null }[]) {
  return files.flatMap((file) => (file.oldPath ? [file.path, file.oldPath] : [file.path]));
}

// Keep both sides of a rename in one command, including on Windows with its small argv limit.
function* batches<
  T extends { path: string; oldPath: string | null; additions?: number; deletions?: number },
>(files: T[]) {
  let batch: T[] = [];
  let size = 0;
  let lines = 0;
  for (const file of files) {
    const length = file.path.length + (file.oldPath?.length ?? 0) + 6;
    const edits = (file.additions ?? 0) + (file.deletions ?? 0);
    if (batch.length && (size + length > 12000 || batch.length >= 300 || lines + edits > 50000)) {
      yield batch;
      batch = [];
      size = 0;
      lines = 0;
    }
    batch.push(file);
    size += length;
    lines += edits;
  }
  if (batch.length) yield batch;
}

async function countUntracked(full: string, diff?: string): Promise<Cached['counts'] | null> {
  const content = await untrackedContent(full, diff);
  if (content === undefined) return null;
  if (content !== null && typeof content === 'object')
    return { binary: false, deletions: 0, tooLarge: true, ...content };
  let additions = 0;
  if (content) {
    additions = 1;
    for (let i = 0; i < content.length - 1; i++) if (content[i] === '\n') additions++;
  }
  return { binary: content === null, additions, deletions: 0 };
}

async function trackedPatches(root: string, commit: string, paths: string[]) {
  const { text, tooLarge } = await diffText(root, commit, paths);
  const files = parseDiff(text);
  for (const { index, ...lines } of tooLarge)
    Object.assign(files[index]!, lines, { tooLarge: true });
  const patches = new Map<string, DiffFile>();
  for (const file of files) {
    const removed = patches.get(file.path);
    if (removed?.status === 'deleted' && file.status === 'added') {
      file.status = 'modified';
      file.binary ||= removed.binary;
      if (removed.tooLarge || file.tooLarge || file.binary) {
        if (removed.tooLarge) file.tooLarge = true;
        file.additions = 0;
        file.hunks = [];
      } else {
        file.deletions = removed.deletions;
        file.hunks = [...removed.hunks, ...file.hunks];
      }
    }
    patches.set(file.path, file);
  }
  return patches;
}

function outdated() {
  return new RpcError('The file changed while loading its diff.', 'outdated');
}

interface SummaryRow {
  file: DiffFile;
  cached: Cached;
  generated: boolean;
}

function importsCurrent(root: string, moves: string, prior: NonNullable<Cached['details']>) {
  if (!prior.imports) return true;
  const { candidates, present: previous } = prior.imports;
  return (
    prior.imports.moves === moves &&
    candidates.every((path) => present(root, path) === previous.includes(path))
  );
}

async function inspectBatch(
  root: string,
  base: Base,
  files: DiffFile[],
  batch: DiffFile[],
  coverage: CoverageRecord | null,
) {
  const needed = batch.filter(
    (file) =>
      mayChangeImports(file) ||
      (coverageFor(coverage, file.path)?.missed.length &&
        file.additions > 0 &&
        file.status !== 'added'),
  );
  const patches = needed.length
    ? await trackedPatches(root, base.commit!, pathsFor(needed))
    : new Map<string, DiffFile>();
  const imports = new Map([...patches].map(([path, file]) => [path, importCandidates(file)]));
  const wanted = [...imports.values()].filter((item) => item !== null);
  const before = [...new Set(wanted.flatMap((paths) => paths.before))];
  const after = [...new Set(wanted.flatMap((paths) => paths.after))];
  const moved = fileMoves(
    files,
    before.length ? await filesAt(root, base.commit!, before) : new Set(),
    new Set(after.filter((path) => present(root, path))),
  );
  return { patches, imports, moved };
}

function describe(
  root: string,
  file: DiffFile,
  patch: DiffFile,
  generated: boolean,
  moved: ReturnType<typeof fileMoves>,
  coverage: CoverageRecord | null,
): Omit<FileDetails, 'landed'> {
  const head =
    file.status === 'deleted' || file.binary
      ? null
      : (readRegularFile(join(root, file.path), 2000)?.bytes.toString('utf8') ?? null);
  const classification = classifyFile(patch, head, generated, moved);
  const missed = coverageFor(coverage, file.path)?.missed;
  const uncovered =
    file.status === 'added' && missed
      ? toRanges(missed.filter((line) => line >= 1 && line <= file.additions))
      : uncoveredRanges(patch, coverage);
  return { classification, uncovered };
}

/** Bound the daemon cache to small observations. Neither source text nor patches survive a request. */
export class FileSummaries {
  private readonly cache = new Map<string, Cached>();

  private save(version: string, row: Cached) {
    this.cache.delete(version);
    this.cache.set(version, row);
    if (this.cache.size > MAX_CACHED_FILES) this.cache.delete(this.cache.keys().next().value!);
  }

  private async entries(root: string, base: Base, env: NodeJS.ProcessEnv, selected?: string) {
    const tracked = base.commit ? await changedPaths(root, base.commit, env) : [];
    const untracked = (await untrackedFiles(root)).map((path): ChangedPath => ({
      path,
      oldPath: null,
      status: 'added',
      raw: '',
    }));
    const edits = [...tracked, ...untracked].filter(
      (file) => selected === undefined || file.path === selected,
    );
    const attributes = await diffAttributes(
      root,
      edits.map((file) => file.path),
    );
    const entries: Entry[] = [];
    for (const edit of edits) {
      const attrs = attributes.get(edit.path);
      const generated = attrs?.get('linguist-generated');
      const state = stamp(join(root, edit.path));
      const head = edit.unstagedGitlink ? await gitlinkHead(root, edit.path) : null;
      const version =
        sourceVersion(root, edit.path, state) +
        fingerprint(base.commit, edit, [...(attrs ?? [])], head);
      entries.push({
        ...edit,
        version,
        state,
        gitlinkHead: head,
        generated: generated === 'true' || generated === 'set',
        diff: attrs?.get('diff'),
        cached: this.cache.get(version),
      });
    }
    return entries;
  }

  /** Only a path Git currently lists for this folder can be read, even after cache eviction. */
  async patch(root: string, base: Base, path: string, version: string): Promise<DiffFile> {
    const entries = await this.entries(root, base, await withoutRepoFilters(root), path);
    const file = entries.find((entry) => entry.version === version);
    if (!file) throw outdated();
    const full = join(root, path);
    let result: DiffFile | undefined;
    if (file.raw) {
      const patches = await trackedPatches(root, base.commit!, pathsFor([file]));
      result = patches.get(path);
    } else {
      const content = await untrackedContent(full, file.diff);
      if (content !== undefined) result = untrackedFileDiff(path, content);
    }
    if (!result || result.oldPath !== file.oldPath || stamp(full)?.id !== file.state?.id)
      throw outdated();
    if (
      file.unstagedGitlink &&
      (!file.gitlinkHead || file.gitlinkHead !== (await gitlinkHead(root, path)))
    )
      throw outdated();
    return result;
  }

  private async rows(root: string, base: Base) {
    const env = await withoutRepoFilters(root);
    const entries = await this.entries(root, base, env);
    const missing = entries.filter((entry) => !entry.cached && entry.raw);
    for (const batch of batches(missing)) {
      const counts = await diffCounts(root, base.commit!, pathsFor(batch), env);
      for (const entry of batch) {
        const found = counts.get(entry.path);
        if (found) entry.cached = { counts: found };
      }
    }
    const rows = new Map<string, SummaryRow>();
    for (const entry of entries) {
      if (!entry.cached && !entry.raw) {
        const counts = await countUntracked(join(root, entry.path), entry.diff);
        if (counts) entry.cached = { counts };
      }
      if (!entry.cached) continue;
      this.save(entry.version, entry.cached);
      const { path, oldPath, status, version, generated, cached } = entry;
      const file: DiffFile = {
        path,
        oldPath,
        status,
        ...cached.counts,
        hunks: [],
        patchVersion: version,
        ...(entry.state?.symlink ? { symlink: true } : {}),
      };
      rows.set(path, { file, cached, generated });
    }
    return rows;
  }

  async list(root: string, base: Base, request: SummaryRequest) {
    const coverageId =
      request.mode === 'summary' ? request.coverageId : (request.coverage?.id ?? null);
    const rows = await this.rows(root, base);
    const files = [...rows.values()].map((row) => row.file);
    const tip =
      base.tip && !base.mirror
        ? await tryGit(root, ['rev-parse', '--verify', '--quiet', base.tip])
        : base.tip;
    const moves = fingerprint(
      files.filter((file) => file.oldPath).map((file) => [file.oldPath, file.path]),
    );
    const generated = new Set<string>();
    const details = new Map<string, FileDetails>();
    const pending: DiffFile[] = [];
    for (const row of rows.values()) {
      if (row.generated) generated.add(row.file.path);
      const prior = row.cached.details;
      if (
        prior &&
        prior.tip === tip &&
        prior.coverage === coverageId &&
        importsCurrent(root, moves, prior)
      ) {
        details.set(row.file.path, prior);
      } else pending.push(row.file);
    }
    if (request.mode === 'details' && pending.length) {
      const { coverage } = request;
      const onRef = tip
        ? await filesOnRef(root, tip, pending, base.mirror, base.commit, {
            requireTarget: true,
          }).catch(() => null)
        : base.tip
          ? null
          : new Set<string>();
      for (const batch of batches(pending)) {
        const { patches, imports, moved } = await inspectBatch(root, base, files, batch, coverage);
        throwIfGitStopped();
        for (const file of batch) {
          const row = rows.get(file.path)!;
          const patch = patches.get(file.path) ?? file;
          const result = {
            ...describe(root, file, patch, row.generated, moved, coverage),
            landed: onRef?.has(file.path) ?? false,
          };
          details.set(file.path, result);
          const candidates = imports.get(file.path)?.after;
          if (
            !onRef ||
            (candidates?.length ?? 0) > 100 ||
            (result.uncovered?.length ?? 0) > 100 ||
            candidates?.some((path) => path.length > 256)
          )
            continue;
          row.cached.details = {
            ...result,
            tip,
            coverage: coverageId,
            ...(candidates
              ? {
                  imports: {
                    moves,
                    candidates,
                    present: candidates.filter((path) => moved.after.has(path)),
                  },
                }
              : {}),
          };
        }
      }
    }
    const landed = new Set(
      [...details].filter(([, detail]) => detail.landed).map(([path]) => path),
    );
    return {
      base,
      files,
      details,
      landed,
      generated,
      moves: fileMoves(files, new Set(), new Set()),
      pending: request.mode === 'summary' && (pending.length > 0 || coverageId !== null),
    };
  }
}
