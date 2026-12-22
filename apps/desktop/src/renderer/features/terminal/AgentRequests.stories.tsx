import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Meta, StoryObj } from '@storybook/react-vite';
import {
  defaultConfig,
  REVIEW_QUESTION_NOTICE,
  type Activity as Entry,
  type Phase,
  type Session,
  type Terminal,
} from '@sessionhub/protocol';
import { App } from '../../App.tsx';
import { keys } from '../../api/queries.ts';
import { session, now, artifact } from '../../stories/fixtures.ts';
import { installStoryBridge } from '../../stories/storyBridge.ts';
import { thread } from '../../test/changes.ts';
import { prItem, pullRequestDetail } from '../../test/git.ts';
import { GitView } from '../git/GitView.tsx';

const owner = session({
  title: 'Clean up processes on session stop',
  agent: 'codex',
  createdAt: now - 5400000,
  updatedAt: now,
  cwd: '/work/sessionhub',
});
const question = 'Should I retry cleanup if the process scan fails?';
const review = {
  kind: 'thread' as const,
  id: 'scan-comment',
  threadId: 'scan',
  question,
  discussion: true,
  author: { login: 'maya', bot: false },
  at: now - 60_000,
};
const item = prItem(412, {
  title: owner.title,
  repo: 'acme/sessionhub',
  key: 'github:acme/sessionhub#412',
  url: 'https://github.com/acme/sessionhub/pull/412',
  fetchedAt: now,
  waiting: [review],
  pullRequest: pullRequestDetail({
    body: 'Stop detached servers when a session ends.',
    headRefName: 'fix/stop-session-processes',
    updatedAt: now,
    commits: [
      { oid: 'a7ff25e', author: 'alice', message: owner.title, committedAt: now - 600_000 },
    ],
    comments: [
      {
        id: 'ports',
        author: { login: 'sam', bot: false },
        body: 'I confirmed the port is free after Stop on Linux.',
        createdAt: now - 30_000,
        editedAt: null,
      },
    ],
    commentCount: 1,
    threads: [
      {
        id: review.threadId,
        path: 'packages/daemon/src/sessions/cleanup.ts',
        startLine: null,
        line: 84,
        resolved: false,
        outdated: false,
        reviewId: null,
        comments: [
          {
            id: review.id,
            author: review.author,
            body: 'If the process scan fails, a detached server can keep the port in use. Can we try again before giving up?',
            createdAt: review.at,
            editedAt: null,
          },
        ],
      },
    ],
  }),
});
const plan = artifact({
  id: 1,
  title: 'Cleanup plan',
  path: 'docs/cleanup.md',
  kind: 'file',
  savedCopy: true,
});
const history: Entry[] = [
  'All 12 checks passed',
  'Opened pull request #412',
  'Keep the other session’s server running.',
  'Tested cleanup with two sessions',
  'Added cleanup plan',
  'Stop the Storybook server when I stop a session.',
].map((text, index) => ({
  id: 10 - index,
  at: now - (index + 1) * 180_000,
  text,
  sessionId: owner.id,
  tone: 'info',
  kind: index === 2 || index === 5 ? 'message' : 'event',
}));
const phases: Phase[] = [
  { title: 'Track detached servers', state: 'done' },
  { title: 'Free ports when a session stops', state: 'done' },
  { title: 'Review cleanup behavior', state: 'doing' },
];
type Scenario = 'review' | 'quick' | 'file' | 'shell';
const discussion = thread({
  root: owner.cwd,
  path: item.pullRequest!.threads[0]!.path,
  fromLine: 84,
  toLine: 84,
  host: {
    host: item.host,
    hostName: item.hostName,
    prUrl: item.url,
    threadId: review.threadId,
    outdated: false,
  },
  messages: [
    {
      id: 1,
      threadId: 1,
      author: 'you',
      authorName: 'You',
      body: 'How do you want to handle a failed scan?',
      at: now - 30_000,
      postedToHost: false,
      fromTranscript: false,
    },
    {
      id: 2,
      threadId: 1,
      author: 'agent',
      authorName: 'Codex',
      body: question,
      at: now,
      postedToHost: false,
      fromTranscript: false,
    },
  ],
});

