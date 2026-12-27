/**
 * Gives a function to call at each change. It runs `read` once at a time, and one time more
 * after a change that came during a read. A failed read waits for the next change.
 */
export function readLatest(read: () => Promise<void>): () => void {
  let reading = false;
  let changed = false;
  const run = async () => {
    if (reading) {
      changed = true;
      return;
    }
    reading = true;
    do {
      changed = false;
      await read().catch(() => {});
    } while (changed);
    reading = false;
  };
  return () => void run();
}
