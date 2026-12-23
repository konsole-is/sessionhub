import { useId, useRef, useState, type KeyboardEvent } from 'react';
import {
  isAutoFixNote,
  type HostComment,
  type HostItem,
  type Message,
  type Thread,
} from '@sessionhub/protocol';
import { AutoFixNote, SessionChat, askedThread, chatAttention } from './SessionChat.tsx';
import { bridge, request } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { Icon } from '../../components/Icon.tsx';
import { Composer } from '../../components/chat/Composer.tsx';
import { conversationEntryId, type GitTarget } from './target.ts';
import styles from './Conversation.module.css';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { when } from '../../components/format.ts';
import { Markdown } from '../overview/Markdown.tsx';
import {
  commentBody,
  conversation,
  conversationFilterLabels,
  entryHeading,
  filterConversation,
  type ConversationEntry,
  type ConversationFilter,
} from './conversation.ts';
import { step } from './git.ts';
import gitStyles from './Git.module.css';

const filters = Object.keys(conversationFilterLabels) as ConversationFilter[];

function previewText(markdown: string) {
  let text = markdown.trim();
  while (text.startsWith('<!--')) {
    const end = text.indexOf('-->', 4);
    if (end === -1) break;
    text = text.slice(end + 3).trimStart();
  }
  const [opening = '', more] = text.split(/\r\n|[\r\n]/, 2);
  const title = opening.replace(/^#{1,6}[ \t]+/, '');
  return more === undefined ? title : title + '…';
}

function sentReviewComment(comments: HostComment[], note: Message, history: Message[]) {
  if (note.quoteId !== undefined) {
    const sent = history.find((m) => m.id === note.quoteId);
    return comments.find((comment) => comment.id === sent?.hostId);
  }
  // Older daemons could import a reply after sending it and retain it after deletion.
  const candidates = comments.filter((comment) => comment.createdAt <= note.at);
  const [only] = candidates;
  if (!only || candidates.length !== 1) return undefined;
  const mirrors = history.filter((m) => m.author === 'host' && m.at <= note.at);
  if (mirrors.length > 1) return undefined;
  const [mirrored] = mirrors;
  if (!mirrored) return only;
  if (mirrored.hostId) return only.id === mirrored.hostId ? only : undefined;
  return only.createdAt === mirrored.at &&
    only.author.login === mirrored.authorName &&
    only.body === mirrored.body
    ? only
    : undefined;
}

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
  return roots.map((entry) => ({
    entry,
    threads: entry.kind === 'review' ? (groups.get(entry.id) ?? []) : [],
  }));
}

