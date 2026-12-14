import { realpathSync, statSync } from 'node:fs';
import { basename, extname } from 'node:path';

/**
 * Extensions of plain documents, images, media and data files. The default app of each
 * shows the file and runs nothing. Source code is left out: macOS can open a `.py` or
 * `.sh` file in an app that runs it.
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
  '.html',
  '.htm',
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
  '.svg',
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

/**
 * How the app opens a path that the renderer asks for. `open` hands it to the desktop's
 * default app: a plain document, image, media or data file without an execute bit, or a
 * folder whose name has no extension. `reveal` shows it in its folder, for every other
 * path, such as a launcher, an app bundle or a program. `missing` for a path that does
 * not exist. A symlink is judged by the file that it names.
 */
export function openAction(path: string): 'open' | 'reveal' | 'missing' {
  let real: string;
  let stats;
  try {
    real = realpathSync(path);
    stats = statSync(real);
  } catch {
    return 'missing';
  }
  // A macOS bundle, such as an .app or a .prefPane, is a folder with an extension.
  if (stats.isDirectory()) return extname(basename(real)) ? 'reveal' : 'open';
  if (!stats.isFile() || (stats.mode & 0o111) !== 0) return 'reveal';
  return PLAIN_FILES.has(extname(real).toLowerCase()) ? 'open' : 'reveal';
}
