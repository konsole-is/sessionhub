import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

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

/**
 * The commit the session's work starts from: the merge base of HEAD with the default
 * branch. On the default branch itself that is HEAD, so the diff shows the
 * uncommitted work.
 */
export async function baseCommit(root: string): Promise<string | null> {
  const branch = await defaultBranch(root);
  if (branch) {
    const base = await tryGit(root, ['merge-base', 'HEAD', branch]);
    if (base) return base;
  }
  return tryGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD']);
}

export async function untrackedFiles(root: string): Promise<string[]> {
  const out = await tryGit(root, ['ls-files', '--others', '--exclude-standard', '-z']);
  return out ? out.split('\0').filter(Boolean) : [];
}

/** Paths that `.gitattributes` marks as generated. */
export async function generatedByAttributes(root: string, paths: string[]): Promise<Set<string>> {
  if (paths.length === 0) return new Set();
  const out = await tryGit(root, ['check-attr', '-z', 'linguist-generated', '--', ...paths]);
  const generated = new Set<string>();
  if (!out) return generated;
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
  const match = url.match(/github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?$/);
  return match ? `${match[1]}/${match[2]}`.toLowerCase() : null;
}

export async function showFile(root: string, ref: string, path: string): Promise<string | null> {
  try {
    return await git(root, ['show', `${ref}:${path}`]);
  } catch {
    return null;
  }
}
