/** How many folders load at the same time. The daemon reads no folder faster with more. */
const MAX_READS = 4;

interface Read {
  root: string;
  details: boolean;
  start: () => void;
}

/**
 * Puts the reads of the folders of a Changes tab in a line, so that a session with many folders
 * does not send them all at once. The folders that `prefer` names go first. The details of the
 * other folders wait until every summary has started, and load one at a time.
 */
export class FolderReads {
  private waiting: Read[] = [];
  private running: Read[] = [];
  private preferred: string[] = [];

  /** The folders to read before the others, the most urgent one first. */
  prefer(roots: string[]): void {
    this.preferred = roots;
  }

  /** Runs `read` when its turn comes. An abort of `signal` rejects at once. */
  run<T>(
    { root, details, signal }: { root: string; details: boolean; signal: AbortSignal },
    read: () => Promise<T>,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const leave = () => {
        signal.removeEventListener('abort', onAbort);
        this.running = this.running.filter((other) => other !== entry);
        this.next();
      };
      const onAbort = () => {
        reject(signal.reason as Error);
        // A read that runs keeps its place: an abort does not stop the work of the daemon.
        this.waiting = this.waiting.filter((other) => other !== entry);
      };
      const entry: Read = {
        root,
        details,
        start: () => void read().then(resolve, reject).finally(leave),
      };
      if (signal.aborted) return reject(signal.reason as Error);
      signal.addEventListener('abort', onAbort);
      this.waiting.push(entry);
      // After the reads that start together, so that a preferred one gets one of the first places.
      queueMicrotask(() => this.next());
    });
  }

  private rank({ root, details }: Read): number {
    const place = this.preferred.indexOf(root);
    if (place >= 0) return place + (details ? this.preferred.length : 0);
    return 2 * this.preferred.length + Number(details);
  }

  private next(): void {
    while (this.running.length < MAX_READS) {
      const oneDetail = this.running.some((read) => read.details);
      const ready = this.waiting.filter((read) => !read.details || !oneDetail);
      if (ready.length === 0) return;
      const first = ready.reduce((best, read) => (this.rank(read) < this.rank(best) ? read : best));
      this.waiting = this.waiting.filter((read) => read !== first);
      this.running.push(first);
      first.start();
    }
  }
}
