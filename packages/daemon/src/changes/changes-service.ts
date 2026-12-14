import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import type {
  Change,
  ChangeFile,
  ChangesView,
  DiffFile,
  FileRole,
  TestLink,
  Workspace,
} from '@sessionhub/protocol';
import { RpcError } from '@sessionhub/protocol';
import { toRanges } from '../coverage/parse.ts';
import { classifyFile } from '../git/classify.ts';
import { addedLines, parseDiff, untrackedFileDiff } from '../git/diff-parser.ts';
import { baseCommit, generatedByAttributes, git, repoRoot, untrackedFiles } from '../git/git.ts';
import type { CoverageRecord, SessionRecord, Store, TestLinkRecord } from '../store/store.ts';

/** More core files than this in one change is more than one person can review well. */
export const TOO_BIG = 15;
const MAX_UNTRACKED_BYTES = 1_000_000;

interface RootRef {
  root: string;
  isGit: boolean;
  sessionId: string;
}

function readHead(path: string): string | null {
  try {
    return readFileSync(path, 'utf8').slice(0, 2000);
  } catch {
    return null;
  }
}

function mtime(path: string): number | null {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return null;
  }
}

/** The files that changed in a folder, against the base of the session's work. */
export async function workspaceDiff(
  root: string,
): Promise<{ base: string | null; files: DiffFile[] }> {
  const base = await baseCommit(root);
  const files = base
    ? parseDiff(await git(root, ['diff', '--no-color', '--find-renames', '-U3', base]))
    : [];
  for (const path of await untrackedFiles(root)) {
    const full = join(root, path);
    let content: string | null = null;
    try {
      const size = statSync(full).size;
      if (size <= MAX_UNTRACKED_BYTES) {
        const text = readFileSync(full, 'utf8');
        content = text.includes('\0') ? null : text;
      }
    } catch {
      continue;
    }
    files.push(untrackedFileDiff(path, content));
  }
  return { base, files };
}

/** Added lines that the newest full coverage report saw not run, as ranges. Null when the report does not cover the file. */
function uncoveredRanges(
  file: DiffFile,
  coverage: CoverageRecord | null,
): Array<[number, number]> | null {
  const entry = coverage?.lines[file.path];
  if (!entry) return null;
  const missed = new Set(entry.missed);
  return toRanges(addedLines(file).filter((line) => missed.has(line)));
}

function coverageIsStale(root: string, coverage: CoverageRecord | null): boolean {
  if (!coverage) return false;
  return Object.entries(coverage.fileTimes).some(([path, time]) => {
    const now = mtime(join(root, path));
    return now !== null && now > time;
  });
}

function toTestLink(root: string, link: TestLinkRecord): TestLink {
  let check = link.check;
  if (link.checkedAt !== null) {
    const changed = mtime(join(root, link.codePath));
    if (changed !== null && changed > link.checkedAt) check = 'stale';
  }
  return { testPath: link.testPath, notes: link.notes, check, checkedAt: link.checkedAt };
}

/**
 * Builds the changes view of a session: the diff of each folder it works in, grouped
 * into the changes the agent explained, with roles, tests, coverage and review marks.
 */
export class ChangesService {
  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  async roots(session: SessionRecord): Promise<RootRef[]> {
    const refs: RootRef[] = [];
    const seen = new Set<string>();
    const sessions = [session, ...this.store.childrenOf(session.id)];
    for (const owner of sessions) {
      for (const dir of [owner.cwd, ...owner.workspaces]) {
        if (!existsSync(dir)) continue;
        const gitRoot = await repoRoot(dir);
        const root = gitRoot ?? dir;
        if (seen.has(root)) continue;
        seen.add(root);
        refs.push({ root, isGit: gitRoot !== null, sessionId: owner.id });
      }
    }
    return refs;
  }

  async rootOf(session: SessionRecord, root?: string): Promise<string> {
    if (root) return root;
    return (await repoRoot(session.cwd)) ?? session.cwd;
  }

  async view(session: SessionRecord): Promise<ChangesView> {
    const workspaces: Workspace[] = [];
    for (const ref of await this.roots(session)) workspaces.push(await this.workspace(ref));
    const threads = [session, ...this.store.childrenOf(session.id)].flatMap((owner) =>
      this.store.threadsOf(owner.id),
    );
    return { sessionId: session.id, workspaces, threads };
  }

  /** The full path of a file in one of the session's folders. Refuses other folders and paths that leave the folder. */
  async resolveFile(session: SessionRecord, root: string, path: string): Promise<string> {
    const real = realPath(root);
    const roots = await this.roots(session);
    if (real === null || !roots.some((ref) => realPath(ref.root) === real))
      throw new RpcError(`${root} is not a folder of this session`, 'invalid');
    const full = join(real, path);
    if (!full.startsWith(real.endsWith('/') ? real : real + '/'))
      throw new RpcError('the path leaves the folder', 'invalid');
    return full;
  }

