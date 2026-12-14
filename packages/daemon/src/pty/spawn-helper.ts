import { chmodSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

/**
 * On macOS, node-pty starts each terminal through its `spawn-helper` binary. Package
 * managers can unpack that binary without its execute bit, and every spawn then fails
 * with "posix_spawnp failed". This sets the bit again. It returns the helpers it changed.
 */
export function makeSpawnHelperExecutable(
  ptyDir = dirname(createRequire(import.meta.url).resolve('node-pty/package.json')),
): string[] {
  const candidates = [
    join(ptyDir, 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper'),
    join(ptyDir, 'build', 'Release', 'spawn-helper'),
  ];
  const changed: string[] = [];
  for (const file of candidates) {
    try {
      const { mode } = statSync(file);
      if ((mode & 0o111) === 0o111) continue;
      chmodSync(file, mode | 0o755);
      changed.push(file);
    } catch {
      // Not there, or not ours to change: node-pty reports the failure on spawn.
    }
  }
  return changed;
}
