import { defaultConfig, type Hunk, type Session } from '@sessionhub/protocol';
import { change, changeFile, changesView, diffFile, thread, workspace } from '../test/changes.ts';
import { issueItem, prItem, waitingComment } from '../test/git.ts';
import { activity, artifacts, session } from './fixtures.ts';
import type { StoryHandlers } from './storyBridge.ts';

const done = { delivered: [], leftOut: [], summary: 'Done.', at: 1, clearedAt: null };

const sessions: Session[] = [
  session({ id: 's1', title: 'Retry failed restores', state: 'working', createdAt: 1 }),
  session({
    id: 's2',
    title: 'Write the restore tests',
    state: 'needs_you',
    attention: 'Approve the test plan?',
    parentId: 's1',
    createdAt: 2,
  }),
  session({
    id: 's3',
    title: 'Fix the cache warmup',
    state: 'waiting',
    attention: 'CI on #118',
    createdAt: 3,
  }),
  session({ id: 's4', title: 'Update the README', state: 'idle', createdAt: 4 }),
  session({ id: 's6', title: 'Speed up the sync', state: 'idle', createdAt: 6, done }),
  session({ id: 's5', title: 'Rename the keys', state: 'ended', endedAt: 5, createdAt: 5 }),
];

const added = (texts: string[], from: number): Hunk['lines'] =>
  texts.map((text, index) => ({ kind: 'add', text, oldNo: null, newNo: from + index }));

const hunk: Hunk = {
  context: 'export async function restore',
  oldStart: 11,
  oldLines: 6,
  newStart: 11,
  newLines: 15,
  lines: [
    { kind: 'ctx', text: '// Restores one backup of a customer.', oldNo: 11, newNo: 11 },
    {
      kind: 'ctx',
      text: 'export async function restore(job: RestoreJob): Promise<Result> {',
      oldNo: 12,
      newNo: 12,
    },
    { kind: 'del', text: '  return client.restore(job.backupId);', oldNo: 13, newNo: null },
    ...added(
      [
        '  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {',
        '    try {',
        '      return await client.restore(job.backupId, { signal: job.signal });',
        '    } catch (error) {',
        '      // A full disk never gets better on its own.',
        "      if (error.code === 'ENOSPC' || attempt === MAX_ATTEMPTS) throw error;",
        '      await sleep(250 * 2 ** attempt);',
        '    }',
        '  }',
      ],
      13,
    ),
    { kind: 'ctx', text: '}', oldNo: 14, newNo: 22 },
    { kind: 'ctx', text: '', oldNo: 15, newNo: 23 },
    { kind: 'ctx', text: 'export const MAX_ATTEMPTS = 3;', oldNo: 16, newNo: 24 },
  ],
};

/** The new `src/restore.ts`, which gives the diff its syntax colors. */
const content = [
  "import { sleep } from './sleep.ts';",
  "import type { RestoreJob, Result } from './types.ts';",
  '',
  'interface StorageError extends Error {',
  '  code?: string;',
  '}',
  '',
  '/** The storage that holds the backups. */',
  "const client = connect({ region: 'eu-west-1', timeout: 5_000 });",
  '',
  ...hunk.lines.filter((line) => line.kind !== 'del').map((line) => line.text),
].join('\n');

const changes = changesView({
  workspaces: [
    workspace({
      diff: [
        diffFile({ path: 'src/restore.ts', additions: 9, deletions: 1, hunks: [hunk] }),
        diffFile({ path: 'src/restore.test.ts', additions: 9, deletions: 1, hunks: [hunk] }),
      ],
      changes: [
        {
          ...change([
            changeFile({
              path: 'src/restore.ts',
              note: 'The retry, and the errors that end it at once.',
              noteBy: 'agent',
            }),
            changeFile({ path: 'src/restore.test.ts', role: 'test', reviewed: true }),
          ]),
          title: 'Retry failed restores',
          summary: 'A restore that times out now tries again, up to three times.',
        },
      ],
    }),
  ],
  threads: [
    thread({
      path: 'src/restore.ts',
      fromLine: 18,
      toLine: 18,
      messages: [
        {
          id: 1,
          threadId: 1,
          author: 'you',
          body: 'Does a cancelled job end up here too?',
          at: Date.UTC(2026, 11, 16, 11, 40),
        },
        {
          id: 2,
          threadId: 1,
          author: 'agent',
          body: 'Yes. The `signal` makes the client throw, and the next attempt never starts.',
          at: Date.UTC(2026, 11, 16, 11, 42),
        },
      ],
    } as never),
  ],
});