const git = {
  items: [item],
  hosts: [
    { host: item.host, hostName: item.hostName, error: null, rateLimitedUntil: null, readAt: now },
  ],
};

function Preview({ scenario }: { scenario: Scenario }) {
  const client = useQueryClient();
  useState(() => {
    const quick = scenario === 'quick';
    const file = scenario === 'file';
    const options = ['Once', 'Three times', 'Never'];
    const current: Session = file
      ? owner
      : {
          ...owner,
          state: 'needs_you',
          attentionKind: quick ? 'question' : 'review',
          attention: quick
            ? 'How many times should I retry a failed scan?'
            : REVIEW_QUESTION_NOTICE,
          attentionOptions: quick ? options : null,
        };
    const overview = {
      session: current,
      status: {
        summary:
          'Stopping a session now frees its ports and leaves servers in other sessions alone.',
        phases,
        diagram: null,
        at: now,
      },
      lastMessage: null,
      children: [],
      artifacts: file ? [plan] : [],
      artifactRequest: file
        ? {
            id: 1,
            sessionId: owner.id,
            artifactIds: [plan.id],
            note: 'Can you review the retry policy in the cleanup plan?',
            at: now,
          }
        : null,
      activity: history,
    };
    const agent: Terminal = {
      id: 'agent',
      sessionId: owner.id,
      kind: 'agent',
      title: 'Codex',
      cwd: owner.cwd,
      alive: true,
      history: { messageMark: '› ', scrollback: true, up: '', down: '', pageUp: '', toEnd: '' },
    };
    const shell: Terminal = {
      sessionId: owner.id,
      kind: 'shell',
      id: 'shell',
      title: 'Shell',
      cwd: owner.cwd,
      alive: true,
    };
    const transcript = [
      '\x1b[1;36m>_ OpenAI Codex\x1b[0m',
      '   ' + owner.cwd,
      '',
      '› Stop the Storybook server when I stop a session.',
      '',
      '• I found a detached server. I’ll track it until Stop.',
      '',
      '› Keep the other session’s server running.',
      '',
      '• Stopping the first session freed all 11 ports.',
      '  The other session stayed reachable.',
      '',
      '› ',
    ].join('\r\n');
    return installStoryBridge({
      handlers: {
        'config.get': defaultConfig,
        'projects.list': () => [],
        'sessions.list': () => [current],
        'sessions.choose': ({ option }) => {
          client.setQueryData(keys.overview(owner.id), {
            ...overview,
            session: owner,
            activity: [
              { ...history[0], id: 11, kind: 'message', text: options[option], at: now },
              ...history,
            ],
          });
          client.setQueryData(keys.sessions, [owner]);
          return true;
        },
        'overview.get': () => overview,
        'worktrees.list': () => [],
        'terminals.list': () => (scenario === 'shell' ? [agent, shell] : [agent]),
        'terminals.attach': ({ terminalId }) => ({
          buffer: terminalId === 'shell' ? '$ pnpm test cleanup' : transcript,
        }),
        'terminals.resize': () => null,
        'terminals.detach': () => null,
        'terminals.write': () => null,
        'artifacts.readCopy': () => ({
          content:
            '# Cleanup plan\n\nRetry the process scan three times. If it still fails, report the failure and keep tracking the session’s processes.',
        }),
        'git.get': () =>
          quick || file ? { items: [], hosts: [], threads: [] } : { ...git, threads: [discussion] },
      },
    });
  });
  return <App />;
}

const meta = {
  title: 'Terminal/Agent requests',
  component: Preview,
} satisfies Meta<typeof Preview>;
export default meta;
type Story = StoryObj<typeof meta>;
export const ReviewQuestion: Story = { args: { scenario: 'review' } };
export const WithoutChatHistory: Story = {
  args: { scenario: 'review' },
  parameters: {
    bridge: {
      handlers: {
        'config.get': defaultConfig,
        'sessions.list': () => [owner],
        'git.get': () => ({ ...git, threads: [] }),
      },
    },
  },
  render: () => (
    <GitView sessionId={owner.id} target={{ key: item.key, entry: review, nonce: 1 }} />
  ),
};
export const QuickAnswer: Story = { args: { scenario: 'quick' } };
export const ShellInUse: Story = { args: { scenario: 'shell' } };
export const FileReview: Story = { args: { scenario: 'file' } };
