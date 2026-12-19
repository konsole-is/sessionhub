import { useState, type ComponentProps } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Meta, StoryObj } from '@storybook/react-vite';
import type {
  GitView as View,
  HostItem,
  HostComment,
  HostReviewThread,
} from '@sessionhub/protocol';
import { Button } from '../../components/Button.tsx';
import { Icon } from '../../components/Icon.tsx';
import { when } from '../../components/format.ts';
import { keys } from '../../api/queries.ts';
import { session } from '../../stories/fixtures.ts';
import { prItem, issueItem, pullRequestDetail } from '../../test/git.ts';
import { GitView } from './GitView.tsx';
import type { Conversation } from './Conversation.tsx';
import {
  conversation,
  conversationFilterLabels,
  filterConversation,
  type ConversationEntry,
  type ConversationFilter,
} from './conversation.ts';
import styles from './ConversationPreview.module.css';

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
    reviewId: null,
    comments: [
      comment(
        'c1',
        bot,
        10,
        'After a PR is squash-merged, a later revert restoring the original merge-base tree produces no files here, allowing Done even though the revert has not landed. Conversely, an empty commit after a merged PR can block Done when the local base is stale despite adding no work. Compare subsequent work against the tracked PR head and use that baseline for landing detection, with regressions for both cases.',
      ),
      comment('c2', 'sourcehawk', 18, fix),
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
    reviewId: null,
    comments: [
      comment(
        't1',
        bot,
        -22,
        'Add a regression test for an empty commit after the pull request merges.',
      ),
      comment(
        't2',
        'sourcehawk',
        -16,
        'Added the stale base case in 01045c79. The empty commit leaves the session eligible for Done.',
      ),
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
    { threadId: 'tests', id: 't1', at: at(-16) },
  ],
});
const filters = Object.keys(conversationFilterLabels) as ConversationFilter[];
function FlatPanel({ item, filter, onFilter, sessionId }: ComponentProps<typeof Conversation>) {
  const client = useQueryClient();
  const [previous, setPrevious] = useState<HostItem | null>(null);
  const entries = conversation(item);
  const shown = filterConversation(entries, filter);
  const update = (next: HostItem) => {
    setPrevious(next === previous ? null : item);
    client.setQueryData<View>(
      keys.git(sessionId),
      (data) =>
        data && { ...data, items: data.items.map((row) => (row.key === next.key ? next : row)) },
    );
  };
  return (
    <div className={styles.preview}>
      <nav aria-label="Show entries" data-part>
        {filters.map((id) => (
          <button key={id} aria-pressed={id === filter} onClick={() => onFilter(id)}>
            {conversationFilterLabels[id]} · {filterConversation(entries, id).length}
          </button>
        ))}
        {previous && <button onClick={() => update(previous)}>Undo</button>}
      </nav>
      {shown.length === 0 && <p>No entries in this view.</p>}
      {shown.map((entry) => (
        <Row key={entry.id} entry={entry} item={item} update={update} />
      ))}
    </div>
  );
}

