// electron-builder runs this after it copies the app and before it signs it.
// If packaging drops the execute bit of the macOS spawn-helper of node-pty, every
// terminal then fails with "posix_spawnp failed" (see packages/daemon/src/pty/spawn-helper.ts).
import { chmodSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';

export default function afterPack({ appOutDir }) {
  for (const entry of readdirSync(appOutDir, { recursive: true })) {
    if (basename(entry) === 'spawn-helper') chmodSync(join(appOutDir, entry), 0o755);
  }
}
