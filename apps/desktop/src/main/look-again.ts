/**
 * Lets the daemon find a program that the user installed after it started: it keeps the PATH of
 * its start. `restartIfIdle` must not stop a live session or terminal. Resolves whether the daemon
 * restarts.
 */
export async function lookAgain(
  restartIfIdle: () => Promise<boolean>,
  readPath: () => Promise<void>,
): Promise<boolean> {
  await readPath();
  return restartIfIdle();
}
