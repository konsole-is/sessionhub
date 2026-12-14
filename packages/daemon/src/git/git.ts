import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import { run } from './run.ts';

export async function git(
  cwd: string,
  args: string[],
  maxBuffer = 64 * 1024 * 1024,
): Promise<string> {
  const { stdout } = await run('git', args, { cwd, maxBuffer, encoding: 'utf8' });
  return stdout;
}

async function tryGit(cwd: string, args: string[]): Promise<string | null> {
  try {
    return (await git(cwd, args)).trim();
  } catch {
    return null;
  }
}

/** The NUL-separated entries of a `-z` output, untrimmed. Null when git fails. */
async function gitEntries(cwd: string, args: string[]): Promise<string[] | null> {
  try {
    return (await git(cwd, args)).split('\0').filter(Boolean);
  } catch {
    return null;
  }
}

/** The top folder of the git repository that holds `dir`, or null outside a repository. */
export function repoRoot(dir: string): Promise<string | null> {
  return tryGit(dir, ['rev-parse', '--show-toplevel']);
}

/** The default branch of the remote, such as `origin/main`, or a local main or master. */
export async function defaultBranch(root: string): Promise<string | null> {
  const remoteHead = await tryGit(root, [
    'symbolic-ref',
    '--quiet',
    '--short',
    'refs/remotes/origin/HEAD',
  ]);
  if (remoteHead) return remoteHead;
  for (const candidate of ['origin/main', 'origin/master', 'main', 'master']) {
    if (await tryGit(root, ['rev-parse', '--verify', '--quiet', candidate])) return candidate;
  }
  return null;
}

/** The commit a diff starts from, and the branch it comes from. */
export interface Base {
  commit: string | null;
  /** Such as "origin/main". Null when the diff starts from HEAD. */
  ref: string | null;
}

/**
 * The commit the session's work starts from: the merge base of HEAD with `branch`, the
 * branch that its pull request merges into, when that branch exists here. Otherwise the
 * merge base with the default branch. On the base branch itself, that is HEAD, so the diff
 * shows the uncommitted work.
 */
export async function resolveBase(root: string, branch: string | null = null): Promise<Base> {
  const candidates = branch ? [`origin/${branch}`, branch] : [];
  const fallback = await defaultBranch(root);
  if (fallback) candidates.push(fallback);
  for (const ref of candidates) {
    if (!(await tryGit(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]))) continue;
    const commit = await tryGit(root, ['merge-base', 'HEAD', ref]);
    if (commit) return { commit, ref };
  }
  return { commit: await tryGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD']), ref: null };
}

/**
 * The unified diff of the working tree against `commit`, with renames found. The options
 * keep the user's git settings (quoted paths, other prefixes, an external diff program,
 * text conversion) out of the output, so `parseDiff` can read it.
 */
export function diffText(root: string, commit: string): Promise<string> {
  return git(root, [
    '-c',
    'core.quotePath=false',
    '-c',
    'diff.suppressBlankEmpty=false',
    'diff',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    '--submodule=short',
    '--src-prefix=a/',
    '--dst-prefix=b/',
    '--find-renames',
    '-U3',
    commit,
  ]);
}

