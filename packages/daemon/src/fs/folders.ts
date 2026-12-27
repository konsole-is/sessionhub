import { lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { posix, win32 } from 'node:path';

export function folderIdentity(path: string): string | null {
  try {
    const stat = lstatSync(path, { bigint: true });
    return stat.isDirectory() ? `${stat.dev}:${stat.ino}:${stat.birthtimeNs}` : null;
  } catch {
    return null;
  }
}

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

const MAX_LINKS = 40;

/** The target of the symlink `path`, or null when it is not one that can be read. */
function linkTarget(path: string): string | null {
  try {
    return readlinkSync(path);
  } catch {
    return null;
  }
}

/**
 * Whether the absolute path `path` is on a network share that holds none of `folders`, or
 * goes through a symlink to one. Only Windows has such paths. To open one sends the login of
 * the owner to the server that it names, so do not open or resolve such a path from a source
 * that the owner does not control.
 */
export function leadsToOtherShare(
  path: string,
  folders: string[],
  platform: NodeJS.Platform = process.platform,
  readLink: (path: string) => string | null = linkTarget,
): boolean {
  if (platform !== 'win32') return false;
  const rootOf = (name: string) => win32.parse(plainShareName(name)).root;
  const known = new Set(folders.map((folder) => rootOf(folder).toLowerCase()));
  let current = path;
  for (let links = 0; links <= MAX_LINKS; links++) {
    if (DOTS_IN_LONG_NAME.test(current)) return true;
    const root = rootOf(current);
    if (root.startsWith('\\\\') && !LOCAL_ROOT.test(root) && !known.has(root.toLowerCase()))
      return true;
    const next = followFirstLink(win32.resolve(current), readLink);
    if (next === null) return false;
    current = next;
  }
  return true;
}

/** The long name of a drive or a volume, such as `\\?\C:\`, which is not a share. */
const LOCAL_ROOT = /^\\\\[?.]\\(?:[a-z]:|volume\{[0-9a-f-]+\})\\$/i;

/**
 * A `.` or `..` in a name that starts with `\\?\` or `\\.\`. Windows and Node.js do not agree on
 * the server that such a name leads to.
 */
const DOTS_IN_LONG_NAME = /^[\\/]{2}[?.][\\/](?:.*[\\/])?\.{1,2}(?:[\\/]|$)/s;

/**
 * The full Windows path `path`, with a share as `\\server\share`. Node.js gives every
 * `\\?\UNC\server\share` the root `\\?\UNC\`, so two servers have the same root in that form.
 */
function plainShareName(path: string): string {
  const full = win32.resolve(path);
  return win32.resolve(full.replace(/^\\\\[?.]\\UNC\\(?=[^\\]+\\[^\\]+)/i, '\\\\'));
}

/**
 * The full Windows path `path` with its first symlink replaced by the target, or null without
 * one. A target with DOTS_IN_LONG_NAME comes back alone, as it is.
 */
function followFirstLink(path: string, readLink: (path: string) => string | null): string | null {
  const { root } = win32.parse(path);
  const names = path.slice(root.length).split('\\').filter(Boolean);
  let folder = root;
  for (const [index, name] of names.entries()) {
    const entry = win32.join(folder, name);
    // `resolve` takes `\??\` for a folder of the drive, and `\\?\` for a root of its own.
    const target = readLink(entry)?.replace(/^\\\?\?\\/, '\\\\?\\');
    if (target !== undefined) {
      if (DOTS_IN_LONG_NAME.test(target)) return target;
      const full = win32.resolve(folder, target);
      // Not `resolve`, which takes a name such as `D:stream` for a path on another drive.
      return win32.join(full, ...names.slice(index + 1));
    }
    folder = entry;
  }
  return null;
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
