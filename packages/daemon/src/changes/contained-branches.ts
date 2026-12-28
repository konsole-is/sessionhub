import { defaultBranch, tryGit, uncommittedFilesOrFail } from '../git/git.ts';
import { limiter } from '../launcher/launcher.ts';
import { realPathOrSame } from '../fs/folders.ts';
import { linkedWorktrees } from '../worktrees/git-worktrees.ts';

/** A git folder whose work is still open. */
export interface OpenFolder {
  root: string;
  branch: string | null;
  /** The branch that the open pull request of the folder merges into, or null without one. */
  mergesInto: string | null;
  hasPullRequest: boolean;
}

interface FolderAt extends OpenFolder {
  head: string;
}

const CONCURRENCY = 4;

/**
 * The folders whose commits another folder also shows, each with the root of that other folder.
 * Both are in one repository. A folder stays out when it has a pull request, uncommitted files,
 * or no commit that the default branch lacks. A folder whose pull request merges into another
 * branch contains nothing, because its diff leaves out the commits below that branch. When two
 * folders are at one commit, the first one contains the second.
 */
export async function containedBranches(folders: OpenFolder[]): Promise<Map<string, string>> {
  const contained = new Map<string, string>();
  let left = folders;
  while (left.length > 1) {
    const listed = await linkedWorktrees(left[0]!.root);
    const heads = new Map(listed?.worktrees.map(({ path, head }) => [path, head]));
    if (listed) heads.set(listed.main, listed.mainHead);
    const here: FolderAt[] = [];
    const others: OpenFolder[] = [];
    for (const folder of left) {
      const path = realPathOrSame(folder.root);
      const head = heads.get(path);
      if (head) here.push({ ...folder, head });
      else if (!heads.has(path) && folder !== left[0]) others.push(folder);
    }
    for (const [root, container] of await containedHere(here)) contained.set(root, container);
    left = others;
  }
  return contained;
}

/** `containedBranches` for the folders of one repository. */
async function containedHere(folders: FolderAt[]): Promise<Map<string, string>> {
  const contained = new Map<string, string>();
  const root = folders[0]?.root;
  if (!root || folders.length < 2) return contained;
  const base = await defaultBranch(root);
  if (!base) return contained;
  const baseRef = base.startsWith('origin/') ? `refs/remotes/${base}` : `refs/heads/${base}`;
  const baseName = base.replace(/^origin\//, '');
  const commits = [...new Set(folders.map(({ head }) => head))];
  // The commits that no other one of them reaches.
  const tips = new Set(
    (await tryGit(root, ['merge-base', '--independent', ...commits]))?.split('\n'),
  );
  const containers = folders.filter(
    ({ head, branch, hasPullRequest, mergesInto }) =>
      tips.has(head) && branch !== null && (!hasPullRequest || mergesInto === baseName),
  );
  const limited = limiter(CONCURRENCY);
  const check = async (folder: FolderAt) => {
    const candidates = containers.filter(
      (other) =>
        other.head !== folder.head ||
        other.hasPullRequest ||
        folders.indexOf(other) < folders.indexOf(folder),
    );
    if (folder.hasPullRequest || candidates.length === 0) return;
    if (tips.has(folder.head) && candidates.every(({ head }) => head !== folder.head)) return;
    const refs = await tryGit(root, [
      'for-each-ref',
      `--contains=${folder.head}`,
      '--format=%(refname)',
      'refs/heads',
      baseRef,
    ]);
    const holders = new Set(refs?.split('\n'));
    if (holders.has(baseRef)) return;
    const holding = candidates.filter(
      (other) => other !== folder && holders.has(`refs/heads/${other.branch}`),
    );
    const container = holding.find(({ hasPullRequest }) => hasPullRequest) ?? holding[0];
    if (!container) return;
    const clean = await uncommittedFilesOrFail(folder.root).then(
      (files) => files.length === 0,
      () => false,
    );
    if (!clean) return;
    contained.set(folder.root, container.root);
  };
  await Promise.all(folders.map((folder) => limited(() => check(folder))));
  return contained;
}
