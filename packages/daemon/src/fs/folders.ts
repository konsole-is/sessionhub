import { realpathSync } from 'node:fs';
import { posix, win32 } from 'node:path';

/**
 * The path with every symlink resolved, so that two names of one folder compare equal.
 * On Windows also with the case that the disk has, and without short names such as
 * `RUNNER~1`. Throws when the path does not exist.
 */
export function realPath(path: string): string {
  return process.platform === 'win32' ? realpathSync.native(path) : realpathSync(path);
}

/** `realPath`, or null for a path that cannot be resolved, such as one that does not exist. */
export function realPathOrNull(path: string): string | null {
  try {
    return realPath(path);
  } catch {
    return null;
  }
}

/** `realPath`, or `path` itself when it cannot be resolved. */
export function realPathOrSame(path: string): string {
  return realPathOrNull(path) ?? path;
}

/**
 * Whether the absolute path `path` is the folder `root` or is inside it. It compares names
 * only, so resolve both paths first when a symlink must not lead out of the folder. On
 * Windows, the case of the names and the kind of slash do not count.
 */
export function isWithin(
  root: string,
  path: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const { relative, isAbsolute, sep } = platform === 'win32' ? win32 : posix;
  const rest = relative(root, path);
  // Between two drives, the relative path on Windows is absolute.
  return rest !== '..' && !rest.startsWith(`..${sep}`) && !isAbsolute(rest);
}

/** Whether the absolute path `path` is inside the folder `root`, and not the folder itself. */
export function isBelow(
  root: string,
  path: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const { relative } = platform === 'win32' ? win32 : posix;
  return isWithin(root, path, platform) && relative(root, path) !== '';
}

/**
 * Whether the absolute path `path` is on a network share and in none of `folders`. Only
 * Windows has such paths. To open one sends the login of the owner to the server that it
 * names, so do not open such a path from a source that the owner does not control.
 */
export function isOnOtherShare(
  path: string,
  folders: string[],
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform !== 'win32' || !/^[\\/]{2}/.test(path)) return false;
  return !folders.some((folder) => isWithin(folder, path, platform));
}

/**
 * The path of `path` from the folder `root`, with `/` on every system, as git and the diffs
 * write the paths of a repository.
 */
export function pathInRepository(
  root: string,
  path: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform !== 'win32') return posix.relative(root, path);
  return win32.relative(root, path).replaceAll('\\', '/');
}

/**
 * An absolute path that git printed, in the form that this system and `realPath` use. Git
 * prints `C:/repo` on Windows.
 */
export function pathFromGit(path: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32') return path;
  return path.replaceAll('/', '\\').replace(/^[a-z]:/, (drive) => drive.toUpperCase());
}
