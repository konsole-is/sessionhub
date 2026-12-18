import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync, lstatSync, readdirSync, rmdirSync, rmSync } from 'node:fs';
import { join, posix } from 'node:path';
import type { HostCheck } from '@sessionhub/protocol';
import { tryGit } from '../git/git.ts';

/** The most bytes of one saved log. */
export const CI_LOG_LIMIT = 5 * 1024 * 1024;

const ROOT = '.sessionhub';
const LOGS = posix.join(ROOT, 'ci-logs');
const MIB = 1024 * 1024;

/** The saved log of one failed check. */
export interface SavedLog {
  check: HostCheck;
  /** Relative to the session folder; null when the log is not available. */
  path: string | null;
  /** The size of the saved file; 0 without one. */
  bytes: number;
}

const shortSha = (commit: string) => commit.slice(0, 7);

/** `name` with only letters, digits, dots, dashes and underscores, or `fallback`. */
function safeName(name: string, fallback: string): string {
  const safe = name
    .replaceAll(/[^A-Za-z0-9._-]+/g, '-')
    .replaceAll(/-+/g, '-')
    .replaceAll(/^[-.]+|[-.]+$/g, '');
  return safe || fallback;
}

/** A file name for the log of the check called checkName, without a path separator. */
export function logFileName(checkName: string): string {
  return `${safeName(checkName, 'check')}.log`;
}

/**
 * Whether no part of the path `rel` in the folder `folder` is a symbolic link. A checkout can
 * hold a link such as `.sessionhub -> ../elsewhere`, and the daemon must not write or delete
 * through it outside the session folder.
 */
function noLinkOn(folder: string, rel: string): boolean {
  let path = folder;
  for (const part of rel.split('/')) {
    path = join(path, part);
    try {
      if (lstatSync(path).isSymbolicLink()) return false;
    } catch {
      return true;
    }
  }
  return true;
}

/** The folder, relative to the session folder, of the logs of the repository `slug`. */
function repoDir(slug: string): string {
  const [owner = '', repo = ''] = slug.split('/');
  return posix.join(LOGS, safeName(owner, 'owner'), safeName(repo, 'repo'));
}

/** The last CI_LOG_LIMIT bytes of `log`, from a line start, after a line that says it was cut. */
function limited(log: string): string {
  const bytes = Buffer.from(log);
  if (bytes.length <= CI_LOG_LIMIT) return log;
  const end = bytes.subarray(bytes.length - CI_LOG_LIMIT).toString('utf8');
  const megabytes = Number((bytes.length / MIB).toFixed(1));
  return `[sessionhub cut the start of this log: it was ${megabytes} MB]\n${end.slice(end.indexOf('\n') + 1)}`;
}

/** Adds the logs folder to the exclude file of the git repository of `folder`, if it has one. */
async function excludeFromGit(folder: string): Promise<void> {
  const common = await tryGit(folder, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (!common) return;
  const file = join(common, 'info', 'exclude');
  const text = existsSync(file) ? await readFile(file, 'utf8') : '';
  if (text.split('\n').includes(`${ROOT}/`)) return;
  await mkdir(join(common, 'info'), { recursive: true });
  await appendFile(file, `${text === '' || text.endsWith('\n') ? '' : '\n'}${ROOT}/\n`);
}

/**
 * Saves the log of each failed check of the pull request `number` of the repository `slug`
 * ("owner/repo") on the commit `commit` in the session folder `folder`, where git does not
 * see it. A check without a `logId`, or whose download fails, gets no file. Gives one entry
 * per check, in order.
 */
export async function saveCiLogs(
  folder: string,
  slug: string,
  number: number,
  commit: string,
  failed: HostCheck[],
  fetchLog: (logId: string) => Promise<string>,
): Promise<SavedLog[]> {
  const dir = posix.join(repoDir(slug), `${number}-${shortSha(commit)}`);
  const used = new Set<string>();
  const saved: SavedLog[] = [];
  let excluded = false;
  for (const check of failed) {
    if (!check.logId) {
      saved.push({ check, path: null, bytes: 0 });
      continue;
    }
    try {
      const text = limited(await fetchLog(check.logId));
      if (!excluded) {
        await excludeFromGit(folder);
        excluded = true;
      }
      let name = logFileName(check.name);
      for (let n = 2; used.has(name); n++) name = logFileName(`${check.name}-${n}`);
      used.add(name);
      if (!noLinkOn(folder, posix.join(dir, name)))
        throw new Error('its path holds a symbolic link');
      await mkdir(join(folder, dir), { recursive: true });
      await writeFile(join(folder, dir, name), text);
      saved.push({ check, path: posix.join(dir, name), bytes: Buffer.byteLength(text) });
    } catch (error) {
      process.stderr.write(
        `cannot save the CI log of ${check.name}: ${(error as Error).message}\n`,
      );
      saved.push({ check, path: null, bytes: 0 });
    }
  }
  return saved;
}

/**
 * Removes the saved logs of the pull request `number` of the repository `slug` in the session
 * folder `folder`, but those of the commit `keepCommit`. Null removes them all.
 */
export function removeOldCiLogs(
  folder: string,
  slug: string,
  number: number,
  keepCommit: string | null,
): void {
  const logs = join(folder, repoDir(slug));
  if (!existsSync(logs) || !noLinkOn(folder, repoDir(slug))) return;
  const keep = keepCommit ? `${number}-${shortSha(keepCommit)}` : null;
  for (const name of readdirSync(logs))
    if (name.startsWith(`${number}-`) && name !== keep)
      rmSync(join(logs, name), { recursive: true, force: true });
}

/** Removes every saved log of the session folder `folder`, and `.sessionhub` when it is then empty. */
export function removeAllCiLogs(folder: string): void {
  if (!noLinkOn(folder, LOGS)) return;
  rmSync(join(folder, LOGS), { recursive: true, force: true });
  const root = join(folder, ROOT);
  if (existsSync(root) && readdirSync(root).length === 0) rmdirSync(root);
}
