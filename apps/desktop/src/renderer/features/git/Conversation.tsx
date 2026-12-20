import { useRef, useState, type KeyboardEvent } from 'react';
import { DraftSpeech } from '../speech/DraftSpeech.tsx';
import type { HostComment, HostItem, Thread } from '@sessionhub/protocol';
import { AutoFixNote, SessionChat, askedThread, type AskEntry } from './SessionChat.tsx';
import { request } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { Badge } from '../../components/Badge.tsx';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { when } from '../../components/format.ts';
import { Markdown } from '../overview/Markdown.tsx';
import {
  conversation,
  conversationFilterLabels,
  entryHeading,
  filterConversation,
  type ConversationEntry,
  type ConversationFilter,
} from './conversation.ts';
import { step } from './git.ts';
import styles from './Git.module.css';

const filters = Object.keys(conversationFilterLabels) as ConversationFilter[];

/**
 * The review threads, comments and review texts of an item, oldest first, with the filters
 * All, Waits for me and Auto-fixed. Entries that wait have a red label in their header,
 * Auto-fixed ones a blue one.
 */
export function Conversation({
  item,
  filter,
  onFilter,
  onOpenInChanges,
  sessionId,
  threads,
}: {
  item: HostItem;
  sessionId: string;
  threads: Thread[];
  filter: ConversationFilter;
  onFilter: (filter: ConversationFilter) => void;
  /** Shows a review thread on code in the Changes tab. */
  onOpenInChanges?: (prUrl: string, hostThreadId: string) => void;
}) {
  const filterRow = useRef<HTMLDivElement>(null);
  // Starting a discussion moves an entry out of Auto-fixed. Keep it visible until the
  // owner resolves it or picks a filter.
  const [messaged, setMessaged] = useState<ReadonlySet<string>>(new Set());
  const all = conversation(item);
  const matching = new Set(filterConversation(all, filter));
  const entries = all.filter(
    (entry) => matching.has(entry) || (entry.discussion && messaged.has(entry.id)),
  );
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
    <div className={styles.panel}>
      <div
        ref={filterRow}
        className={styles.filters}
        role="radiogroup"
        aria-label="Show entries"
        data-part
      >
        {filters.map((id, index) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={filter === id}
            tabIndex={filter === id ? 0 : -1}
            onClick={() => choose(id)}
            onKeyDown={(event) => onFilterKey(event, index)}
          >
            {conversationFilterLabels[id]}
          </button>
        ))}
      </div>
      {entries.length === 0 ? (
        <p className={styles.muted}>
          {filter === 'all' ? 'No conversation yet.' : 'Nothing here for this filter.'}
        </p>
      ) : (
        <ol className={styles.conversation} aria-label="Conversation">
          {entries.map((entry) => (
            <li key={`${entry.kind}-${entry.id}`}>
              <Entry
                item={item}
                entry={entry}
                sessionId={sessionId}
                threads={threads}
                onMessage={() => setMessaged((ids) => new Set(ids).add(entry.id))}
                {...(open && onOpenInChanges ? { onOpenInChanges } : {})}
              />
            </li>
          ))}
        </ol>
      )}
      <div data-part>
        <Reply item={item} target={{ kind: 'item' }} label="Comment" />
      </div>
    </div>
  );
}