/** The branch that HEAD is on, or null for a detached HEAD. */
export function currentBranch(root: string): Promise<string | null> {
  return tryGit(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
}

/** A branch name that is safe to put in a refspec: no colon, no "..", no leading dash. */
const BRANCH = /^(?!-)(?!.*\.\.)[\w./-]+$/;

/**
 * Updates `origin/<branch>` from the remote, without prompts: a fetch that needs a
 * password fails instead of waiting. Returns false when the fetch fails.
 */
export async function fetchBranch(root: string, branch: string): Promise<boolean> {
  if (!BRANCH.test(branch)) return false;
  const ownSsh =
    process.env.GIT_SSH_COMMAND !== undefined ||
    (await tryGit(root, ['config', '--get', 'core.sshCommand'])) !== null;
  try {
    await run(
      'git',
      [
        'fetch',
        '--quiet',
        '--no-tags',
        'origin',
        `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
      ],
      {
        cwd: root,
        timeout: 60_000,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
          ...(ownSsh ? {} : { GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' }),
        },
      },
    );
    return true;
  } catch {
    return false;
  }
}

export interface LandedCandidate {
  path: string;
  oldPath?: string | null | undefined;
  status: string;
}

/**
 * The changed files whose state in the working tree `ref` already has: the same content,
 * or, for a deleted file, no file. This finds work that reached the base branch in another
 * way, such as a squash merge of an earlier pull request. Empty when git cannot read `ref`.
 */
export async function filesOnRef(
  root: string,
  ref: string,
  files: LandedCandidate[],
): Promise<Set<string>> {
  const landed = new Set<string>();
  if (files.length === 0) return landed;
  const paths = [
    ...new Set(files.flatMap((file) => [file.path, ...(file.oldPath ? [file.oldPath] : [])])),
  ];
  const onRef = new Map<string, string>();
  for (let index = 0; index < paths.length; index += 500) {
    const entries = await gitEntries(root, [
      '--literal-pathspecs',
      'ls-tree',
      '-z',
      ref,
      '--',
      ...paths.slice(index, index + 500),
    ]);
    if (entries === null) return landed;
    for (const entry of entries) {
      const tab = entry.indexOf('\t');
      const hash = entry.slice(0, tab).split(' ')[2];
      if (tab > 0 && hash) onRef.set(entry.slice(tab + 1), hash);
    }
  }
  const working = new Map<string, string>();
  const regular: string[] = [];
  for (const file of files) {
    if (file.status === 'deleted') continue;
    const full = join(root, file.path);
    let stat;
    try {
      stat = lstatSync(full);
    } catch {
      continue;
    }
    if (stat.isFile()) regular.push(file.path);
    else if (stat.isSymbolicLink()) {
      const hash = onRef.get(file.path);
      if (hash) working.set(file.path, blobHash(readlinkSync(full, 'buffer'), hash.length));
    }
  }
  for (let index = 0; index < regular.length; index += 500) {
    const chunk = regular.slice(index, index + 500);
    const hashes = (await git(root, ['hash-object', '--', ...chunk])).trim().split('\n');
    chunk.forEach((path, offset) => working.set(path, hashes[offset]!));
  }
  for (const file of files) {
    if (file.oldPath && file.oldPath !== file.path && onRef.has(file.oldPath)) continue;
    const same =
      file.status === 'deleted'
        ? !onRef.has(file.path)
        : working.has(file.path) && working.get(file.path) === onRef.get(file.path);
    if (same) landed.add(file.path);
  }
  return landed;
}

/** The git object id of a blob, for a repository whose ids have `length` hex digits. */
function blobHash(content: Buffer, length: number): string {
  const hash = createHash(length === 64 ? 'sha256' : 'sha1');
  hash.update(`blob ${content.length}\0`);
  hash.update(content);
  return hash.digest('hex');
}

/**
 * Runs git with `input` on stdin. Rejects when git fails or when the write of `input`
 * fails, as it does when git exits before it reads all of it.
 */
function gitWithInput(cwd: string, args: string[], input: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let inputError: Error | undefined;
    const child = execFile(
      'git',
      args,
      { cwd, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' },
      (error, stdout) => {
        const failure = error ?? inputError;
        if (failure) reject(failure);
        else resolve(stdout);
      },
    );
    child.stdin?.on('error', (error) => (inputError = error));
    child.stdin?.end(input);
  });
}

export async function untrackedFiles(root: string): Promise<string[]> {
  return (await gitEntries(root, ['ls-files', '--others', '--exclude-standard', '-z'])) ?? [];
}

/** Which of `paths` are files (or symlinks) in the tree of `ref`. Empty when git fails. */
export async function filesAt(root: string, ref: string, paths: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  for (let start = 0; start < paths.length; start += 500) {
    const entries = await gitEntries(root, [
      '--literal-pathspecs',
      'ls-tree',
      '-z',
      ref,
      '--',
      ...paths.slice(start, start + 500),
    ]);
    for (const entry of entries ?? []) {
      const tab = entry.indexOf('\t');
      if (entry.split(' ')[1] === 'blob') found.add(entry.slice(tab + 1));
    }
  }
  return found;
}

/** Every file that git tracks or would add, relative to the root. */
export async function repoFiles(root: string): Promise<string[]> {
  return (
    (await gitEntries(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z'])) ?? []
  );
}

/** Paths that `.gitattributes` marks as generated. */
export async function generatedByAttributes(root: string, paths: string[]): Promise<Set<string>> {
  if (paths.length === 0) return new Set();
  let out: string;
  try {
    out = await gitWithInput(
      root,
      ['check-attr', '-z', '--stdin', 'linguist-generated'],
      paths.join('\0') + '\0',
    );
  } catch {
    return new Set();
  }
  const generated = new Set<string>();
  const fields = out.split('\0');
  for (let i = 0; i + 2 < fields.length; i += 3) {
    if (fields[i + 2] === 'true' || fields[i + 2] === 'set') generated.add(fields[i]!);
  }
  return generated;
}

export function remoteUrl(root: string): Promise<string | null> {
  return tryGit(root, ['remote', 'get-url', 'origin']);
}

/** `owner/repo` of a GitHub remote URL, for SSH and HTTPS remotes. */
export function githubSlug(url: string | null): string | null {
  if (!url) return null;
  const match = url.match(/(?:^|@|\/\/)github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/);
  return match ? `${match[1]}/${match[2]}`.toLowerCase() : null;
}

export async function showFile(root: string, ref: string, path: string): Promise<string | null> {
  try {
    return await git(root, ['show', `${ref}:${path}`]);
  } catch {
    return null;
  }
}
