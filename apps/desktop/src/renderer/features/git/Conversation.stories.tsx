import { useEffect, useRef, useId, useState, type ComponentProps } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Meta, StoryObj } from '@storybook/react-vite';
import type {
  GitView as View,
  HostItem,
  HostComment,
  HostReviewThread,
} from '@sessionhub/protocol';
import { defaultConfig, isAutoFixNote } from '@sessionhub/protocol';
import { SpeechControls } from '../speech/SpeechControls.tsx';
import { SpeechContext, WAVE_BARS, type SpeechView } from '../speech/useSpeech.tsx';
import { Button } from '../../components/Button.tsx';
import { Icon } from '../../components/Icon.tsx';
import { when } from '../../components/format.ts';
import { keys } from '../../api/queries.ts';
import { session } from '../../stories/fixtures.ts';
import { prItem, issueItem, pullRequestDetail } from '../../test/git.ts';
import { askedThread, AutoFixNote } from './SessionChat.tsx';
import { GitView } from './GitView.tsx';
import type { Conversation } from './Conversation.tsx';
import {
  conversation,
  conversationFilterLabels,
  entryHeading,
  filterConversation,
  type ConversationEntry,
  type ConversationFilter,
} from './conversation.ts';
import { step } from './git.ts';
import gitStyles from './Git.module.css';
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
    reviewId: 'landing',
    comments: [
      comment(
        'c1',
        bot,
        10,
        'After a PR is squash-merged, a later revert restoring the original merge-base tree produces no files here, allowing Done even though the revert has not landed.\nConversely, an empty commit after a merged PR can block Done when the local base is stale despite adding no work. Compare subsequent work against the tracked PR head and use that baseline for landing detection, with regressions for both cases.',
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
    reviewId: 'landing',
    comments: [
      comment(
        't1',
        bot,
        9,
        'Add a regression test for an empty commit after the pull request merges.',
      ),
      comment(
        't2',
        'sourcehawk',
        17,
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
const agent = owner.agent === 'codex' ? 'Codex' : owner.agent;
const filters = Object.keys(conversationFilterLabels) as ConversationFilter[];
function groupByReview(entries: ConversationEntry[]) {
  const groups = new Map<string, ConversationEntry[]>();
  for (const entry of entries) {
    if (entry.kind === 'review') groups.set(entry.id, []);
  }
  const roots = entries.filter((entry) => {
    if (entry.kind !== 'thread' || !entry.thread.reviewId) return true;
    const children = groups.get(entry.thread.reviewId);
    if (!children) return true;
    children.push(entry);
    return false;
  });
  return roots.map((entry) => ({ entry, threads: groups.get(entry.id) ?? [] }));
}

function GroupedPanel({
  item,
  filter,
  onFilter,
  sessionId,
  threads: chats,
}: ComponentProps<typeof Conversation>) {
  const [open, setOpen] = useState<string | null>(null);
  const chooseFilter = (id: ConversationFilter) => {
    onFilter(id);
    setOpen(null);
  };
  const client = useQueryClient();
  const [previous, setPrevious] = useState<HostItem | null>(null);
  const entries = conversation(item);
  const shown = new Set(filterConversation(entries, filter));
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
      <div className={styles.bar} data-part>
        <div className={gitStyles.filters} role="radiogroup" aria-label="Show entries">
          {filters.map((id, index) => (
            <button
              type="button"
              key={id}
              role="radio"
              aria-checked={filter === id}
              tabIndex={filter === id ? 0 : -1}
              onClick={() => chooseFilter(id)}
              onKeyDown={(event) => {
                const next = step(event, index, filters.length, 'ArrowLeft', 'ArrowRight');
                if (next === null) return;
                event.preventDefault();
                chooseFilter(filters[next]!);
                event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus();
              }}
            >
              {id === 'waiting' ? 'Needs you' : conversationFilterLabels[id]}{' '}
              <span className={styles.count} data-filter={id}>
                {filterConversation(entries, id).length}
              </span>
            </button>
          ))}
        </div>
        {previous && (
          <Button variant="ghost" onClick={() => update(previous)}>
            Undo
          </Button>
        )}
        <span>Newest first</span>
      </div>
      {shown.size === 0 && <p>No entries in this view.</p>}
      {groupByReview(entries).map(({ entry, threads }) => {
        const count = threads.filter((child) => shown.has(child)).length;
        const row = (current: ConversationEntry) => (
          <Row
            key={current.id}
            entry={current}
            chats={chats}
            item={item}
            update={update}
            threadCount={current === entry ? count : 0}
            visible={shown.has(current) || (current === entry && count > 0)}
            expanded={open === current.id}
            onOpen={() => setOpen(open === current.id ? null : current.id)}
          />
        );
        if (!threads.length) return row(entry);
        return (
          <div
            key={entry.id}
            role="group"
            aria-label={entryHeading(entry)}
            hidden={!shown.has(entry) && count === 0}
          >
            {row(entry)}
            <div className={styles.threads} hidden={count === 0}>
              {threads.map(row)}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function Row({
  chats,
  threadCount,
  visible,
  expanded,
  onOpen,
  entry,
  item,
  update,
}: {
  chats: ComponentProps<typeof Conversation>['threads'];
  threadCount: number;
  visible: boolean;
  expanded: boolean;
  onOpen: () => void;
  entry: ConversationEntry;
  item: HostItem;
  update: (next: HostItem) => void;
}) {
  const [panel, setPanel] = useState('');
  const [draft, setDraft] = useState({ chat: '', reply: '' });
  const [chat, setChat] = useState<string[]>([]);
  const [replies, setReplies] = useState<string[]>([]);
  const toggle = (name: string) => setPanel(panel === name ? '' : name);
  const thread = entry.kind === 'thread' ? entry.thread : null;
  const messages = thread?.comments ?? (entry.kind === 'comment' ? [entry.comment] : []);
  const last = messages.at(-1);
  const auto = entry.autoFixed;
  const [channel, setChannel] = useState<'chat' | 'reply'>('chat');
  const privateChat = channel === 'chat';
  const prefix = useId();
  const history = askedThread(chats, item, entry);
  const privateMessages =
    history?.messages.filter((m) => m.author !== 'host' && !isAutoFixNote(m)) ?? [];
  const decide = (action: 'accept' | 'reopen' | 'read' | 'resolve') => {
    const next = { ...item };
    if (action === 'accept' || action === 'reopen')
      next.autoFixed = item.autoFixed.filter((f) => f !== auto);
    if (action === 'read' || (action === 'resolve' && !thread?.resolved && !entry.question))
      next.waiting = item.waiting.filter((w) => w.id !== entry.waitingId);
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
    if (action !== 'resolve') onOpen();
    setPanel('');
  };
  const path = thread?.path ?? '';
  const review = entry.kind === 'review' ? entry.review : null;
  const first = review ?? messages[0];
  const body = first?.body.trim() || entryHeading(entry);
  const [opening, more] = body.split(/\r\n|[\r\n]/, 2);
  const preview = more === undefined ? opening : opening + '…';
  const waiting = !!entry.waitingId;
  const action = auto
    ? 'Review fix'
    : entry.question
      ? `Answer ${agent}`
      : waiting
        ? 'Review thread'
        : '';

  const count = messages.length + replies.length;
  return (
    <article
      hidden={!visible}
      data-entry={entry.id}
      data-tone={auto ? 'fix' : waiting ? 'wait' : 'plain'}
    >
      <div className={expanded && thread ? styles.threadHeader : undefined}>
        <button
          className={styles.row}
          data-part
          aria-label={expanded && thread ? `Collapse ${entryHeading(entry)}` : undefined}
          aria-expanded={expanded}
          onClick={() => {
            setPanel('');
            setChannel('chat');
            onOpen();
          }}
        >
          <span className={styles.kind}>
            <Icon name={review ? 'pullRequest' : thread ? 'file' : 'comment'} size={15} />
            {review ? 'Review' : thread ? 'Code thread' : 'Comment'}
          </span>
          {expanded && thread ? (
            <span className={styles.threadStatus}>
              {auto
                ? 'Auto-fixed'
                : waiting
                  ? 'Needs you'
                  : count + (count === 1 ? ' message' : ' messages')}
            </span>
          ) : (
            <>
              <span className={styles.subject}>
                <span className={expanded && !thread ? styles.body : styles.excerpt}>
                  {expanded && !thread ? body : preview}
                </span>
                <small>
                  {thread
                    ? path.split('/').at(-1)
                    : review
                      ? entryHeading(entry)
                      : first?.author.login}
                  {first && ' · '}
                  {first && when(entry.at)}
                  {threadCount > 0 &&
                    ' · ' + threadCount + (threadCount === 1 ? ' code thread' : ' code threads')}
                  {thread && ' · ' + count + (count === 1 ? ' message' : ' messages')}
                  {!thread &&
                    replies.length > 0 &&
                    ' · ' + replies.length + (replies.length === 1 ? ' reply' : ' replies')}
                </small>
              </span>
              <span className={styles.action}>
                {auto && <b>Auto-fixed</b>}
                {waiting && <b>Needs you</b>}
                {expanded
                  ? 'Collapse'
                  : action || (thread ? (thread.resolved ? 'Resolved' : 'Open') : '')}
              </span>
            </>
          )}
          <Icon name={expanded ? 'up' : 'chevron'} size={14} />
        </button>
        {expanded && panel !== 'reopen' && (auto || thread || (waiting && !entry.question)) && (
          <div className={styles.decisions}>
            {auto && (
              <>
                <Button size="sm" variant="primary" onClick={() => decide('accept')}>
                  <Icon name="check" size={13} />
                  Accept fix
                </Button>
                <Button size="sm" variant="ghost" onClick={() => toggle('reopen')}>
                  Reopen…
                </Button>
              </>
            )}
            {thread && (!auto || !thread.resolved) && (
              <Button
                size="sm"
                variant={thread.resolved ? 'ghost' : 'primary'}
                onClick={() => decide('resolve')}
              >
                {thread.resolved ? 'Unresolve' : 'Resolve'} on GitHub
              </Button>
            )}
            {waiting && !entry.question && (
              <Button size="sm" variant="ghost" onClick={() => decide('read')}>
                Mark read in Sessionhub
              </Button>
            )}
          </div>
        )}
      </div>
      {expanded && (
        <div className={styles.detail}>
          {panel === 'reopen' && (
            <aside>
              <p>
                {thread?.resolved
                  ? 'Reopen this thread on GitHub and move it to Needs you?'
                  : 'Move this discussion from Auto-fixed to Needs you?'}
              </p>
              <Button size="sm" variant="primary" onClick={() => decide('reopen')}>
                {thread?.resolved ? 'Reopen and move' : 'Move to Needs you'}
              </Button>
              {thread?.resolved && (
                <Button size="sm" variant="ghost" onClick={() => decide('resolve')}>
                  Unresolve on GitHub only
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => setPanel('')}>
                Cancel
              </Button>
            </aside>
          )}
          {thread && (
            <div className={styles.meta}>
              <code>
                {path}
                {thread.line &&
                  ' · ' + (thread.startLine ? thread.startLine + '–' : '') + thread.line}
              </code>
              <button onClick={() => toggle('changes')}>Open in Changes ↗</button>
              <span className={styles.resolution}>
                {thread.outdated && 'Outdated · '}
                {thread.resolved ? 'Resolved' : 'Unresolved'} on GitHub
              </span>
            </div>
          )}
          {panel === 'changes' && (
            <aside>Preview only · Opens the selected thread in Changes.</aside>
          )}
          {thread &&
            messages.map((m) => (
              <section key={m.id}>
                <b>{m.author.login}</b>{' '}
                <small>
                  {m.author.bot && 'Bot · '}
                  {when(m.createdAt)}
                </small>
                <p className={styles.body}>{m.body}</p>
              </section>
            ))}
          {replies.map((reply, i) => (
            <section key={i}>
              <b>You</b> <small>Public reply · Preview</small>
              <p>{reply}</p>
            </section>
          ))}
          <div className={styles.replyBar}>
            <span className={styles.replyLabel}>
              {thread
                ? 'Reply to this thread'
                : review
                  ? 'Reply to this review'
                  : 'Reply to this comment'}
            </span>
            <div className={styles.tabs} role="tablist" aria-label="Reply destination">
              {(['chat', 'reply'] as const).map((id) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  id={prefix + id}
                  aria-selected={channel === id}
                  aria-controls={prefix + '-composer'}
                  tabIndex={channel === id ? 0 : -1}
                  onClick={() => setChannel(id)}
                  onKeyDown={(event) => {
                    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                    event.preventDefault();
                    const next =
                      event.key === 'Home'
                        ? 'chat'
                        : event.key === 'End'
                          ? 'reply'
                          : privateChat
                            ? 'reply'
                            : 'chat';
                    setChannel(next);
                    document.getElementById(prefix + next)?.focus();
                  }}
                >
                  <Icon name={id === 'chat' ? 'comment' : 'github'} size={14} />
                  {id === 'chat' ? `${agent} · Private` : 'GitHub · Public'}
                </button>
              ))}
            </div>
          </div>
          <div
            role="tabpanel"
            id={prefix + '-composer'}
            aria-labelledby={prefix + channel}
            className={styles.composer}
          >
            {privateChat && (
              <>
                <AutoFixNote thread={history} />
                {privateMessages.map((message) => (
                  <p key={message.id}>
                    <b>{message.authorName}</b> · {message.body}
                  </p>
                ))}
                {entry.question &&
                  !privateMessages.some(
                    (m) => m.author === 'agent' && m.body === entry.question,
                  ) && (
                    <p>
                      <b>{agent}</b> · {entry.question}
                    </p>
                  )}
                {chat.map((text, i) => (
                  <p className={styles.outgoing} key={i}>
                    {text}
                  </p>
                ))}
              </>
            )}
            <ChatBox
              key={channel}
              privateChat={privateChat}
              text={draft[channel]}
              onChange={(text) => setDraft((current) => ({ ...current, [channel]: text }))}
              onSend={(text) => {
                if (privateChat) {
                  setChat([...chat, text]);
                  if (entry.question) decide('read');
                } else {
                  setReplies([...replies, text]);
                  setPanel('');
                }
              }}
            />
          </div>
        </div>
      )}
    </article>
  );
}
function ChatBox({
  privateChat,
  text,
  onChange,
  onSend,
}: {
  privateChat: boolean;
  text: string;
  onChange: (text: string) => void;
  onSend: (text: string) => void;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const [view, setView] = useState<SpeechView>({ phase: 'idle' });
  const busy = view.phase !== 'idle';
  const canSend = !busy && !!text.trim();
  const label = privateChat ? 'Send privately' : 'Reply on GitHub';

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
      const sample = privateChat
        ? 'Please check this change and run the tests.'
        : 'Thanks for the review. I’ll check this today.';
      onChange(text.trimEnd() ? text.trimEnd() + ' ' + sample : sample);
      setView({ phase: 'idle' });
      input.current?.focus();
    }, 850);
    return () => window.clearTimeout(timer);
  }, [view.phase, privateChat, text, onChange]);

  const talk = () => {
    if (view.phase === 'listening') setView({ phase: 'transcribing', levels: view.levels });
    else if (view.phase === 'idle') setView({ phase: 'listening', levels: [], seconds: 0 });
    else return false;
    return true;
  };
  const cancel = () => setView({ phase: 'idle' });
  return (
    <>
      <form
        className={styles.chatBox}
        onSubmit={(event) => {
          event.preventDefault();
          if (!canSend) return;
          onSend(text.trim());
          onChange('');
          input.current?.focus();
        }}
      >
        <textarea
          ref={input}
          rows={1}
          aria-label={privateChat ? `Private message to ${agent}` : 'Public GitHub reply'}
          placeholder={privateChat ? `Message ${agent} privately…` : 'Reply publicly on GitHub…'}
          readOnly={busy}
          value={text}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
            if (event.key === 'Escape') cancel();
          }}
        />
        <div className={styles.tools}>
          {busy && (
            <button
              type="button"
              className={styles.cancel}
              aria-label="Cancel dictation"
              onClick={cancel}
            >
              <Icon name="close" />
            </button>
          )}
          <SpeechContext value={{ sessionId: owner.id, view, talk, dismiss: cancel }}>
            <SpeechControls sessionId={owner.id} />
          </SpeechContext>
          <button
            type="submit"
            className={styles.send}
            disabled={!canSend}
            aria-label={label}
            title={label}
          >
            <Icon name="send" size={13} />
          </button>
        </div>
      </form>
      <small className={styles.hint}>
        {busy
          ? 'Voice preview · Sample audio and transcript'
          : privateChat
            ? `Only you and ${agent} can see this.`
            : 'Everyone on the pull request can see this.'}
      </small>
    </>
  );
}

const meta = {
  title: 'Git/Conversation',
  component: GitView,
  args: {
    sessionId: owner.id,
    target: { key: item.key, entry: { kind: 'review', threadId: null, id: 'landing' }, nonce: 1 },
  },
  render: (args) => <GitView {...args} conversationPanel={GroupedPanel} />,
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
        'config.get': () => defaultConfig(),
        'sessions.list': () => [owner],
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