function Entry({
  item,
  entry,
  onOpenInChanges,
  sessionId,
  threads,
  onMessage,
}: {
  item: HostItem;
  entry: ConversationEntry;
  sessionId: string;
  threads: Thread[];
  /** Called when the owner sends a message to the session about the entry. */
  onMessage: () => void;
  onOpenInChanges?: (prUrl: string, hostThreadId: string) => void;
}) {
  const action = useAction();
  const comments: HostComment[] =
    entry.kind === 'thread'
      ? entry.thread.comments
      : entry.kind === 'comment'
        ? [entry.comment]
        : [
            {
              id: entry.review.id,
              author: entry.review.author,
              body: entry.review.body,
              createdAt: entry.review.submittedAt,
              editedAt: null,
            },
          ];
  const thread = entry.kind === 'thread' ? entry.thread : null;
  const ask: AskEntry = { kind: entry.kind, id: entry.id };
  const chat = askedThread(threads, item, ask);
  const agent = chat?.messages.findLast((message) => message.author === 'agent')?.authorName;
  const label = entry.question
    ? `${agent ?? 'The session'} asks you`
    : entry.waitingId
      ? 'Waits for you'
      : entry.autoFixed
        ? 'Auto-fixed'
        : null;
  const run = (perform: () => Promise<unknown>) => void action.run(perform);

  return (
    <article
      className={styles.entry}
      data-entry={entry.id}
      data-part
      data-part-self
      tabIndex={-1}
      aria-label={entryHeading(entry)}
    >
      <header className={styles.entryHead}>
        {label && <Badge tone={label === 'Auto-fixed' ? 'accent' : 'danger'}>{label}</Badge>}
        <span className={styles.entryTitle}>{entryHeading(entry)}</span>
        {thread && onOpenInChanges && (
          <Button size="sm" onClick={() => onOpenInChanges(item.url, thread.id)}>
            View in Changes
          </Button>
        )}
        <AutoFixNote thread={chat} />
        {thread?.resolved && <span className={styles.muted}>Resolved</span>}
        {thread?.outdated && <span className={styles.muted}>Outdated</span>}
      </header>
      {comments.map((comment, index) => (
        <div
          key={comment.id}
          data-reply={thread ? comment.id : undefined}
          tabIndex={thread ? -1 : undefined}
          className={index > 0 ? styles.replyComment : styles.firstComment}
        >
          <p className={styles.muted}>
            {comment.author.login}
            {comment.author.bot && (
              <>
                {' '}
                <Badge title="Written by a bot">bot</Badge>
              </>
            )}{' '}
            · {when(comment.editedAt ?? comment.createdAt)}
            {comment.editedAt && ' · edited'}
          </p>
          {comment.body.trim() ? (
            <Markdown text={comment.body} />
          ) : (
            <p className={styles.muted}>No text.</p>
          )}
        </div>
      ))}
      <div className={styles.entryActions}>
        {entry.autoFixed && (
          <>
            <Button
              size="sm"
              variant="primary"
              disabled={action.busy}
              onClick={() =>
                run(() =>
                  request('git.reviewFix', {
                    key: item.key,
                    id: entry.autoFixed!.id,
                    reopen: false,
                  }),
                )
              }
            >
              Looks right
            </Button>
            <Button
              size="sm"
              disabled={action.busy}
              onClick={() =>
                run(() =>
                  request('git.reviewFix', {
                    key: item.key,
                    id: entry.autoFixed!.id,
                    reopen: true,
                  }),
                )
              }
            >
              Reopen
            </Button>
          </>
        )}
        {entry.waitingId && !entry.question && !entry.discussion && (
          <Button
            size="sm"
            disabled={action.busy}
            onClick={() =>
              run(() => request('git.markRead', { key: item.key, ids: [entry.waitingId!] }))
            }
          >
            Mark as read
          </Button>
        )}
      </div>
      <ErrorText error={action.error} />
      <SessionChat
        item={item}
        sessionId={sessionId}
        entry={ask}
        thread={chat}
        discussion={entry.discussion}
        question={entry.question}
        waitingId={entry.waitingId}
        onMessage={onMessage}
      />
      <section className={styles.onHost} aria-label={`On ${item.hostName}, public`}>
        <p className={styles.chatHead}>
          <span className={styles.chatTitle}>On {item.hostName}</span>
          <span className={styles.muted}>public, everyone on the item sees this</span>
        </p>
        <div className={styles.entryActions}>
          {thread && (
            <Button
              size="sm"
              disabled={action.busy}
              onClick={() =>
                run(() =>
                  request('git.resolve', {
                    key: item.key,
                    threadId: thread.id,
                    resolved: !thread.resolved,
                  }),
                )
              }
            >
              {thread.resolved ? `Unresolve on ${item.hostName}` : `Resolve on ${item.hostName}`}
            </Button>
          )}
        </div>
        <Reply
          item={item}
          target={
            thread
              ? { kind: 'thread', threadId: thread.id }
              : { kind: 'comment', commentId: entry.id }
          }
          label="Reply"
        />
      </section>
    </article>
  );
}

/**
 * A box that posts the owner's text to the code host. It opens on a click, and keeps the
 * text and shows why when the post fails.
 */
function Reply({
  item,
  target,
  label,
}: {
  item: HostItem;
  target:
    | { kind: 'thread'; threadId: string }
    | { kind: 'comment'; commentId: string }
    | { kind: 'item' };
  label: 'Reply' | 'Comment';
}) {
  const [text, setText] = useState<string | null>(null);
  const draft = useRef<HTMLTextAreaElement>(null);
  const post = useAction();
  if (text === null)
    return (
      <Button size="sm" variant="ghost" onClick={() => setText('')}>
        {label === 'Reply' ? `Reply on ${item.hostName}` : `Comment on ${item.hostName}`}
      </Button>
    );
  const field = label === 'Reply' ? `Reply on ${item.hostName}` : `Comment on ${item.hostName}`;
  return (
    <form
      className={styles.editor}
      onSubmit={(event) => {
        event.preventDefault();
        void post
          .run(() => request('git.reply', { key: item.key, target, body: text }))
          .then((posted) => posted && setText(null));
      }}
    >
      <textarea
        ref={draft}
        aria-label={field}
        value={text}
        rows={4}
        autoFocus
        onChange={(event) => setText(event.target.value)}
      />
      <ErrorText error={post.error} />
      <div className={styles.editorButtons}>
        <DraftSpeech field={draft} />
        <Button type="submit" variant="primary" size="sm" disabled={post.busy || !text.trim()}>
          Post
        </Button>
        <Button size="sm" disabled={post.busy} onClick={() => setText(null)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