  /** Reads a file in one of the session's folders. */
  async readFile(session: SessionRecord, root: string, path: string): Promise<string> {
    const full = await this.resolveFile(session, root, path);
    try {
      return readFileSync(full, 'utf8');
    } catch {
      throw new RpcError(`cannot read ${path}`, 'not_found');
    }
  }

  private async workspace(ref: RootRef): Promise<Workspace> {
    const name = basename(ref.root);
    if (!ref.isGit) {
      return {
        sessionId: ref.sessionId,
        root: ref.root,
        name,
        isGit: false,
        base: null,
        diff: [],
        changes: [],
        coverageAt: null,
        coverageStale: false,
      };
    }
    const { base, files } = await workspaceDiff(ref.root);
    const generated = await generatedByAttributes(
      ref.root,
      files.map((file) => file.path),
    );
    const coverage = this.store.latestCoverage(ref.sessionId, ref.root);
    const links = this.store.testLinksOf(ref.sessionId, ref.root);
    const reviewed = this.store.reviewedOf(ref.sessionId, ref.root);
    const testPaths = new Set(links.map((link) => link.testPath));
    const byPath = new Map(files.map((file) => [file.path, file]));

    const describe = (
      file: DiffFile,
      extra?: { readOrder?: number | undefined; note?: string | undefined },
    ): ChangeFile => {
      const head =
        file.status === 'deleted' || file.binary ? null : readHead(join(ref.root, file.path));
      const classification = classifyFile(file, head, generated.has(file.path));
      const role: FileRole = testPaths.has(file.path) ? 'test' : classification.role;
      return {
        path: file.path,
        role,
        foldReason: role === 'test' ? null : classification.reason,
        readOrder: extra?.readOrder ?? null,
        note: extra?.note ?? (classification.reason ? classification.reason : null),
        noteBy: extra?.note ? 'agent' : classification.reason ? 'sessionhub' : null,
        tests: links
          .filter((link) => link.codePath === file.path)
          .map((link) => toTestLink(ref.root, link)),
        uncovered: role === 'core' ? uncoveredRanges(file, coverage) : null,
        reviewed: reviewed.has(file.path),
      };
    };

    const claimed = new Set<string>();
    const changes: Change[] = [];
    for (const explanation of this.store.explanationsOf(ref.sessionId, ref.root)) {
      const changeFiles: ChangeFile[] = [];
      for (const entry of explanation.files) {
        const file = byPath.get(entry.path);
        if (!file || claimed.has(file.path)) continue;
        claimed.add(file.path);
        changeFiles.push(describe(file, entry));
      }
      if (changeFiles.length === 0) continue;
      changes.push({
        id: `explained-${explanation.id}`,
        title: explanation.title,
        summary: explanation.summary,
        explained: true,
        tooBig: changeFiles.filter((file) => file.role === 'core').length > TOO_BIG,
        files: sortFiles(changeFiles),
      });
    }

    const unexplained = files
      .filter((file) => !claimed.has(file.path) && !testPaths.has(file.path))
      .map((file) => describe(file));
    // Files that no change claims come first, so the reviewer does not miss them.
    if (unexplained.length > 0) {
      changes.unshift({
        id: 'unexplained',
        title: 'Not explained',
        summary:
          changes.length === 0
            ? 'The session has not explained its changes yet. Ask it to, or read the files below.'
            : 'No change claims these files. Comment on them to ask the session why, or check them yourself.',
        explained: false,
        tooBig: unexplained.filter((file) => file.role === 'core').length > TOO_BIG,
        files: sortFiles(unexplained),
      });
    }

    return {
      sessionId: ref.sessionId,
      root: ref.root,
      name,
      isGit: true,
      base,
      diff: files,
      changes,
      coverageAt: coverage?.at ?? null,
      coverageStale: coverageIsStale(ref.root, coverage),
    };
  }
}

const roleOrder: Record<FileRole, number> = { core: 0, test: 1, generated: 2, mechanical: 3 };

/** Core files first, in the agent's reading order, then the folded files. */
function sortFiles(files: ChangeFile[]): ChangeFile[] {
  return [...files].sort(
    (a, b) =>
      roleOrder[a.role] - roleOrder[b.role] ||
      (a.readOrder ?? Number.MAX_SAFE_INTEGER) - (b.readOrder ?? Number.MAX_SAFE_INTEGER) ||
      a.path.localeCompare(b.path),
  );
}

/** The path with every symlink resolved, so that two names of one folder compare equal. Null when it does not exist. */
function realPath(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}