export function Conversation({
  item,
  agent,
  target,
  initialEntryId,
  filter,
  onFilter,
  onOpenInChanges,
  sessionId,
  threads,
}: {
  item: HostItem;
  agent?: string | undefined;
  target?: GitTarget | null;
  initialEntryId?: string | null;
  sessionId: string;
  threads: Thread[];
  filter: ConversationFilter;
  onFilter: (filter: ConversationFilter) => void;
  /** Shows a review thread on code in the Changes tab. */
  onOpenInChanges?: (prUrl: string, hostThreadId: string) => void;
}) {
  const listId = useId();
  const filterRow = useRef<HTMLDivElement>(null);
  // An answer can take an entry out of the filter. It stays until the owner chooses a filter,
  // so that the owner sees the answer and what the session says to it.
  const [messaged, setMessaged] = useState<ReadonlySet<string>>(new Set());
  const all = conversation(item);
  const matching = new Set(filterConversation(all, filter));
  const shown = new Set(
    all.filter((entry) => matching.has(entry) || (entry.discussion && messaged.has(entry.id))),
  );
  const targetId = target?.entry ? conversationEntryId(target.entry) : null;
  const [expandedIds, setExpandedIds] = useState(() => {
    const initial =
      targetId ?? initialEntryId ?? all.find((entry) => entry.question || entry.discussion)?.id;
    return new Set(initial ? [initial] : []);
  });
  const toggle = (id: string) => {
    const next = new Set(expandedIds);
    if (next.delete(id)) setExpandedIds(next);
    else setExpandedIds(new Set([id]));
  };
  const attention = new Map<string, string>();
  for (const entry of all) {
    if (entry.question || entry.discussion || entry.waitingId) {
      const messages = askedThread(threads, item, entry)?.messages ?? [];
      attention.set(
        entry.id,
        chatAttention(messages, entry.waitingId, entry.question, entry.discussion),
      );
    }
  }
  const [previous, setPrevious] = useState(attention);
  const [seen, setSeen] = useState(target?.nonce);
  const [previousEntryId, setPreviousEntryId] = useState(initialEntryId);
  if (initialEntryId !== previousEntryId) setPreviousEntryId(initialEntryId);
  const changed = all.filter((entry) => attention.get(entry.id) !== previous.get(entry.id));
  if (changed.length || attention.size !== previous.size) setPrevious(attention);
  if (target && seen !== target.nonce) {
    setSeen(target.nonce);
    if (targetId) setExpandedIds(new Set([targetId]));
  } else if (initialEntryId && initialEntryId !== previousEntryId) {
    setExpandedIds(new Set([initialEntryId]));
  } else {
    const incoming = changed.filter(
      (entry) => shown.has(entry) && attention.has(entry.id) && !expandedIds.has(entry.id),
    );
    if (incoming.length)
      setExpandedIds(new Set([...expandedIds, ...incoming.map((entry) => entry.id)]));
  }

  const choose = (next: ConversationFilter) => {
    setMessaged(new Set());
    onFilter(next);
  };
  const onFilterKey = (event: KeyboardEvent, index: number) => {
    const next = step(event, index, filters.length, 'ArrowLeft', 'ArrowRight');
    if (next === null) return;
    event.preventDefault();
    choose(filters[next]!);
    filterRow.current?.querySelectorAll<HTMLButtonElement>('button')[next]?.focus();
  };
  const open = item.pullRequest?.state === 'open' || item.pullRequest?.state === 'draft';

  return (
    <div className={styles.conversation}>
      <div className={styles.bar}>
        <div
          ref={filterRow}
          className={gitStyles.filters}
          role="radiogroup"
          aria-label="Show entries"
          data-part
        >
          {filters.map((id, index) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-label={conversationFilterLabels[id]}
              aria-checked={filter === id}
              tabIndex={filter === id ? 0 : -1}
              onClick={() => choose(id)}
              onKeyDown={(event) => onFilterKey(event, index)}
            >
              {conversationFilterLabels[id]}{' '}
              <span className={styles.count} data-filter={id}>
                {filterConversation(all, id).length}
              </span>
            </button>
          ))}
        </div>
        <span>Newest first</span>
      </div>
      {shown.size === 0 && (
        <p className={gitStyles.muted}>
          {filter === 'all' ? 'No conversation yet.' : 'Nothing here for this filter.'}
        </p>
      )}
      <ol className={styles.list} aria-label="Conversation">
        {groupByReview(all).flatMap(({ entry, threads: children }) => {
          const visibleChildren = children.filter((child) => shown.has(child));
          const id = (row: ConversationEntry) => listId + row.kind + row.id;
          return [entry, ...children].map((current) => {
            const nested = current !== entry;
            const count = nested ? 0 : visibleChildren.length;
            const visible = shown.has(current) || count > 0;
            return (
              <li
                key={current.kind + current.id}
                hidden={!visible}
                className={nested ? styles.threads : undefined}
                role={nested ? 'none' : undefined}
              >
                <div
                  id={id(current)}
                  role={count ? 'group' : undefined}
                  aria-label={count ? entryHeading(entry) : undefined}
                  aria-owns={count ? visibleChildren.map(id).join(' ') : undefined}
                >
                  <Row
                    entry={current}
                    item={item}
                    sessionId={sessionId}
                    agentName={agent}
                    chats={threads}
                    threadCount={count}
                    visible={visible}
                    expanded={expandedIds.has(current.id)}
                    targetNonce={targetId === current.id ? target?.nonce : undefined}
                    onOpen={() => toggle(current.id)}
                    onMessage={() => setMessaged((ids) => new Set(ids).add(current.id))}
                    {...(open && onOpenInChanges ? { onOpenInChanges } : {})}
                  />
                </div>
              </li>
            );
          });
        })}
      </ol>
      <div data-part>
        <ItemComment item={item} />
      </div>
    </div>
  );
}

