import { realpathSync, statSync } from 'node:fs';
import { basename, extname } from 'node:path';

/**
 * Extensions of plain documents, images, media and data files. The default app of each
 * shows the file and runs nothing. Source code is left out: macOS can open a `.py` or
 * `.sh` file in an app that runs it. So are HTML and SVG, whose scripts a browser runs.
 */
const PLAIN_FILES = new Set([
  // Text and data
  '.txt',
  '.md',
  '.markdown',
  '.log',
  '.json',
  '.jsonl',
  '.yaml',
  '.yml',
  '.toml',
  '.csv',
  '.tsv',
  '.xml',
  '.diff',
  '.patch',
  '.lcov',
  // Documents
  '.pdf',
  '.rtf',
  '.odt',
  '.ods',
  '.odp',
  '.docx',
  '.xlsx',
  '.pptx',
  '.epub',
  // Images
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.bmp',
  '.tif',
  '.tiff',
  '.ico',
  '.heic',
  '.avif',
  // Audio and video
  '.mp3',
  '.wav',
  '.ogg',
  '.flac',
  '.m4a',
  '.mp4',
  '.mov',
  '.webm',
  '.mkv',
]);

export interface OpenTarget {
  action: 'open' | 'reveal';
  /** The path with every symlink resolved: the path that the action was judged on. */
  path: string;
}

/**
 * How the app opens a path that the renderer asks for. `open` hands it to the desktop's
 * default app: a plain document, image, media or data file without an execute bit, or a
 * folder whose name has no extension. `reveal` shows it in its folder, for every other
 * path, such as a launcher, an app bundle or a program. Null for a path that does not
 * exist.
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
  return { action: actionFor(real, stats.isDirectory(), stats.isFile(), stats.mode), path: real };
}

function actionFor(path: string, isDirectory: boolean, isFile: boolean, mode: number) {
  // A macOS bundle, such as an .app or a .prefPane, is a folder with an extension.
  if (isDirectory) return extname(basename(path)) ? 'reveal' : 'open';
  if (!isFile || (mode & 0o111) !== 0) return 'reveal';
  return PLAIN_FILES.has(extname(path).toLowerCase()) ? 'open' : 'reveal';
}
