import type { DiffFile } from '@sessionhub/protocol';
import { parseDiff } from '../git/diff-parser.ts';
import { diffCommitsText, gitRecords, isCommitId, showFile, tryGit } from '../git/git.ts';

/**
 * The files that changed from the commit `base` to the commit `head`, as the Changes tab
 * lists them, with `tooLarge` set on a file whose diff is too large to show. It reads only
 * commits, so no edit or checkout in a worktree changes it. Rejects when git fails, such as
 * for a commit that the repository does not have.
 */
export async function pinnedDiff(
  mainCheckout: string,
  base: string,
  head: string,
): Promise<DiffFile[]> {
  const { text, tooLarge } = await diffCommitsText(mainCheckout, base, head);
  const files = parseDiff(text);
  for (const { index, ...lines } of tooLarge)
    Object.assign(files[index]!, lines, { tooLarge: true });
  return files;
}

/** A base and a head of a review. */
export interface Pins {
  base: string;
  head: string;
}

/**
 * The paths of the files whose diff from `before.base` to `before.head` differs from their
 * diff from `after.base` to `after.head`, with the old path of each renamed one. A binary
 * file, or a file too large to show, whose content changed is in it too. Rejects for a value
 * that is no full commit id, and when git fails.
 */
export async function pinnedDiffChanges(
  mainCheckout: string,
  before: Pins,
  after: Pins,
): Promise<Set<string>> {
  const [old, now] = [await fileIds(mainCheckout, before), await fileIds(mainCheckout, after)];
  const paths = new Set<string>();
  const compare = (ids: FileIds, other: FileIds) => {
    for (const [path, entry] of ids)
      if (other.get(path)?.id !== entry.id) {
        paths.add(path);
        if (entry.from) paths.add(entry.from);
      }
  };
  compare(old, now);
  compare(now, old);
  return paths;
}

type FileIds = Map<string, { id: string; from: string | null }>;

/** Each file of the diff from `pins.base` to `pins.head`, by path, with its ids and its old path. */
async function fileIds(mainCheckout: string, pins: Pins): Promise<FileIds> {
  if (!isCommitId(pins.base) || !isCommitId(pins.head))
    throw new Error(`not a pair of commit ids: ${pins.base} ${pins.head}`);
  const records = await gitRecords(
    mainCheckout,
    [
      'diff',
      '--raw',
      '-z',
      '--no-abbrev',
      '--find-renames',
      '--no-ext-diff',
      '--ignore-submodules=dirty',
      pins.base,
      pins.head,
      '--',
    ],
    () => true,
  );
  const files: FileIds = new Map();
  for (let index = 0; index < records.length;) {
    // `:<old mode> <new mode> <old blob> <new blob> <status>`, then one path, or two for a rename or copy.
    const meta = records[index++]!;
    const status = meta.split(' ')[4] ?? '';
    const from = /^[RC]/.test(status) ? records[index++]! : null;
    const path = records[index++]!;
    files.set(path, { id: `${meta}\0${from ?? ''}`, from });
  }
  return files;
}

/** The content of the file at `path` in the commit `commit`, or null when it has no such file. */
export function fileAt(mainCheckout: string, commit: string, path: string): Promise<string | null> {
  return showFile(mainCheckout, commit, path);
}

/**
 * The refs in the main checkout that pin the commits of the review of the session `sessionId`:
 * the pinned head and merge base, each earlier pinned head under `seen` with its commit id as
 * the name, and the commit of the owner's newest review as `reviewed`.
 */
export function reviewRefs(sessionId: string): {
  prefix: string;
  head: string;
  base: string;
  seen: string;
  reviewed: string;
} {
  const prefix = `refs/sessionhub/reviews/${sessionId}/`;
  return {
    prefix,
    head: `${prefix}head`,
    base: `${prefix}base`,
    seen: `${prefix}seen/`,
    reviewed: `${prefix}reviewed`,
  };
}

/**
 * Why the lines `fromLine` (or `toLine` alone when it is null) to `toLine` of the file at
 * `path` cannot carry a comment in the diff `files`, or null when they can. They can when they
 * are all on the new side of one hunk, as GitHub takes a review comment.
 */
export function diffLinesRefusal(
  files: DiffFile[],
  path: string,
  fromLine: number | null,
  toLine: number,
): string | null {
  const lines = fromLine === null ? `line ${toLine}` : `lines ${fromLine}-${toLine}`;
  if (!Number.isSafeInteger(toLine) || toLine < 1)
    return `${lines} of ${path}: a line is a whole number from 1`;
  if (fromLine !== null && (!Number.isSafeInteger(fromLine) || fromLine < 1 || fromLine >= toLine))
    return `${lines} of ${path}: the first line must come before the last`;
  const file = files.find((each) => each.path === path);
  if (!file) return `${path} is not in the diff of the pull request`;
  if (file.binary) return `${path} is a binary file`;
  const first = fromLine ?? toLine;
  const inHunk = file.hunks.some(
    (hunk) => hunk.newStart <= first && toLine < hunk.newStart + hunk.newLines,
  );
  return inHunk ? null : `${path} has no hunk of the diff that holds ${lines}`;
}

/**
 * The heads of the review whose diff can still place a comment of the review session: the
 * pinned head first, then each earlier pinned head. A comment at an earlier head moves to the
 * pinned head with the other comments of the review.
 */
export async function pinnedHeads(review: {
  sessionId: string;
  mainCheckout: string;
  head: string;
}): Promise<string[]> {
  const seen = await tryGit(review.mainCheckout, [
    'for-each-ref',
    '--format=%(objectname)',
    reviewRefs(review.sessionId).seen,
  ]);
  const earlier = (seen ?? '').split('\n').filter((commit) => commit && commit !== review.head);
  return [review.head, ...earlier];
}