const color = (code: number | string, text: string) => `\x1b[${code}m${text}\x1b[0m`;

/** The screen of an agent, in the standard colors that a theme can set. */
const screen = [
  `${color('1;35', '●')} I will add a retry to the restore, then run the tests.`,
  '',
  `${color(32, '●')} ${color(1, 'Update')}(src/restore.ts)`,
  `  ${color(90, '⎿  Added 9 lines, removed 1 line')}`,
  `     ${color(31, '- return client.restore(job.backupId);')}`,
  `     ${color(32, '+ for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {')}`,
  '',
  `${color(32, '●')} ${color(1, 'Run')}(make test)`,
  `  ${color(32, '✓')} restore › retries after a timeout ${color(90, '12 ms')}`,
  `  ${color(32, '✓')} restore › stops on a full disk ${color(90, '4 ms')}`,
  `  ${color(31, '✗')} restore › cancels during a wait`,
  `    ${color(33, 'expected')} 1 attempt, ${color(33, 'got')} 2 at ${color('4;36', 'src/restore.test.ts:41')}`,
  '',
  `  Tests  ${color('1;31', '1 failed')} | ${color('1;32', '41 passed')} (42)`,
  '',
  `${color('1;35', '●')} The wait does not see the ${color(36, 'signal')}. I will pass it to ${color(34, 'sleep')}.`,
  '',
  `${color(33, '✻ Fixing the wait…')} ${color(90, '(34s · esc to interrupt)')}`,
  '',
  `${color(90, '─'.repeat(58))}`,
  '> ',
].join('\r\n');

const git = {
  items: [
    prItem(120, { title: 'feat: retry failed restores', waiting: [waitingComment()] }),
    prItem(118, {
      title: 'fix: warm the cache before the first request',
      mergeStatus: { kind: 'waiting', text: 'Checks are running' } as never,
    }),
    issueItem(97, { title: 'Restores fail when the disk is full' }),
  ],
  hosts: [{ host: 'github', hostName: 'GitHub', error: null, rateLimitedUntil: null, readAt: 1 }],
  threads: [],
};

/** The answers of a daemon with a few sessions, for a story that shows the whole app. */
export const appHandlers: StoryHandlers = {
  'sessions.list': () => sessions,
  'projects.list': () => [],
  'config.get': () => defaultConfig(),
  'restart.status': () => ({
    safe: true,
    midTurn: [],
    background: [],
    live: [],
    needsReopen: [],
  }),
  'terminals.list': ({ sessionId }) => [
    {
      id: `agent-${sessionId}`,
      sessionId,
      kind: 'agent',
      title: 'claude',
      cwd: '/work/widgets-api',
      alive: true,
    },
  ],
  'terminals.attach': () => ({ buffer: screen, end: screen.length }),
  'terminals.write': () => null,
  'terminals.resize': () => null,
  'terminals.detach': () => null,
  'overview.get': ({ sessionId }) => ({
    session: sessions.find((item) => item.id === sessionId) ?? sessions[0]!,
    status: {
      at: Date.now(),
      summary:
        'Restores failed now and then when the storage was slow. A restore now tries again up to three times, and waits longer each time. A full disk still stops it at once.',
      phases: [
        { title: 'Reproduce the timeout', state: 'done' },
        {
          title: 'Retry failed restores',
          state: 'doing',
          links: [{ kind: 'pr', url: 'https://github.com/acme/widgets/pull/120', number: 120 }],
          items: [
            { title: 'Add a retry limit', state: 'done' },
            { title: 'Check cancellation during a retry', state: 'doing' },
          ],
        },
        { title: 'Approve the settings page', state: 'waiting' },
        { title: 'Update the restore guide', state: 'next' },
      ],
      diagram: null,
    },
    lastMessage: null,
    children: sessions.filter((item) => item.parentId === sessionId),
    artifacts,
    activity,
  }),
  'changes.get': () => changes,
  'files.read': () => ({ content }) as never,
  'worktrees.list': () => [],
  'git.get': () => git as never,
  'launcher.search': () => [],
  'install.status': () => [],
  'repositories.list': () => [],
};
