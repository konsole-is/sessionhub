import { statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { headCommit, repository, uncommittedFiles } from '../git/git.ts';
import { overviewChanged, type Notifier } from '../notifier.ts';
import type { SessionRecord, Store } from '../store/store.ts';

/** The most file paths that a warning names. */
const NAMED_FILES = 5;

/** The main checkout as one read saw it. */
export interface MainCheckoutState {
  head: string | null;
  /** Each uncommitted file with its modification time, null for a deleted file. */
  uncommitted: Map<string, number | null>;
}

export interface MainCheckoutWatchOptions {
  store: Store;
  notifier: Notifier;
  /** Reads a main checkout. The default is readMainCheckout; tests make it slow. */
  readMainCheckout?: (main: string) => Promise<MainCheckoutState>;
}

function modifiedAt(path: string): number | null {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return null;
  }
}

export async function readMainCheckout(main: string): Promise<MainCheckoutState> {
  const uncommitted = new Map<string, number | null>();
  for (const rel of await uncommittedFiles(main)) uncommitted.set(rel, modifiedAt(join(main, rel)));
  return { head: await headCommit(main), uncommitted };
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
 * Watches the main checkout of each session that works in a linked worktree, so that an
 * agent learns when it changed the main checkout, for example by an absolute path.
 * Snapshots live in memory: after a restart of the daemon, the first check of a session
 * takes a new snapshot.
 */
export class MainCheckoutWatch {
  private readonly store: Store;
  private readonly notifier: Notifier;
  private readonly read: (main: string) => Promise<MainCheckoutState>;
  private readonly snapshots = new Map<string, MainCheckoutState>();
  /** The warning of a check that finished after its caller stopped waiting. */
  private readonly late = new Map<string, string>();
  /** The attention of a warning that the session has not yet shown while it waited. */
  private readonly unshown = new Map<string, string>();
  /** The running check of each session. Checks of one session run one after the other. */
  private readonly running = new Map<string, Promise<string | null>>();

  constructor(options: MainCheckoutWatchOptions) {
    this.store = options.store;
    this.notifier = options.notifier;
    this.read = options.readMainCheckout ?? readMainCheckout;
  }

  /**
   * Compares the main checkout of the session with the last snapshot, and returns the
   * warning for the agent when HEAD moved or files are new or changed since then. Each
   * change warns once. Returns null on the first check of a session, for a session
   * marked outside, and for a session whose folder is not in a linked worktree.
   *
   * A warning marks the session as needing the owner, with the attention kind
   * 'checkout'. When the session leaves that state before it waits for the owner, as a
   * Claude session does at its next tool, a later check that finds it idle without
   * attention marks it again. Never rejects.
   *
   * After `limitMs` ms, the check answers null and goes on. Its warning then comes with
   * the next check of the session.
   */
  async check(session: SessionRecord, limitMs = Infinity): Promise<string | null> {
    let waiting = true;
    const run = this.queue(session.id, async () => {
      const late = this.late.get(session.id) ?? null;
      this.late.delete(session.id);
      const warning = joinWarnings(late, await this.compare(session));
      if (warning && !waiting) this.late.set(session.id, warning);
      return warning;
    });
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<null>((done) => {
      if (Number.isFinite(limitMs)) timer = setTimeout(done, limitMs, null).unref();
    });
    try {
      return await Promise.race([run, limit]);
    } finally {
      waiting = false;
      clearTimeout(timer);
    }
  }

  /**
   * Takes the first snapshot of the session, when it has none, so that the first check
   * can warn. A session that check would skip gets no snapshot. Never rejects.
   */
  async see(session: SessionRecord): Promise<void> {
    if (this.snapshots.has(session.id)) return;
    await this.queue(session.id, async () => {
      if (!this.snapshots.has(session.id)) await this.compare(session);
      return null;
    });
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
    const repo = await repository(session.cwd);
    if (!repo?.worktree) return null;
    const now = await this.read(repo.main);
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
    if (!headMoved && files.length === 0) {
      this.markAgain(session.id);
      return null;
    }
    this.mark(session.id, attentionFor(repo.main));
    return warningText(repo.main, repo.worktree, headMoved, files);
  }

  private mark(sessionId: string, attention: string): void {
    const session = this.store.getSession(sessionId);
    if (!session || session.state === 'ended' || session.state === 'archived') return;
    this.store.updateSession(sessionId, {
      state: 'needs_you',
      attention,
      attentionKind: 'checkout',
    });
    this.store.addActivity(sessionId, attention, 'attention');
    this.unshown.set(sessionId, attention);
    this.notifier.changed('sessions');
    overviewChanged(this.notifier, this.store, sessionId);
  }

  private markAgain(sessionId: string): void {
    const attention = this.unshown.get(sessionId);
    const session = this.store.getSession(sessionId);
    if (!attention || !session) return;
    if (session.state === 'idle' && session.attention === null) {
      this.unshown.delete(sessionId);
      this.store.updateSession(sessionId, {
        state: 'needs_you',
        attention,
        attentionKind: 'checkout',
      });
      this.notifier.changed('sessions');
      overviewChanged(this.notifier, this.store, sessionId);
    } else if (session.state !== 'working') {
      this.unshown.delete(sessionId);
    }
  }
}
