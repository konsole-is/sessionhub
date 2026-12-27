import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { basename, dirname, extname, isAbsolute, normalize } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ResultOf } from '@sessionhub/protocol';
import { launchEditor } from '@sessionhub/daemon/editor';
import { leadsToOtherShare } from '@sessionhub/daemon/folders';
import type { OpenPlace } from '../shared/bridge.ts';
import { isHtmlFile, usesDesktopViewer } from '../shared/viewer.ts';

// Source files go only to the configured editor. A desktop association can run a script.
const EDITOR_EXTENSIONS = new Set(
  `txt md markdown mdx rst adoc log json jsonc jsonl yaml yml toml csv tsv diff patch lcov
   ini cfg conf properties env sql graphql proto tf lock gitignore gitattributes editorconfig
   ts mts cts tsx js mjs cjs jsx go mod sum py pyi rs java kt kts rb sh bash zsh fish ps1
   css scss sass less html htm xml c h cc cpp cxx hpp cs php swift lua vue svelte tpl
   dart ex exs erl fs scala groovy pl r jl zig hs clj vim tex`.split(/\s+/),
);
const EDITOR_NAMES = new Set([
  'readme',
  'license',
  'changelog',
  'authors',
  'contributing',
  'makefile',
  'dockerfile',
  'gemfile',
  'rakefile',
  'justfile',
  'procfile',
]);

export function projectReference(file: ResultOf<'projects.file'>) {
  if ('path' in file) {
    const info = lstatSync(file.path, { throwIfNoEntry: false });
    if (info?.isFile() && info.nlink === 1) return file.path;
  }
  throw new Error('Project reference unavailable.');
}

export interface OpenTarget {
  action: 'open' | 'edit' | 'reveal';
  /** The path with every symlink resolved: the path that the action was judged on. */
  path: string;
}

/**
 * Text and source files open in the configured editor. Plain media, documents and
 * folders use the desktop viewer. Reveal other paths in their folder. A missing
 * path has no target.
 */
export function openTarget(path: string): OpenTarget | null {
  let real: string;
  let stats;
  try {
    real = realpathSync(path);
    stats = statSync(real);
  } catch {
    return null;
  }
  let action = actionFor(real, stats.isDirectory(), stats.isFile(), stats.mode);
  if (action === 'open' && stats.isFile() && looksLikeMarkup(real)) action = 'reveal';
  return { action, path: real };
}

/**
 * Whether the file starts with `<` after a byte order mark and white space. Without GNOME
 * or KDE, xdg-open can choose the app by content, and a browser runs the scripts of
 * HTML in a mislabeled document.
 */
function looksLikeMarkup(path: string): boolean {
  const head = Buffer.alloc(512);
  let length: number;
  try {
    const fd = openSync(path, 'r');
    try {
      length = readSync(fd, head, 0, head.length, 0);
    } finally {
      closeSync(fd);
    }
  } catch {
    return true;
  }
  const bytes = head.subarray(0, length);
  const wide = bytes.subarray(2, length - (length % 2));
  let text: string;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) text = wide.toString('utf16le');
  else if (bytes[0] === 0xfe && bytes[1] === 0xff)
    text = Buffer.from(wide).swap16().toString('utf16le');
  else text = bytes.toString('utf8');
  return text
    .replace(/^\uFEFF/, '')
    .trimStart()
    .startsWith('<');
}

function actionFor(
  path: string,
  isDirectory: boolean,
  isFile: boolean,
  mode: number,
): OpenTarget['action'] {
  // A macOS bundle, such as an .app or a .prefPane, is a folder with an extension.
  if (isDirectory) return extname(basename(path)) ? 'reveal' : 'open';
  if (!isFile || (mode & 0o111) !== 0) return 'reveal';
  const name = basename(path).toLowerCase();
  if (
    EDITOR_NAMES.has(name) ||
    (name.includes('.') && EDITOR_EXTENSIONS.has(name.slice(name.lastIndexOf('.') + 1)))
  )
    return 'edit';
  return usesDesktopViewer(path) ? 'open' : 'reveal';
}

/** What `openPath` does with a path. `refused` tells the owner why nothing opened. */
export interface PathOpeners {
  editor: (path: string) => Promise<void> | void;
  folder: (path: string) => void;
  viewer: (path: string) => Promise<void> | void;
  refused: (reason: string) => void;
}

/** How long a click waits for the daemon before the path is refused. */
export const FOLDERS_TIMEOUT_MS = 10_000;

/**
 * Opens a path with the opener that `openTarget` gives it. A missing path opens nothing. On
 * Windows, a path that leads to a network share with none of the folders of `trustedFolders` is
 * refused, and so is each path when that call fails or takes longer than FOLDERS_TIMEOUT_MS.
 */
export async function openPath(
  path: string,
  trustedFolders: () => Promise<string[]>,
  open: PathOpeners,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  if (typeof path !== 'string' || !isAbsolute(path)) return;
  if (platform === 'win32') {
    let folders: string[];
    try {
      folders = await inTime(trustedFolders());
    } catch (error) {
      return open.refused(`sessionhub could not check ${path}. ${(error as Error).message}`);
    }
    // Keep this directly before `openTarget`, which contacts the server of a share. An agent
    // can replace a folder of the path with a link to a share during any wait between the two.
    if (leadsToOtherShare(path, folders, platform))
      return open.refused(`${path} is on a network share that holds no folder of this session.`);
  }
  const target = openTarget(path);
  if (target?.action === 'edit') await open.editor(target.path);
  else if (target?.action === 'reveal') open.folder(target.path);
  else if (target?.action === 'open') await open.viewer(target.path);
}

async function inTime<T>(answer: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('The daemon did not answer.')), FOLDERS_TIMEOUT_MS);
  });
  try {
    return await Promise.race([answer, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The address of an HTML file for the browser, with every symlink resolved. Null for a path
 * that does not name a regular HTML file: the desktop can run a file of another type.
 */
export function browserAddress(path: string): string | null {
  try {
    const real = realpathSync(path);
    return isHtmlFile(real) && statSync(real).isFile() ? pathToFileURL(real).href : null;
  } catch {
    return null;
  }
}

/** Opens a file with the opener of `place`. Rejects when the file did not open. */
export async function openInPlace(
  place: OpenPlace,
  path: string,
  open: Record<OpenPlace, (target: string) => Promise<void> | void>,
): Promise<void> {
  if (typeof path !== 'string' || !isAbsolute(path)) throw new Error('The path is not absolute.');
  if (!existsSync(path)) throw new Error(`${path} does not exist.`);
  // The window joins paths with `/`, also on Windows.
  if (place === 'folder') return open.folder(normalize(path));
  if (place === 'editor') return open.editor(normalize(path));
  if (place === 'viewer') {
    const target = openTarget(path);
    if (target?.action === 'open') return open.viewer(target.path);
    return open.folder(target?.path ?? normalize(path));
  }
  const address = browserAddress(path);
  if (!address) throw new Error(`${path} is not an HTML file.`);
  await open.browser(address);
}

export async function openInEditor(
  editor: string,
  path: string,
  pathReady: Promise<void>,
  line = 1,
): Promise<void> {
  await pathReady;
  await launchEditor(editor, path, line, dirname(path), process.env);
}
