import { lstatSync, readlinkSync } from 'node:fs';
import { basename, join } from 'node:path';
import { headCommitOrFail, repository, uncommittedFilesOrFail } from '../git/git.ts';
import { overviewChanged, type Notifier } from '../notifier.ts';
import type { SessionRecord, Store } from '../store/store.ts';
import { realPathOrSame } from '../fs/folders.ts';

/** The most file paths that a warning names. */
const NAMED_FILES = 5;

/** How long one read of a main checkout may take before the watch gives it up. */
const READ_LIMIT_MS = 30_000;

/** A compare that waits for its turn, and the checks that wait for its result. */
interface Run {
  promise: Promise<string | null>;
  waiting: number;
  /** Whether a check returned the warning of the run, which goes to one check only. */
  delivered: boolean;
}

/** The main checkout as one read saw it. */
export interface MainCheckoutState {
  head: string | null;
  /** Each uncommitted file with a value that changes when the file changes, null for a deleted file. */
  uncommitted: Map<string, string | null>;
}

export interface MainCheckoutWatchOptions {
  store: Store;
  notifier: Notifier;
  /** Reads a main checkout. The default is readMainCheckout; tests make it slow. */
  readMainCheckout?: (main: string) => Promise<MainCheckoutState>;
  /** How long a read may take before the watch gives it up. Tests make it short. */
  readLimitMs?: number;
}

/** A value that changes when the file at `path` changes, also when a symlink points elsewhere. */
function fingerprint(path: string): string | null {
  try {
    const stats = lstatSync(path);
    return stats.isSymbolicLink() ? `${stats.mtimeMs} ${readlinkSync(path)}` : `${stats.mtimeMs}`;
  } catch {
    return null;
  }
}

/** Reads a main checkout. Rejects when git fails. */
export async function readMainCheckout(main: string): Promise<MainCheckoutState> {
  const uncommitted = new Map<string, string | null>();
  for (const rel of await uncommittedFilesOrFail(main, READ_LIMIT_MS))
    uncommitted.set(rel, fingerprint(join(main, rel)));
  return { head: await headCommitOrFail(main, READ_LIMIT_MS), uncommitted };
}

function joinWarnings(first: string | null, second: string | null): string | null {
  return [first, second].filter(Boolean).join('\n\n') || null;
}

/** The attention of a session whose main checkout changed. */
function attentionFor(main: string): string {
  return `Changed files in the main checkout of ${basename(main)}`;
}

function warningText(
  main: string,
  worktree: string,
  headMoved: { from: string | null; to: string | null } | null,
  files: string[],
): string {
  const lines = [
    `sessionhub warning: the main checkout of ${basename(main)} at ${main} changed. This session works in the linked worktree ${worktree}.`,
  ];
  if (headMoved)
    lines.push(
      `HEAD of the main checkout moved from ${headMoved.from?.slice(0, 12) ?? 'nothing'} to ${headMoved.to?.slice(0, 12) ?? 'nothing'}.`,
    );
  if (files.length > 0) {
    lines.push('Changed files in the main checkout:');
    for (const file of files.slice(0, NAMED_FILES)) lines.push(`- ${file}`);
    if (files.length > NAMED_FILES) lines.push(`- and ${files.length - NAMED_FILES} more`);
  }
  lines.push(
    `If you made these changes, move the work into ${worktree} and restore the main checkout. The owner can also change the main checkout while you work. Do not touch a change that you did not make.`,
  );
  return lines.join('\n');
}

/**
 * The main checkout and the linked worktree that hold the folder of `session`, or null when
 * the folder is not in a linked worktree or its main checkout is not known.
 */
async function watchedRepository(
  session: SessionRecord,
): Promise<{ main: string; worktree: string } | null> {
  const repo = await repository(session.cwd);
  if (!repo?.worktree) return null;
  const created = session.createdWorktree;
  if (created?.mainCheckout && realPathOrSame(created.path) === realPathOrSame(repo.worktree))
    return { main: created.mainCheckout, worktree: repo.worktree };
  // Git names the git folder of the repository, which is the main checkout only when it
  // holds a ".git" entry. A git folder elsewhere does not lead back to its checkout.
  if (!hasEntry(join(repo.main, '.git'))) return null;
  return { main: repo.main, worktree: repo.worktree };
}

