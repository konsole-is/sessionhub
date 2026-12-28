import { useQueryClient } from '@tanstack/react-query';
import { keys } from '../../api/queries.ts';
import { installStoryBridge } from '../../stories/storyBridge.ts';
import { thread, changesView, fileContent } from '../../test/changes.ts';
import { ChangesView } from '../changes/ChangesView.tsx';
import {
  type ComponentProps,
  useEffect,
  useRef,
  useState,
  useCallback,
  type ReactNode,
} from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import {
  defaultConfig,
  type GitView as View,
  type HostItem,
  type Thread,
  type HostComment,
  type HostReviewThread,
} from '@sessionhub/protocol';
import {
  SpeechContext,
  WAVE_BARS,
  type SpeechView,
  type SpeechController,
} from '../speech/useSpeech.tsx';
import { session } from '../../stories/fixtures.ts';
import { prItem, issueItem, pullRequestDetail } from '../../test/git.ts';
import { GitView } from './GitView.tsx';
const at = (minute: number) => new Date().setHours(17, minute, 0, 0);
const bot = 'copilot-pull-request-reviewer';
const comment = (id: string, login: string, minute: number, body: string): HostComment => ({
  id,
  author: { login, bot: login === bot },
  createdAt: at(minute),
  editedAt: null,
  body,
});
const fix =
  'Fixed in 01045c79. The check compares the current tree with the tracked PR head when that head is an ancestor. The regression with a stale local base accepts an empty commit and rejects a revert that restores the original base tree.';
const threads: HostReviewThread[] = [
  {
    id: 'changes',
    path: 'packages/daemon/src/changes/changes-service.ts',
    startLine: null,
    line: null,
    resolved: true,
    outdated: true,
    reviewId: 'landing',
    comments: [
      comment(
        'c1',
        bot,
        10,
        'After a PR is squash-merged, a later revert restoring the original merge-base tree produces no files here, allowing Done even though the revert has not landed.\nConversely, an empty commit after a merged PR can block Done when the local base is stale despite adding no work. Compare subsequent work against the tracked PR head and use that baseline for landing detection, with regressions for both cases.',
      ),
      { ...comment('c2', 'sourcehawk', 18, '[Codex Autofix] ' + fix), agentLabel: 'Codex Autofix' },
    ],
  },
  {
    id: 'queue',
    path: 'packages/daemon/src/session-queue.ts',
    startLine: 40,
    line: 44,
    resolved: false,
    outdated: false,
    reviewId: null,
    comments: [
      comment(
        'q1',
        'erin',
        3,
        'Could a session start another turn between this check and the move to Done?',
      ),
      comment('q2', 'sourcehawk', 5, 'I can run the check inside the session queue.'),
      comment('q3', 'erin', 7, 'Yes, please keep the check and the move together.'),
    ],
  },
  {
    id: 'clear',
    path: 'apps/desktop/src/renderer/features/sessions/Clear.tsx',
    startLine: null,
    line: 62,
    resolved: false,
    outdated: false,
    reviewId: null,
    comments: [
      comment(
        's1',
        'maya',
        -8,
        'Clear also stops sessions that just started working. That can interrupt a turn.',
      ),
    ],
  },
  {
    id: 'tests',
    path: 'packages/daemon/src/changes/changes-service.test.ts',
    startLine: 115,
    line: 129,
    resolved: true,
    outdated: false,
    reviewId: 'landing',
    comments: [
      comment(
        't1',
        bot,
        9,
        'Add a regression test for an empty commit after the pull request merges.',
      ),
      {
        ...comment(
          't2',
          'sourcehawk',
          17,
          '[Codex Autofix] Added the stale base case in 01045c79. The empty commit leaves the session eligible for Done.',
        ),
        agentLabel: 'Codex Autofix',
      },
    ],
  },
];
const comments = [
  comment(
    'm1',
    'maya',
    8,
    'I tried this with a squash merge and a regular merge. Both sessions moved to Done as expected.',
  ),
  comment(
    'm2',
    'sourcehawk',
    -4,
    'I split the queue changes out so the landing check can be reviewed separately.',
  ),
  comment(
    'm3',
    'erin',
    -14,
    'The new status text makes it much clearer why a session is still open.',
  ),
];
const item = prItem(221, {
  title: 'Move completed sessions to Done after their changes land',
  pullRequest: pullRequestDetail({
    threads,
    comments,
    commentCount: comments.length,
    reviews: [
      {
        id: 'landing',
        author: { login: bot, bot: true },
        state: 'commented',
        submittedAt: at(11),
        body: 'Two edge cases remain after a squash merge. Check for reverted changes and cover empty commits when the local base is stale.',
      },
      {
        id: 'approval',
        author: { login: 'sam', bot: false },
        state: 'approved',
        submittedAt: at(6),
        body: 'The merge checks look good. I verified the empty commit case locally.',
      },
    ],
    headRefName: 'fix/session-completion',
    updatedAt: at(18),
    body: 'Check for unmerged changes before moving a session to Done.',
    author: { login: 'sourcehawk', bot: false },
    headRefOid: '01045c79',
    commits: [
      {
        oid: '01045c79',
        author: 'sourcehawk',
        message: 'Check the tracked PR head after merge',
        committedAt: at(17),
      },
    ],
  }),
  waiting: [
    {
      kind: 'thread',
      threadId: 'queue',
      id: 'q3',
      author: { login: 'erin', bot: false },
      at: at(7),
    },
    {
      kind: 'thread',
      threadId: 'clear',
      id: 's1',
      author: { login: 'maya', bot: false },
      at: at(-8),
      question: 'Should Clear skip sessions that are still working?',
    },
  ],
  autoFixed: [
    { threadId: 'changes', id: 'c1', at: at(18) },
    { threadId: 'tests', id: 't1', at: at(17) },
  ],
});
const owner = session({ id: 's1', title: 'Session completion', agent: 'codex' });

