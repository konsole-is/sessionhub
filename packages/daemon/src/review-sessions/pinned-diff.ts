import type { DiffFile } from '@sessionhub/protocol';
import type { ReviewRecord } from '../store/store.ts';
import { parseDiff } from '../git/diff-parser.ts';
import {
  diffCommitsText,
  gitRecords,
  isCommitId,
  mergeBase,
  mergedBlob,
  showFile,
  tryGit,
} from '../git/git.ts';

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

/** A verdict saved without a branch is valid only until the first retarget. */
export function matchesReviewDiff(text: Pins & { baseRefName?: string }, review: ReviewRecord) {
  return (
    text.head === review.head &&
    text.base === review.base &&
    (text.baseRefName === undefined
      ? review.following.retargetedAt === undefined
      : text.baseRefName === review.baseRefName)
  );
}

/**
 * The paths of the files that the pull request changes in another way from `after.base` to
 * `after.head` than from `before.base` to `before.head`, with the old path of each renamed one. A
 * change that only the base made to a text file does not count, unless it touches or makes a change
 * of the pull request. A deleted or binary file, a file that is too large to show, or one of more
 * than MAX_FILE_DIFF bytes counts whenever its content on either side changed. So does a file that
 * it cannot compare for lack of a temporary folder: it then calls `onUnsure`, and a later call can
 * leave the file out. Rejects for a value that is no full commit id, and when git fails.
 */
export async function pinnedDiffChanges(
  mainCheckout: string,
  before: Pins,
  after: Pins,
  onUnsure: () => void = () => {},
): Promise<Set<string>> {
  const [old, now] = [
    await changedBlobs(mainCheckout, before),
    await changedBlobs(mainCheckout, after),
  ];
  const paths = new Set<string>();
  let shown: [DiffFile[], DiffFile[]] | null = null;
  for (const path of new Set([...old.keys(), ...now.keys()])) {
    const [was, is] = [old.get(path), now.get(path)];
    if (was && is && sameBlobs(was, is)) continue;
    const merges =
      was &&
      is &&
      (await mergesInto(mainCheckout, was, is).catch(() => {
        onUnsure();
        return false;
      }));
    if (merges) {
      shown ??= [
        await pinnedDiff(mainCheckout, before.base, before.head),
        await pinnedDiff(mainCheckout, after.base, after.head),
      ];
      const [lines, linesNow] = shown.map((files) => changedLines(files, path));
      if (lines && lines === linesNow) continue;
    }
    for (const file of [was, is])
      if (file) {
        paths.add(path);
        if (file.from) paths.add(file.from);
      }
  }
  return paths;
}

/** One file of a raw diff: its modes and blobs on both sides, and its old path if it was renamed. */
interface ChangedBlob {
  modes: string;
  /** The first letter of the status of git, such as `M` or `R`. */
  status: string;
  base: string;
  head: string;
  from: string | null;
}

function sameKind(before: ChangedBlob, after: ChangedBlob): boolean {
  return (
    before.modes === after.modes && before.status === after.status && before.from === after.from
  );
}

function sameBlobs(before: ChangedBlob, after: ChangedBlob): boolean {
  return sameKind(before, after) && before.base === after.base && before.head === after.head;
}

/** True when `after` has the text of `before` with the changes of the base merged into it. */
async function mergesInto(
  mainCheckout: string,
  before: ChangedBlob,
  after: ChangedBlob,
): Promise<boolean> {
  if (!sameKind(before, after) || before.base === after.base) return false;
  if (!['M', 'R'].includes(after.status) || !after.modes.startsWith(':100')) return false;
  const merged = await mergedBlob(mainCheckout, {
    base: before.base,
    ours: before.head,
    theirs: after.base,
  });
  return merged === after.head;
}

/** The added and deleted lines of the file at `path`, as one text. Null when `files` shows no lines of it. */
function changedLines(files: DiffFile[], path: string): string | null {
  const file = files.find((each) => each.path === path);
  if (!file || file.binary || file.tooLarge) return null;
  const lines = file.hunks.flatMap((hunk) => hunk.lines).filter(({ kind }) => kind !== 'ctx');
  return JSON.stringify(lines.map(({ kind, text }) => [kind, text]));
}

/** Each file of the diff from `pins.base` to `pins.head`, by path. */
async function changedBlobs(mainCheckout: string, pins: Pins): Promise<Map<string, ChangedBlob>> {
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
  const files = new Map<string, ChangedBlob>();
  for (let index = 0; index < records.length;) {
    // `:<old mode> <new mode> <old blob> <new blob> <status>`, then one path, or two for a rename or copy.
    const [oldMode, newMode, base = '', head = '', state = ''] = records[index++]!.split(' ');
    const status = state.slice(0, 1);
    const from = status === 'R' || status === 'C' ? records[index++]! : null;
    const path = records[index++]!;
    files.set(path, { modes: `${oldMode} ${newMode}`, status, base, head, from });
  }
  return files;
}

/**
 * The merge base at the owner's newest review, from the stored base, or else from the pinned one.
 * Null before the first review, and when git cannot read the commit of the review.
 */
export async function reviewedBaseOf(review: {
  mainCheckout: string;
  base: string;
  reviewedHead: string | null;
  reviewedBase: string | null;
}): Promise<string | null> {
  if (review.reviewedHead === null) return null;
  return mergeBase(review.mainCheckout, review.reviewedHead, review.reviewedBase ?? review.base);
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
