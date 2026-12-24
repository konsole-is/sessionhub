import type { Restartable } from './restart-daemon.ts';

/**
 * Lets the daemon find a program that the user installed after it started: it keeps the PATH of
 * its start. Never stops a live session. Resolves whether the daemon restarts.
 */
export async function lookAgain(
  daemon: Restartable,
  readPath: () => Promise<void>,
): Promise<boolean> {
  await readPath();
  const { live } = await daemon.restartStatus();
  if (live.length > 0) return false;
  await daemon.restartDaemon();
  return true;
}
