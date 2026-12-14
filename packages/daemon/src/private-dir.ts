import { chmodSync, mkdirSync } from 'node:fs';

/**
 * Makes sure that a folder exists and that only the owner can open it, also when it
 * existed with wider permissions. Use it only for a folder that belongs to sessionhub.
 */
export function makePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}