function hasEntry(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Watches the main checkout of each session that works in a linked worktree, so that an
 * agent learns when it changed the main checkout, for example by an absolute path.
 * Snapshots live in memory: after a restart of the daemon, the first check of a session
 * takes a new snapshot.
 */
export class MainCheckoutWatch {
  private readonly store: Store;
  private readonly notifier: Notifier;
  private readonly read: (main: string) => Promise<MainCheckoutState>;
  private readonly readLimitMs: number;
  /** The compare of each session that waits behind the running one. */
  private readonly next = new Map<string, Run>();
  private readonly snapshots = new Map<string, MainCheckoutState>();
  /** The sessions that see has looked at. */
  private readonly seen = new Set<string>();
  /** The warning of a check that finished after its caller stopped waiting. */
  private readonly late = new Map<string, string>();
  /** The attention of a warning, until the end of the turn. */
  private readonly unshown = new Map<string, string>();
  /** The running check of each session. Checks of one session run one after the other. */
  private readonly running = new Map<string, Promise<string | null>>();

  constructor(options: MainCheckoutWatchOptions) {
    this.store = options.store;
    this.notifier = options.notifier;
    this.read = options.readMainCheckout ?? readMainCheckout;
    this.readLimitMs = options.readLimitMs ?? READ_LIMIT_MS;
  }

  /**
   * Compares the main checkout of the session with the last snapshot, and returns the
   * warning for the agent when HEAD moved or files are new or changed since then. Each
   * change warns once. Returns null on the first check of a session, for a session
   * marked outside, and for a session whose folder is not in a linked worktree.
   *
   * A warning marks the session as needing the owner, with the attention kind
   * 'checkout', unless the session already waits for the owner for another reason, such
   * as a permission prompt. Never rejects.
   *
   * After `limitMs` ms, the check answers null and goes on. Its warning then comes with
   * a later check of the session.
   */
  async check(session: SessionRecord, limitMs = Infinity): Promise<string | null> {
    const ready = this.late.get(session.id) ?? null;
    this.late.delete(session.id);
    // Checks that come while a compare waits share it, so a slow git piles up no reads.
    const run = this.next.get(session.id) ?? this.nextRun(session);
    if (ready) return ready;
    run.waiting++;
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<null>((done) => {
      if (Number.isFinite(limitMs)) timer = setTimeout(done, limitMs, null).unref();
    });
    try {
      const warning = await Promise.race([run.promise, limit]);
      if (warning === null || run.delivered) return null;
      run.delivered = true;
      return warning;
    } finally {
      run.waiting--;
      clearTimeout(timer);
    }
  }

  private nextRun(session: SessionRecord): Run {
    const run: Run = { promise: Promise.resolve(null), waiting: 0, delivered: false };
    this.next.set(session.id, run);
    run.promise = this.queue(session.id, async () => {
      if (this.next.get(session.id) === run) this.next.delete(session.id);
      const own = await this.compare(session);
      // A check that comes during the read can return the waiting warning at once.
      const late = this.late.get(session.id) ?? null;
      this.late.delete(session.id);
      const warning = joinWarnings(late, own);
      if (warning && run.waiting === 0) this.late.set(session.id, warning);
      return warning;
    });
    return run;
  }

  /**
   * Marks the session again as needing the owner for the warning of the turn, when the
   * session has no attention. Call it at the end of each turn that the agent does not go on
   * with, since the next tool of the agent clears the attention. A warning counts for one
   * end of a turn, also when another attention hides it there.
   */
  turnEnded(sessionId: string): void {
    const attention = this.unshown.get(sessionId);
    this.unshown.delete(sessionId);
    const session = this.store.getSession(sessionId);
    if (!attention || !session || session.state === 'ended' || session.state === 'archived') return;
    if (session.attention !== null) return;
    this.setAttention(sessionId, attention);
  }

  /**
   * At its first call for a session, takes the first snapshot of the session when it has
   * none, so that the first check can warn. A session that check would skip gets no
   * snapshot. Never rejects.
   */
  async see(session: SessionRecord): Promise<void> {
    if (this.seen.has(session.id)) return;
    this.seen.add(session.id);
    await this.queue(session.id, async () => {
      if (!this.snapshots.has(session.id)) await this.compare(session);
      return null;
    });
  }

  /**
   * Drops what the watch holds for the session. Call it when the session is archived: a
   * check of an archived session then keeps nothing.
   */
  forget(sessionId: string): void {
    for (const map of [this.next, this.snapshots, this.late, this.unshown]) map.delete(sessionId);
    this.seen.delete(sessionId);
  }

  private queue(sessionId: string, run: () => Promise<string | null>): Promise<string | null> {
    const before = this.running.get(sessionId) ?? Promise.resolve(null);
    const next = before
      .then(run)
      .catch(() => null)
      .finally(() => {
        if (this.running.get(sessionId) === next) this.running.delete(sessionId);
      });
    this.running.set(sessionId, next);
    return next;
  }

  private async compare(session: SessionRecord): Promise<string | null> {
    if (session.outside) return null;
    const repo = await watchedRepository(session);
    if (!repo) return null;
    let now: MainCheckoutState;
    let timer: NodeJS.Timeout | undefined;
    try {
      now = await Promise.race([
        this.read(repo.main),
        new Promise<never>((_, fail) => {
          timer = setTimeout(() => fail(new Error('the read took too long')), this.readLimitMs);
          timer.unref();
        }),
      ]);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
    // The session can be archived and forgotten while git reads.
    if (this.store.getSession(session.id)?.state === 'archived') return null;
    const last = this.snapshots.get(session.id);
    this.snapshots.set(session.id, now);
    // A file that left the list was restored or committed: the commit moves HEAD.
    const files = last
      ? [...now.uncommitted]
          .filter(([file, at]) => !last.uncommitted.has(file) || last.uncommitted.get(file) !== at)
          .map(([file]) => file)
          .sort()
      : [];
    const headMoved = last && last.head !== now.head ? { from: last.head, to: now.head } : null;
    if (!headMoved && files.length === 0) return null;
    this.mark(session.id, attentionFor(repo.main));
    return warningText(repo.main, repo.worktree, headMoved, files);
  }

  private mark(sessionId: string, attention: string): void {
    const session = this.store.getSession(sessionId);
    if (!session || session.state === 'ended' || session.state === 'archived') return;
    this.store.addActivity(sessionId, attention, 'attention');
    this.unshown.set(sessionId, attention);
    // An answer to a permission prompt needs its attention kind.
    if (session.attention !== null && session.attentionKind !== 'checkout') return;
    this.setAttention(sessionId, attention);
  }

  private setAttention(sessionId: string, attention: string): void {
    this.store.updateSession(sessionId, {
      state: 'needs_you',
      attention,
      attentionKind: 'checkout',
    });
    this.notifier.changed('sessions');
    overviewChanged(this.notifier, this.store, sessionId);
  }
}
