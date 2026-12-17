import type { DiffFile } from '@sessionhub/protocol';
import { parseDiff } from '../git/diff-parser.ts';
import { diffCommitsText, showFile } from '../git/git.ts';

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

/** The refs in the main checkout that pin the commits of the review of the session `sessionId`. */
export function reviewRefs(sessionId: string): { prefix: string; head: string; base: string } {
  const prefix = `refs/sessionhub/reviews/${sessionId}/`;
  return { prefix, head: `${prefix}head`, base: `${prefix}base` };
}
