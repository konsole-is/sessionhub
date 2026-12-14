import { statSync } from 'node:fs';
import { extname } from 'node:path';

/** Extensions of files and bundles that a desktop opens by running them. */
const LAUNCHERS = new Set([
  '.app',
  '.appimage',
  '.bash',
  '.command',
  '.desktop',
  '.jar',
  '.mpkg',
  '.pkg',
  '.run',
  '.sh',
  '.terminal',
  '.tool',
  '.workflow',
  '.zsh',
]);

/**
 * How the app opens a path that the renderer asks for. `open` hands it to the desktop's
 * default app. `reveal` shows it in its folder, for a path that the desktop would run:
 * a launcher, an app bundle or a file with an execute bit. `missing` for a path that
 * does not exist.
 */
export function openAction(path: string): 'open' | 'reveal' | 'missing' {
  let stats;
  try {
    stats = statSync(path);
  } catch {
    return 'missing';
  }
  if (LAUNCHERS.has(extname(path).toLowerCase())) return 'reveal';
  if (stats.isFile() && (stats.mode & 0o111) !== 0) return 'reveal';
  return 'open';
}
