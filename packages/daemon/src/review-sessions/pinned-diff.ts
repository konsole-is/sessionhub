import type { DiffFile } from '@sessionhub/protocol';
import { parseDiff } from '../git/diff-parser.ts';
import { diffCommitsText, showFile, tryGit } from '../git/git.ts';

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
  for (const index of tooLarge) files[index]!.tooLarge = true;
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