function Row({
  entry,
  item,
  update,
}: {
  entry: ConversationEntry;
  item: HostItem;
  update: (next: HostItem) => void;
}) {
  const [panel, setPanel] = useState('');
  const [chat, setChat] = useState<string[]>([]);
  const [replies, setReplies] = useState<string[]>([]);
  const toggle = (name: string) => setPanel(panel === name ? '' : name);
  const thread = entry.kind === 'thread' ? entry.thread : null;
  const messages = thread?.comments ?? (entry.kind === 'comment' ? [entry.comment] : []);
  const last = messages.at(-1);
  const auto = entry.autoFixed;
  const privateChat = panel === 'chat';
  const note = entry.question ?? (auto ? last?.body : null);
  const decide = (action: 'accept' | 'reopen' | 'read' | 'resolve') => {
    const next = { ...item };
    if (action === 'accept' || action === 'reopen')
      next.autoFixed = item.autoFixed.filter((f) => f !== auto);
    if (action === 'read') next.waiting = item.waiting.filter((w) => w.id !== entry.waitingId);
    if (action === 'reopen' && thread && last)
      next.waiting = [
        ...item.waiting,
        {
          kind: 'thread',
          id: last.id,
          threadId: thread.id,
          at: last.createdAt,
          author: last.author,
        },
      ];
    if ((action === 'resolve' || action === 'reopen') && thread && item.pullRequest) {
      next.pullRequest = {
        ...item.pullRequest,
        threads: item.pullRequest.threads.map((t) =>
          t.id === thread.id ? { ...t, resolved: action === 'resolve' && !t.resolved } : t,
        ),
      };
    }
    update(next);
    setPanel('');
  };
  const path = thread?.path ?? '';
  const split = path.lastIndexOf('/') + 1;
  return (
    <article data-part data-entry={entry.id} tabIndex={-1}>
      {thread && (
        <header>
          <button
            className={styles.path}
            onClick={() => toggle('changes')}
            aria-label={'Open in Changes · ' + path}
          >
            <code>
              {path.slice(0, split)}
              <strong>{path.slice(split)}</strong>
              {thread.line &&
                ' · ' + (thread.startLine ? thread.startLine + '–' : '') + thread.line}{' '}
              ↗
            </code>
          </button>
          <span className={styles.status} data-waiting={!!entry.waitingId}>
            {entry.question
              ? 'Codex asks you'
              : entry.waitingId
                ? 'Waits for me'
                : auto
                  ? 'Auto-fixed'
                  : ''}
          </span>
        </header>
      )}
      {panel === 'changes' && <aside>Preview only · Opens {path} in Changes.</aside>}
      {thread && (
        <div className={styles.meta}>
          <Icon name="github" size={14} />
          {thread.resolved ? 'Resolved' : 'Unresolved'}
          {thread.outdated && ' · Outdated'}
        </div>
      )}
      {messages.map((m) => (
        <section key={m.id}>
          <b>{m.author.login}</b>{' '}
          <small>
            {m.author.bot && 'Bot · '}
            {when(m.createdAt)}
          </small>
          <p>{m.body}</p>
        </section>
      ))}
      {replies.map((reply, i) => (
        <section key={i}>
          <b>You</b> <small>Public reply · Preview</small>
          <p>{reply}</p>
        </section>
      ))}
      {entry.question && <p className={styles.question}>{entry.question}</p>}
      <footer>
        {auto && (
          <>
            <Button variant="primary" onClick={() => decide('accept')}>
              Looks right
            </Button>
            <Button variant="ghost" onClick={() => toggle('reopen')}>
              Reopen…
            </Button>
          </>
        )}
        {entry.waitingId && !entry.question && (
          <Button onClick={() => decide('read')}>Mark as read</Button>
        )}
        <span className={styles.spacer} />
        <Button
          variant={entry.question ? 'primary' : 'ghost'}
          onClick={() => toggle('chat')}
          aria-expanded={privateChat}
        >
          {entry.question ? 'Answer Codex' : 'Codex'}
          {(note || chat.length > 0) && ' · ' + (Number(!!note) + chat.length)}
        </Button>
        <Button variant="ghost" onClick={() => toggle('github')} aria-expanded={panel === 'github'}>
          <Icon name="github" size={14} /> GitHub ▾
        </Button>
      </footer>
      {panel === 'reopen' && (
        <aside>
          <p>
            {thread?.resolved
              ? 'Reopen this thread on GitHub and move it to Waits for me?'
              : 'Move this open thread from Auto-fixed to Waits for me?'}
          </p>
          <Button onClick={() => decide('reopen')}>
            {thread?.resolved ? 'Reopen and move' : 'Move to Waits for me'}
          </Button>
          <Button variant="ghost" onClick={() => setPanel('')}>
            Cancel
          </Button>
        </aside>
      )}
      {panel === 'github' && (
        <aside>
          <Button onClick={() => toggle('reply')}>Reply publicly…</Button>
          {thread && (
            <Button variant="ghost" onClick={() => decide('resolve')}>
              {thread.resolved ? 'Unresolve' : 'Resolve'} on GitHub only
            </Button>
          )}
          <p>
            Everyone on the pull request can see this.{' '}
            {auto && 'Changing the GitHub status keeps this fix in Auto-fixed.'}
          </p>
        </aside>
      )}
      {(privateChat || panel === 'reply') && (
        <aside>
          {privateChat && (
            <>
              <b>Private chat with Codex</b>
              {!entry.question && ' · Nothing to answer'}
              {auto && <p>Auto-fix sent this to Codex · {when(entry.at + 60000)}</p>}
              {note && <p>Codex · {note}</p>}
              {chat.map((text, i) => (
                <p key={i}>You · {text}</p>
              ))}
            </>
          )}
          <form
            key={panel}
            onSubmit={(event) => {
              event.preventDefault();
              const text = String(new FormData(event.currentTarget).get('message')).trim();
              if (!text) return;
              if (privateChat) {
                setChat([...chat, text]);
                if (entry.question) decide('read');
              } else {
                setReplies([...replies, text]);
                setPanel('');
              }
              event.currentTarget.reset();
            }}
          >
            <label>
              {privateChat
                ? 'Message Codex privately'
                : 'Public reply visible to everyone on the pull request'}
              <textarea name="message" required />
            </label>
            <Button type="submit">
              {privateChat ? 'Send privately' : 'Reply on GitHub'} · Preview
            </Button>
            <Button variant="ghost" onClick={() => setPanel('')}>
              Close
            </Button>
          </form>
        </aside>
      )}
    </article>
  );
}
const meta = {
  title: 'Git/Conversation',
  component: GitView,
  args: {
    sessionId: 's1',
    target: { key: item.key, entry: { kind: 'thread', threadId: 'changes', id: 'c1' }, nonce: 1 },
  },
  render: (args) => <GitView {...args} conversationPanel={FlatPanel} />,
  decorators: [
    (Story) => (
      <div style={{ height: '100vh' }}>
        <Story />
      </div>
    ),
  ],
  parameters: {
    bridge: {
      handlers: {
        'sessions.list': () => [session({ id: 's1', title: 'Session completion' })],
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
    },
  },
} satisfies Meta<typeof GitView>;
export default meta;
export const FlatList: StoryObj<typeof meta> = {};