function Row({
  chats,
  threadCount,
  visible,
  expanded,
  targetNonce,
  onOpen,
  entry,
  item,
  agentName,
  sessionId,
  onMessage,
  onOpenInChanges,
}: {
  chats: Thread[];
  threadCount: number;
  visible: boolean;
  expanded: boolean;
  targetNonce: number | undefined;
  onOpen: () => void;
  entry: ConversationEntry;
  item: HostItem;
  agentName: string | undefined;
  sessionId: string;
  onMessage: () => void;
  onOpenInChanges?: (prUrl: string, threadId: string) => void;
}) {
  const [reopen, setReopen] = useState(false);
  const [visited, setVisited] = useState(false);
  if (expanded && !visited) setVisited(true);
  const requestAction = useAction();
  const thread = entry.kind === 'thread' ? entry.thread : null;
  const messages = thread?.comments ?? (entry.kind === 'comment' ? [entry.comment] : []);

  const auto = entry.autoFixed;
  const history = askedThread(chats, item, entry);
  const note = history?.messages.findLast(isAutoFixNote);
  const sentComment =
    note && thread && history ? sentReviewComment(messages, note, history.messages) : undefined;
  let subject = 'this';
  if (thread) {
    if (!sentComment) subject = 'a comment in this thread';
    else if (sentComment.editedAt && note) {
      // The host can edit a comment before we send our cached copy of it.
      subject = sentComment.editedAt > note.at ? 'an earlier version' : 'a version of this comment';
    }
  } else if (note) {
    const sent = history?.messages.findLast((m) => m.author === 'host' && m.id < note.id);
    const current = entry.kind === 'review' ? entry.review.body : messages[0]?.body;
    if (sent && sent.body !== current) subject = 'an earlier version';
  }
  const autoFixNote = note && (
    <div className={styles.autoFixNote}>
      <AutoFixNote note={note} subject={subject} />
    </div>
  );
  const replyId =
    history?.messages.findLast((m) => m.author === 'agent' && !m.postedToHost)?.id ?? 0;
  const { question, waitingId } = entry;
  const snapshot = { replyId, question, waitingId };
  const [atPublicOpen, setAtPublicOpen] = useState<typeof snapshot | null>(null);
  const channel = atPublicOpen ? 'reply' : 'chat';
  const setChannel = (next: 'chat' | 'reply') => {
    if (next !== channel) setAtPublicOpen(next === 'reply' ? snapshot : null);
  };
  const notice =
    atPublicOpen &&
    (question && (question !== atPublicOpen.question || waitingId !== atPublicOpen.waitingId)
      ? 'New question'
      : replyId > atPublicOpen.replyId
        ? 'New reply'
        : null);
  const [openedTarget, setOpenedTarget] = useState(targetNonce);
  if (targetNonce !== undefined && targetNonce !== openedTarget) {
    setOpenedTarget(targetNonce);
    setChannel('chat');
  }
  if (!expanded && channel === 'reply') setChannel('chat');
  const privateChat = channel === 'chat';
  const prefix = useId();
  const name = agentName || history?.messages.findLast((m) => m.author === 'agent')?.authorName;
  const agent = name ? name.charAt(0).toUpperCase() + name.slice(1) : 'the session';
  const decide = async (choice: 'accept' | 'reopen' | 'resolve' | 'read') => {
    const success = await requestAction.run(async () => {
      if (choice === 'resolve' && thread) {
        const askedAt = item.waiting.find((pending) => pending.threadId === thread.id)?.askedAt;
        await request('git.resolve', {
          key: item.key,
          threadId: thread.id,
          resolved: !thread.resolved,
          ...(askedAt === undefined ? {} : { askedAt }),
        });
      } else if (choice === 'read' && entry.waitingId)
        await request('git.markRead', { key: item.key, ids: [entry.waitingId] });
      else if ((choice === 'accept' || choice === 'reopen') && auto)
        await request('git.reviewFix', { key: item.key, id: auto.id, reopen: choice === 'reopen' });
    });
    if (success) setReopen(false);
  };
  const path = thread?.path ?? '';
  const review = entry.kind === 'review' ? entry.review : null;
  const first = review ?? messages[0];
  const url = first?.url;
  const body = review?.body ?? (messages[0] ? commentBody(messages[0]) : '');
  const preview = previewText(body) || entryHeading(entry);
  const waiting = !!entry.waitingId;
  const action =
    auto && !waiting
      ? 'Review fix'
      : entry.question
        ? `Answer ${agent}`
        : waiting
          ? thread
            ? 'Review thread'
            : 'Review'
          : '';

  const count = messages.length;
  return (
    <article
      hidden={!visible}
      data-part
      data-part-self
      tabIndex={-1}
      aria-label={entryHeading(entry)}
      data-entry={entry.id}
      data-tone={waiting ? 'wait' : auto ? 'fix' : 'plain'}
    >
      <div className={expanded && thread ? styles.threadHeader : undefined}>
        <button
          className={styles.row}
          aria-label={expanded && thread ? `Collapse ${entryHeading(entry)}` : undefined}
          aria-expanded={expanded}
          onClick={() => {
            setReopen(false);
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
              {auto && !waiting
                ? 'Auto-fixed'
                : waiting
                  ? 'Needs you'
                  : count + (count === 1 ? ' message' : ' messages')}
            </span>
          ) : (
            <>
              <span className={styles.subject}>
                <span className={expanded && !thread ? styles.body : styles.excerpt}>
                  {expanded && !thread ? entryHeading(entry) : preview}
                </span>
                <small title={first?.author.login}>
                  {expanded && !thread
                    ? null
                    : thread
                      ? path.split('/').at(-1)
                      : review
                        ? entryHeading(entry)
                        : (messages[0]?.agentLabel ?? first?.author.login)}
                  {first && !expanded && ' · '}
                  {!thread && first?.author.bot && (
                    <>
                      <span>bot</span> ·{' '}
                    </>
                  )}
                  {!thread && messages[0]?.editedAt && 'edited · '}
                  {first && when(messages[0]?.editedAt ?? entry.at)}
                  {threadCount > 0 &&
                    ' · ' + threadCount + (threadCount === 1 ? ' code thread' : ' code threads')}
                  {thread && ' · ' + count + (count === 1 ? ' message' : ' messages')}
                </small>
              </span>
              <span className={styles.action}>
                {auto && !waiting && <b>Auto-fixed</b>}
                {waiting && <b>Needs you</b>}
                {expanded
                  ? 'Collapse'
                  : action || (thread ? (thread.resolved ? 'Resolved' : 'Open') : '')}
              </span>
            </>
          )}
          <Icon name={expanded ? 'up' : 'chevron'} size={14} />
        </button>
        {expanded &&
          !reopen &&
          (url || auto || thread || (waiting && !entry.discussion && !entry.question)) && (
            <div className={styles.decisions}>
              {url && (
                <Button
                  disabled={requestAction.busy}
                  size="sm"
                  variant="ghost"
                  onClick={() => void requestAction.run(() => bridge().openUrl(url))}
                >
                  <Icon name="external" size={13} />
                  Open on {item.hostName}
                </Button>
              )}
              {auto && (
                <>
                  <Button
                    disabled={requestAction.busy}
                    size="sm"
                    variant="primary"
                    onClick={() => void decide('accept')}
                  >
                    <Icon name="check" size={13} />
                    Accept fix
                  </Button>
                  <Button
                    disabled={requestAction.busy}
                    size="sm"
                    variant="ghost"
                    onClick={() => setReopen(true)}
                  >
                    Reopen…
                  </Button>
                </>
              )}
              {thread && (!auto || !thread.resolved) && (
                <Button
                  disabled={requestAction.busy}
                  size="sm"
                  variant={thread.resolved ? 'ghost' : 'primary'}
                  onClick={() => void decide('resolve')}
                >
                  {thread.resolved ? 'Unresolve' : 'Resolve'} on {item.hostName}
                </Button>
              )}
              {waiting && !entry.discussion && !entry.question && (
                <Button
                  disabled={requestAction.busy}
                  size="sm"
                  variant="ghost"
                  onClick={() => void decide('read')}
                >
                  Mark read in Sessionhub
                </Button>
              )}
            </div>
          )}
      </div>
      {(expanded || visited) && (
        <div className={styles.detail} hidden={!expanded}>
          {!thread && (
            <div className={styles.discussion}>
              <Markdown text={body} />
              {autoFixNote}
            </div>
          )}
          <ErrorText error={requestAction.error} />
          {reopen && (
            <aside>
              <p>
                {thread?.resolved
                  ? `Reopen this thread on ${item.hostName} and move it to Needs you?`
                  : 'Move this discussion from Auto-fixed to Needs you?'}
              </p>
              <Button
                disabled={requestAction.busy}
                size="sm"
                variant="primary"
                onClick={() => void decide('reopen')}
              >
                {thread?.resolved ? 'Reopen and move' : 'Move to Needs you'}
              </Button>
              {thread?.resolved && (
                <Button
                  disabled={requestAction.busy}
                  size="sm"
                  variant="ghost"
                  onClick={() => void decide('resolve')}
                >
                  Unresolve on {item.hostName} only
                </Button>
              )}
              <Button
                disabled={requestAction.busy}
                size="sm"
                variant="ghost"
                onClick={() => setReopen(false)}
              >
                Cancel
              </Button>
            </aside>
          )}
          {thread && (
            <div className={styles.meta}>
              <code>
                {path}
                {thread.line &&
                  ' · ' +
                    (thread.startLine && thread.startLine !== thread.line
                      ? thread.startLine + '–'
                      : '') +
                    thread.line}
              </code>
              {onOpenInChanges && (
                <button
                  aria-label="Open in Changes"
                  onClick={() => onOpenInChanges(item.url, thread.id)}
                >
                  Open in Changes ↗
                </button>
              )}
              <span className={styles.resolution}>
                {thread.outdated && 'Outdated · '}
                {thread.resolved ? 'Resolved' : 'Unresolved'} on {item.hostName}
              </span>
            </div>
          )}
          {thread &&
            messages.map((m) => (
              <section data-reply={m.id} tabIndex={-1} className={styles.discussion} key={m.id}>
                <b title={m.author.login}>{m.agentLabel ?? m.author.login}</b>{' '}
                <small>
                  {m.author.bot && 'Bot · '}
                  {when(m.editedAt ?? m.createdAt)}
                  {m.editedAt && ' · edited'}
                </small>
                {m.body.trim() ? <Markdown text={commentBody(m)} /> : <p>No text.</p>}
                {m === sentComment && autoFixNote}
              </section>
            ))}
          {thread && !sentComment && autoFixNote}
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
                {id === 'chat' ? `${agent} · Private` : `${item.hostName} · Public`}
                {id === 'chat' && (
                  <span className={styles.notice} role="status">
                    {notice}
                  </span>
                )}
              </button>
            ))}
          </div>
          <div
            role="tabpanel"
            id={prefix + '-composer'}
            aria-labelledby={prefix + channel}
            className={styles.composer}
          >
            <div hidden={!privateChat}>
              <SessionChat
                item={item}
                sessionId={sessionId}
                entry={{ kind: entry.kind, id: entry.id }}
                thread={history}
                discussion={entry.discussion}
                question={entry.question}
                waitingId={entry.waitingId}
                onMessage={onMessage}
                embedded={{ agent, active: visible && expanded && privateChat }}
              />
            </div>
            <div hidden={privateChat}>
              <Composer
                preserveWhitespace
                active={visible && expanded && !privateChat}
                placeholder={`Reply to this ${entry.kind} on ${item.hostName}…`}
                label={`Reply on ${item.hostName}`}
                sendLabel="Post"
                hint={`Everyone on the ${item.pullRequest ? 'pull request' : 'issue'} can see this.`}
                onSend={(body) =>
                  request('git.reply', {
                    key: item.key,
                    target: thread
                      ? { kind: 'thread', threadId: thread.id }
                      : { kind: 'comment', commentId: entry.id },
                    body,
                  })
                }
              />
            </div>
          </div>
        </div>
      )}
    </article>
  );
}

function ItemComment({ item }: { item: HostItem }) {
  const [open, setOpen] = useState(false);
  const label = `Comment on ${item.hostName}`;
  return open ? (
    <Composer
      preserveWhitespace
      autoFocus
      placeholder={label}
      sendLabel="Post"
      onCancel={() => setOpen(false)}
      onSent={() => setOpen(false)}
      onSend={(body) => request('git.reply', { key: item.key, target: { kind: 'item' }, body })}
    />
  ) : (
    <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
      {label}
    </Button>
  );
}
