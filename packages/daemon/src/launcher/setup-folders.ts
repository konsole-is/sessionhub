import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import type { Config, SetupFolder } from '@sessionhub/protocol';
import { expandHome } from '../config.ts';
import { folderIdentity, isWithin, realPathOrNull } from '../fs/folders.ts';
import { findRepositories, limiter, SCAN_CONCURRENCY } from './launcher.ts';

/** Where people often keep their repositories, below the home folder. */
const COMMON = [
  'code',
  'Code',
  'src',
  'dev',
  'Developer',
  'projects',
  'Projects',
  'repos',
  'git',
  'workspace',
  'work',
  'source/repos',
];

const isFolder = (path: string) =>
  stat(path).then(
    (found) => found.isDirectory(),
    () => false,
  );

/**
 * The folders that the launcher searches, in the order of the configuration, then the common
 * folders in `home` that hold a repository and that the launcher does not search yet.
 */
export async function setupFolders(
  { roots, scanDepth }: Pick<Config, 'roots' | 'scanDepth'>,
  home = homedir(),
): Promise<SetupFolder[]> {
  const limited = limiter(SCAN_CONCURRENCY);
  const read = async (path: string, configured: boolean) => {
    const folder = expandHome(path, home);
    const exists = await isFolder(folder);
    const found = exists ? await findRepositories(folder, scanDepth, limited) : [];
    return { path, configured, exists, found };
  };

  const listed: Array<{ real: string; identity: string | null }> = [];
  /** Lists the real folder of `path`, or returns false when a listed folder is it or holds it. */
  const list = (path: string): boolean => {
    const real = realPathOrNull(expandHome(path, home));
    if (real === null) return false;
    // On macOS, a real path keeps the case that the user typed, so names alone do not tell.
    const identity = folderIdentity(real);
    if (listed.some((each) => isWithin(each.real, real) || each.identity === identity))
      return false;
    listed.push({ real, identity });
    return true;
  };
  for (const root of roots) list(root);
  // The names as the disk has them, because `code` also opens `Code` on macOS and Windows.
  const names = new Set(await readdir(home).catch(() => []));
  const common = COMMON.filter((path) => names.has(path.split('/')[0]!))
    .map((path) => `~/${path}`)
    .filter(list);

  const [configured, suggested] = await Promise.all([
    Promise.all(roots.map((path) => read(path, true))),
    Promise.all(common.map((path) => read(path, false))),
  ]);
  const seen = new Set<string>();
  return [...configured, ...suggested.filter(({ found }) => found.length > 0)].map(
    ({ found, ...folder }) => {
      const before = seen.size;
      for (const repository of found) seen.add(repository);
      return { ...folder, repositories: found.length, added: seen.size - before };
    },
  );
}
