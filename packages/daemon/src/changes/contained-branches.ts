import { defaultBranch, resolveBase, tryGit, uncommittedFilesOrFail } from '../git/git.ts';
import { limiter } from '../launcher/launcher.ts';
import { realPathOrSame } from '../fs/folders.ts';
import { linkedWorktrees } from '../worktrees/git-worktrees.ts';
import type { PullRequestBase } from './changes-service.ts';

/** A git folder whose work is still open. */
export interface OpenFolder {
  root: string;
  branch: string | null;
  /** The branch that the open pull request of the folder merges into, or null without one. */
  mergesInto: PullRequestBase | null;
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
 * folders are at one commit, the first one contains the second. `mirrors` holds the fetched base
 * branches.
 */
export async function containedBranches(
  folders: OpenFolder[],
  mirrors: string | null = null,
): Promise<Map<string, string>> {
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
    for (const [root, container] of await containedHere(here, mirrors))
      contained.set(root, container);
    left = others;
  }
  return contained;
}

/** `containedBranches` for the folders of one repository. */
async function containedHere(
  folders: FolderAt[],
  mirrors: string | null,
): Promise<Map<string, string>> {
  const contained = new Map<string, string>();
  const root = folders[0]?.root;
  if (!root || folders.length < 2) return contained;
  const base = await defaultBranch(root);
  if (!base) return contained;
  const baseRef = base.startsWith('origin/') ? `refs/remotes/${base}` : `refs/heads/${base}`;
  const baseName = base.replace(/^origin\//, '');
  const eligible = folders.filter(
    ({ branch, hasPullRequest, mergesInto }) =>
      branch !== null && (!hasPullRequest || mergesInto?.branch === baseName),
  );
  if (eligible.length === 0) return contained;
  const commits = [...new Set(eligible.map(({ head }) => head))];
  // The commits that no other one of them reaches.
  const tips = new Set(
    (await tryGit(root, ['merge-base', '--independent', ...commits]))?.split('\n'),
  );
  const bases = new Map<FolderAt, Promise<string | null>>();
  // The fetched base of a pull request can be newer than the refs of the repository, and its diff
  // leaves out the commits that this base has.
  const shows = async (container: FolderAt, { head }: FolderAt) => {
    const from = container.mergesInto;
    if (!from) return true;
    if (!bases.has(container)) {
      const mirror = mirrors ? { mirrors, slug: from.slug } : null;
      bases.set(
        container,
        resolveBase(container.root, from.branch, mirror).then(({ commit }) => commit),
      );
    }
    const start = await bases.get(container)!;
    const left = start && (await tryGit(root, ['merge-base', head, start]));
    if (!left) return false;
    const own = await tryGit(root, ['merge-base', head, baseRef]);
    return left === own || (!!own && (await tryGit(root, ['merge-base', left, own])) === left);
  };
  const limited = limiter(CONCURRENCY);
  const check = async (folder: FolderAt) => {
    const candidates = eligible.filter(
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
      '--format=%(refname) %(objectname)',
      'refs/heads',
      baseRef,
    ]);
    const holders = new Map(
      refs?.split('\n').map((line) => line.split(' ') as [ref: string, commit: string]),
    );
    if (holders.has(baseRef)) return;
    const holding = candidates.filter(
      // A branch can move after its head was read. Without this comparison, two folders could
      // each contain the other one.
      (other) => other !== folder && holders.get(`refs/heads/${other.branch}`) === other.head,
    );
    holding.sort((a, b) => Number(b.hasPullRequest) - Number(a.hasPullRequest));
    let container: FolderAt | undefined;
    for (const other of holding) if (!container && (await shows(other, folder))) container = other;
    if (!container) return;
    const clean = await uncommittedFilesOrFail(folder.root).then(
      (files) => files.length === 0,
      () => false,
    );
    if (!clean) return;
    contained.set(folder.root, container.root);
  };
  await Promise.all(folders.map((folder) => limited(() => check(folder))));
  // A folder that is contained itself shows under the shared heading, so name the one that contains it.
  for (const [folder, container] of contained) {
    let last = container;
    while (contained.has(last)) last = contained.get(last)!;
    contained.set(folder, last);
  }
  return contained;
}
