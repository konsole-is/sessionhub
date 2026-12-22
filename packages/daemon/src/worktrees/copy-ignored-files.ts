import { cpSync, lstatSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { git, ignoredFiles, ignoredIn } from '../git/git.ts';
import { isWithin, pathFromGit, realPath } from '../fs/folders.ts';

/** Splits a git pattern into its folder segments, without a leading or a trailing "/". */
function segments(pattern: string): string[] {
  return pattern.replace(/^\//, '').replace(/\/$/, '').split('/');
}

/**
 * True when the folder name `name` matches the segment `glob` of a git pattern. As in git,
 * `*` and `?` also match a leading dot. True also for a glob that it cannot read.
 */
function segmentMatches(name: string, glob: string): boolean {
  let source = '';
  for (let index = 0; index < glob.length; index++) {
    const char = glob[index]!;
    if (char === '*') source += '.*';
    else if (char === '?') source += '.';
    else if (char === '\\' && index + 1 < glob.length) source += escape(glob[++index]!);
    else if (char === '[') {
      const end = glob.indexOf(']', index + 2);
      if (end === -1) source += '\\[';
      // A POSIX class such as [:alpha:], or a class whose first member is "]": git
      // decides when it matches the files.
      else if (glob.slice(index + 1, end).includes('[') || /^[!^]?\]/.test(glob.slice(index + 1)))
        return true;
      else {
        const inside = glob
          .slice(index + 1, end)
          .replace(/^!/, '^')
          .replaceAll('\\', '\\\\');
        source += `[${inside}]`;
        index = end;
      }
    } else source += escape(char);
  }
  try {
    return new RegExp(`^${source}$`, 's').test(name);
  } catch {
    // A class that git reads and a RegExp does not: look into the folder.
    return true;
  }
}

function escape(char: string): string {
  return char.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

/**
 * True when the pattern `pattern` can name a file inside the ignored folder `folder` (such
 * as "config/"). A pattern without a slash in it names a file in every folder, so it counts
 * only when it names the folder itself or one of its parents: `.env` does not look into
 * node_modules.
 */
function looksInto(pattern: string, folder: string): boolean {
  if (pattern === '' || pattern.startsWith('#') || pattern.startsWith('!')) return false;
  const parts = segments(folder);
  if (!pattern.replace(/\/$/, '').includes('/'))
    return parts.some((part) => segmentMatches(part, pattern.replace(/\/$/, '')));
  const wanted = segments(pattern);
  for (let index = 0; index < Math.min(wanted.length, parts.length); index++) {
    if (wanted[index] === '**') return true;
    if (!segmentMatches(parts[index]!, wanted[index]!)) return false;
  }
  return true;
}

/** Which of `paths`, relative to `root`, git's ignore rules exclude with only `patterns`. */
async function matching(root: string, patterns: readonly string[], paths: string[]) {
  const excludes = patterns.map((pattern) => `--exclude=${pattern}`);
  const found: string[] = [];
  for (let start = 0; start < paths.length; start += 500) {
    const out = await git(root, [
      '--literal-pathspecs',
      'ls-files',
      '--others',
      '--ignored',
      '-z',
      ...excludes,
      '--',
      ...paths.slice(start, start + 500),
    ]);
    found.push(...out.split('\0').filter(Boolean));
  }
  return found;
}

export interface IgnoredFileSelection {
  hasFiles: boolean;
  copy: () => string[];
  notIgnored: string[];
}

async function ignoreInputs(root: string, paths: string[]): Promise<string[]> {
  if (!paths.length) return [];
  const files = new Set<string>();
  for (const path of paths) {
    let dir = dirname(join(root, path));
    while (isWithin(root, dir)) {
      const file = join(dir, '.gitignore');
      if (files.has(file)) break;
      files.add(file);
      if (dir === root) break;
      dir = dirname(dir);
    }
  }
  const names = ['info/exclude', 'index', 'config', 'config.worktree'];
  const metadata = await git(root, [
    'rev-parse',
    '--path-format=absolute',
    ...names.flatMap((name) => ['--git-path', name]),
  ]);
  const lines = metadata.trimEnd().split('\n');
  if (lines.length !== names.length) throw new Error('Cannot identify the destination Git files');
  return [...files, ...lines.map((file) => pathFromGit(file))];
}

function stamp(file: string) {
  const info = lstatSync(file, { bigint: true, throwIfNoEntry: false });
  return info && `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
}

/**
 * Selects ignored files matching `patterns` in `from`. For a deferred copy, await the
 * returned check and confirm occupancy before calling `copy` for the copied paths.
 * Files Git does not ignore in `to` go in `notIgnored` and are never copied.
 * `patterns` use git's ignore syntax: they apply in list order, the last one that matches a
 * path decides, and one that starts with "!" takes a path out. A pattern without a slash
 * does not look into a folder that git ignores as a whole, unless it names that folder.
 * Keeps the file mode, copies a symlink as a symlink, and never overwrites a file that
 * exists in `to`. Throws if the destination changes or a copy fails.
 */
export async function prepareIgnoredFiles(
  from: string,
  to: string,
  patterns: readonly string[],
  unchanged: () => boolean,
  deferred = false,
): Promise<() => Promise<IgnoredFileSelection>> {
  const active = patterns.filter((pattern) => !/[\r\n]/.test(pattern));
  if (active.length === 0) return async () => ({ hasFiles: false, copy: () => [], notIgnored: [] });
  const candidates = new Set<string>();
  for (const entry of await ignoredFiles(from)) {
    if (!entry.endsWith('/')) candidates.add(entry);
    else if (active.some((pattern) => looksInto(pattern, entry)))
      for (const file of await ignoredFiles(from, entry)) candidates.add(file);
  }
  const target = realPath(to);
  const matched = (await matching(from, active, [...candidates])).sort();
  const inputs = deferred ? await ignoreInputs(to, matched) : [];
  const copy = (files: string[]) => {
    if (!unchanged()) throw new Error('The worktree changed before copying ignored files');
    const copied: string[] = [];
    for (const path of files) {
      const destination = join(to, path);
      if (exists(destination) || !insideFolder(target, dirname(destination))) continue;
      mkdirSync(dirname(destination), { recursive: true });
      cpSync(join(from, path), destination, {
        verbatimSymlinks: true,
        force: false,
        errorOnExist: false,
      });
      copied.push(path);
    }
    return copied;
  };
  return async () => {
    const before = inputs.map(stamp);
    const ignored = new Set(await ignoredIn(to, matched));
    return {
      hasFiles: ignored.size > 0,
      copy: () => {
        if (ignored.size && inputs.some((file, i) => stamp(file) !== before[i]))
          throw new Error('The destination ignore rules changed before copying ignored files');
        return copy(matched.filter((file) => ignored.has(file)));
      },
      notIgnored: matched.filter((file) => !ignored.has(file)),
    };
  };
}

/**
 * True when the folder `folder` is in the folder `root` after symlinks are followed. A
 * tracked symlink on the base can point a folder of the worktree elsewhere.
 */
function insideFolder(root: string, folder: string): boolean {
  let existing = folder;
  while (!exists(existing)) existing = dirname(existing);
  return isWithin(root, realPath(existing));
}

function exists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}
