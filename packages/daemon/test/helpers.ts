import { execFileSync, spawn } from 'node:child_process';
import { existsSync, linkSync, mkdtempSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { resolvePaths, shellQuote, type Paths } from '@sessionhub/protocol/node';
import { slashed } from '../../../test/platform.ts';
import { Notifier } from '../src/notifier.ts';
import { NOT_FOLLOWED } from '../src/review-sessions/following.ts';
import { stripAnsi } from '../src/pty/scrollback.ts';
import { openDatabase, type Database } from '../src/store/db.ts';
import { NO_HOST_DATA, Store, type ReviewRecord, type SessionRecord } from '../src/store/store.ts';

/** Whether a process with this id runs. */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The file of the fake agent, as a shell reads it. */
export const fakeAgent = slashed(
  fileURLToPath(new URL('./fixtures/fake-agent.mjs', import.meta.url)),
);
/** The command that starts the fake agent in a shell. */
export const fakeAgentCommand = `${shellQuote(slashed(process.execPath))} ${shellQuote(fakeAgent)}`;

/** Puts Node.js in the folder `dir` under the name `codex`, and gives its path for a shell. */
export function fakeCodex(dir: string): string {
  // A link needs no special rights on Windows when it is a hard link.
  if (process.platform === 'win32') linkSync(process.execPath, join(dir, 'codex.exe'));
  else symlinkSync(process.execPath, join(dir, 'codex'));
  return slashed(join(dir, 'codex'));
}

/**
 * The output of a terminal without escape sequences and line ends. Windows breaks a line
 * that is wider than the terminal.
 */
export function oneLine(output: string): string {
  return stripAnsi(output).replaceAll(/[\r\n]/g, '');
}

/** The longest Unix socket path, in bytes, that macOS takes. Linux takes 107. */
const MAX_SOCKET_PATH = 103;

/**
 * The paths of a test daemon with the home folder `home`, with its socket in a new folder
 * directly in the temporary folder, so that the socket path does not grow with `home`.
 * Throws when the socket path is longer than macOS takes, also on Linux. The caller removes
 * `runtimeDir`.
 */
export function testDaemonPaths(home: string): Paths {
  const paths = resolvePaths({
    HOME: home,
    SESSIONHUB_RUNTIME_DIR: mkdtempSync(join(tmpdir(), 'sessionhub-run-')),
  });
  const length = Buffer.byteLength(paths.socket);
  if (process.platform !== 'win32' && length > MAX_SOCKET_PATH)
    throw new Error(`the socket path ${paths.socket} is ${length} bytes, over ${MAX_SOCKET_PATH}`);
  return paths;
}

export function memoryStore(): Store {
  return new Store(openDatabase(':memory:'));
}

/** Restores the last schema without step declarations. */
export function toVersion48(db: Database): void {
  db.exec(`ALTER TABLE artifacts DROP COLUMN shown;
    ALTER TABLE project_steps DROP COLUMN dependencies_declared;
    ALTER TABLE project_steps DROP COLUMN repository;
    ALTER TABLE projects DROP COLUMN autopilot;
    ALTER TABLE ci_results DROP COLUMN told;
    DROP TABLE project_proposal_notes;
    ALTER TABLE projects DROP COLUMN archived_sessions;
    PRAGMA user_version = 48;`);
}

export function sessionRecord(patch: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id: 'session-1',
    title: 'Restore loop',
    cwd: '/tmp',
    agent: 'claude',
    state: 'idle',
    outside: false,
    parentId: null,
    agentSessionId: null,
    configDir: null,
    transcriptPath: null,
    attention: null,
    needsReopen: false,
    hooksSeen: false,
    workspaces: [],
    ancestors: [],
    titleBy: 'folder',
    titleSettled: false,
    createdWorktree: null,
    createdAt: 1,
    updatedAt: 1,
    endedAt: null,
    ...patch,
  };
}

/** The review of acme/widgets #7 by the session review-1, at the head a…a over the base b…b. */
export function reviewRecord(patch: Partial<ReviewRecord> = {}): ReviewRecord {
  return {
    sessionId: 'review-1',
    slug: 'acme/widgets',
    number: 7,
    url: 'https://github.com/acme/widgets/pull/7',
    title: 'Faster export',
    author: 'mona',
    baseRefName: 'main',
    headRefName: 'faster-export',
    mainCheckout: '/repos/widgets',
    head: 'a'.repeat(40),
    notifiedHead: 'a'.repeat(40),
    base: 'b'.repeat(40),
    reviewedHead: null,
    reviewedBase: null,
    coveredReview: null,
    state: 'open',
    isOwn: false,
    proposedOnce: false,
    pendingReview: false,
    hostThreads: [],
    proposedReview: null,
    overall: null,
    suggestions: null,
    hostData: NO_HOST_DATA,
    newSince: 5,
    seenComments: [],
    notifiedComments: [],
    endedAt: null,
    concernMarks: {},
    following: NOT_FOLLOWED,
    createdAt: 5,
    ...patch,
  };
}

export function quietNotifier(): Notifier {
  return new Notifier();
}

/**
 * A FIFO with a writer that waits in open until a reader opens the FIFO. `opened()` tells
 * whether a reader did.
 */
export function waitingFifo() {
  const dir = mkdtempSync(join(tmpdir(), 'sessionhub-fifo-'));
  const fifo = join(dir, 'pipe');
  const marker = join(dir, 'opened');
  execFileSync('mkfifo', [fifo]);
  const writer = spawn('sh', ['-c', `exec 3>'${fifo}'; echo > '${marker}'`]);
  return {
    fifo,
    async opened() {
      await sleep(300);
      writer.kill();
      return existsSync(marker);
    },
  };
}

/** Adds a message and returns its id, the highest id in its thread. */
export function addMessageId(store: Store, input: Parameters<Store['addMessage']>[0]): number {
  store.addMessage(input);
  return Math.max(...store.getThread(input.threadId)!.messages.map((message) => message.id));
}