function SampleSpeech({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<SpeechController['target']>(null);
  const transcript = useRef<((words: string) => void) | undefined>(undefined);
  const [view, setView] = useState<SpeechView>({ phase: 'idle' });
  useEffect(() => {
    if (view.phase !== 'listening') return;
    const start = performance.now();
    const timer = window.setInterval(() => {
      const elapsed = performance.now() - start;
      const level = Math.abs(Math.sin(elapsed / 370) * Math.cos(elapsed / 86));
      setView((current) =>
        current.phase === 'listening'
          ? {
              phase: 'listening',
              seconds: Math.floor(elapsed / 1000),
              levels: [...current.levels, level].slice(-WAVE_BARS),
            }
          : current,
      );
    }, 50);
    return () => window.clearInterval(timer);
  }, [view.phase]);

  useEffect(() => {
    if (view.phase !== 'transcribing') return;
    const timer = window.setTimeout(() => {
      transcript.current?.('Please check this change and run the tests.');
      setView({ phase: 'idle' });
    }, 850);
    return () => window.clearTimeout(timer);
  }, [view.phase]);
  const talk: SpeechController['talk'] = (_, id) => {
    if (typeof id !== 'function') return false;
    if (view.phase === 'listening' && id === target)
      setView({ phase: 'transcribing', levels: view.levels });
    else if (view.phase === 'idle') {
      setTarget(() => id);
      transcript.current = id;
      setView({ phase: 'listening', levels: [], seconds: 0 });
    } else return false;
    return true;
  };
  const cancel = useCallback(
    (id: (text: string) => void) => {
      if (id === target) {
        transcript.current = undefined;
        setView({ phase: 'idle' });
      }
    },
    [target],
  );
  return (
    <SpeechContext.Provider
      value={{ view, target, talk, cancelDraft: cancel, dismiss: () => setView({ phase: 'idle' }) }}
    >
      {children}
    </SpeechContext.Provider>
  );
}

function Preview({
  changes = false,
  ...args
}: ComponentProps<typeof GitView> & { changes?: boolean }) {
  const client = useQueryClient();
  const [notice, setNotice] = useState('');
  useState(() => {
    const git = keys.git(owner.id);
    const update = (change: (row: HostItem) => HostItem) =>
      client.setQueryData<View>(
        git,
        (view) =>
          view && {
            ...view,
            items: view.items.map((row) => (row.key === item.key ? change(row) : row)),
          },
      );
    const edit = (
      row: HostItem,
      id: string,
      change: (t: HostReviewThread) => HostReviewThread,
    ) => ({
      ...row,
      pullRequest: {
        ...row.pullRequest!,
        threads: row.pullRequest!.threads.map((t) => (t.id === id ? change(t) : t)),
      },
    });
    let sequence = 10;
    const addMessage = (chat: Thread, body: string) => ({
      ...chat,
      messages: [
        ...chat.messages,
        {
          id: ++sequence,
          threadId: chat.id,
          author: 'you' as const,
          authorName: 'You',
          at: Date.now(),
          body,
          postedToHost: false,
          fromTranscript: false,
        },
      ],
    });
    let discussion = thread({
      messages: [
        {
          id: 1,
          threadId: 1,
          author: 'agent',
          authorName: 'Codex',
          body: 'The retry now skips completed restores.',
          at: at(10),
          postedToHost: false,
          fromTranscript: false,
        },
      ],
    });
    const changeDiscussion = (next: Thread) => {
      discussion = next;
      client.setQueryData(keys.changes(owner.id), changesView({ threads: [discussion] }));
      return next;
    };
    installStoryBridge({
      handlers: {
        'config.get': () => defaultConfig(),
        'sessions.list': () => [owner],
        'changes.get': () => changesView({ threads: [discussion] }),
        'files.read': () => ({ content: fileContent }),
        'threads.resolve': ({ resolved }) => changeDiscussion({ ...discussion, resolved }),
        'threads.reply': ({ body }) => changeDiscussion(addMessage(discussion, body)),
        'git.resolveDiscussion': ({ ref }) => {
          update((row) => ({
            ...row,
            waiting: row.waiting.filter((w) => (w.threadId ?? w.id) !== ref),
            withAgent: row.withAgent?.filter((w) => (w.threadId ?? w.id) !== ref) ?? [],
          }));
          return null;
        },
        'git.markRead': ({ ids }) => {
          update((row) => ({ ...row, waiting: row.waiting.filter((w) => !ids.includes(w.id)) }));
          return null;
        },
        'git.resolve': ({ threadId, resolved }) => {
          update((row) =>
            edit(
              {
                ...row,
                waiting: row.waiting.filter(
                  (w) => !resolved || w.threadId !== threadId || w.discussion || w.question,
                ),
              },
              threadId,
              (t) => ({ ...t, resolved }),
            ),
          );
          return null;
        },
        'git.reviewFix': ({ id, reopen }) => {
          update((row) => {
            const next = { ...row, autoFixed: row.autoFixed.filter((f) => f.id !== id) };
            const source = threads.find((t) => t.comments[0]?.id === id);
            const last = source?.comments.at(-1);
            if (!reopen || !source || !last) return next;
            next.waiting = [
              ...row.waiting,
              {
                kind: 'thread',
                threadId: source.id,
                id: last.id,
                author: last.author,
                at: last.createdAt,
              },
            ];
            return edit(next, source.id, (t) => ({ ...t, resolved: false }));
          });
          return null;
        },
        'git.reply': ({ target, body }) => {
          const reply = {
            ...comment(String(++sequence), 'sourcehawk', 19, body),
            createdAt: Date.now(),
          };
          update((row) =>
            target.kind === 'thread'
              ? edit(row, target.threadId, (t) => ({ ...t, comments: [...t.comments, reply] }))
              : {
                  ...row,
                  pullRequest: {
                    ...row.pullRequest!,
                    comments: [...row.pullRequest!.comments, reply],
                  },
                },
          );
          return null;
        },
        'git.ask': ({ entry, body, fix }) => {
          const view = client.getQueryData<View>(git)!;
          const previous = view.threads.find((t) => t.host?.threadId === entry.id);
          const next = addMessage(
            previous ??
              thread({
                id: ++sequence,
                fix,
                host: {
                  host: 'github',
                  hostName: 'GitHub',
                  prUrl: item.url,
                  threadId: entry.id,
                  outdated: false,
                },
              }),
            body,
          );
          client.setQueryData(git, {
            ...view,
            threads: [...view.threads.filter((t) => t !== previous), next],
          });
          update((row) => ({
            ...row,
            autoFixed: row.autoFixed.filter((f) => (f.threadId ?? f.id) !== entry.id),
            waiting: row.waiting.filter((w) => (w.threadId ?? w.id) !== entry.id),
            withAgent: [
              ...(row.withAgent ?? []).filter((w) => (w.threadId ?? w.id) !== entry.id),
              {
                kind: entry.kind,
                threadId: entry.kind === 'thread' ? entry.id : null,
                id:
                  entry.kind === 'thread'
                    ? (row.pullRequest?.threads.find((t) => t.id === entry.id)?.comments.at(-1)
                        ?.id ?? entry.id)
                    : entry.id,
                at: Date.now(),
                author: null,
                discussion: true,
                agent: 'claude',
              },
            ],
          }));
          return next;
        },
        'git.get': (): View => ({
          items: [
            item,
            prItem(219, { title: 'Keep pinned sessions first' }),
            issueItem(208, { title: 'Clear finished sessions safely' }),
            prItem(185),
          ].map((row) => ({ ...row, fetchedAt: at(19) })),
          threads: [],
          hosts: [
            {
              host: 'github',
              hostName: 'GitHub',
              error: null,
              rateLimitedUntil: null,
              readAt: at(18),
            },
          ],
        }),
      },
    });
    return true;
  });
  return (
    <SampleSpeech>
      {changes ? (
        <ChangesView sessionId={owner.id} focus={{ threadId: 1, nonce: 1 }} />
      ) : (
        <>
          <GitView
            {...args}
            onOpenInChanges={() =>
              setNotice('Preview only · Opens the selected thread in Changes.')
            }
          />
          {notice && (
            <button
              style={{ position: 'fixed', bottom: 10, right: 10 }}
              onClick={() => setNotice('')}
            >
              {notice} ×
            </button>
          )}
        </>
      )}
    </SampleSpeech>
  );
}
const meta = {
  title: 'Git/Conversation',
  component: GitView,
  args: {
    sessionId: owner.id,
    target: { key: item.key, entry: { kind: 'review', threadId: null, id: 'landing' }, nonce: 1 },
  },
  render: (args) => <Preview {...args} />,
  decorators: [
    (Story) => (
      <div style={{ height: '100vh' }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof GitView>;
export default meta;
export const FlatList: StoryObj<typeof meta> = {};

export const Changes: StoryObj<typeof meta> = { render: (args) => <Preview {...args} changes /> };

export const WaitingForReply: StoryObj<typeof meta> = {
  play: async ({ canvasElement }) => {
    const field = await within(canvasElement).findByRole('textbox', { name: 'Message Codex' });
    await userEvent.type(field, 'Can you check both cases against the current branch?{Enter}');
  },
};

export const WaitingInChanges: StoryObj<typeof meta> = {
  ...Changes,
  play: async ({ canvasElement }) => {
    const field = await within(canvasElement).findByRole('textbox', {
      name: 'Reply to the session',
    });
    await userEvent.type(field, 'Does that also cover a retry after a restart?{Enter}');
  },
};
