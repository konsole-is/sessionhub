import { useRef, useState } from 'react';
import {
  isAutoFixNote,
  lastPublicMessage,
  type HostItem,
  type Message,
  type Thread,
} from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { Badge } from '../../components/Badge.tsx';
import { Button } from '../../components/Button.tsx';
import { Composer } from '../../components/chat/Composer.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { agentLabel, when } from '../../components/format.ts';
import { MessageList } from '../../components/chat/MessageList.tsx';
import { ReplyStatus } from '../../components/chat/ReplyStatus.tsx';
import { openEntries } from './git.ts';
import styles from './Git.module.css';

export type AskEntry = { kind: 'thread' | 'comment' | 'review' | 'conflict'; id: string };

/** The answer that Go ahead sends. */
export const GO_AHEAD = 'Yes, go ahead as you propose.';

/** The thread that carries the owner's messages to the session about `entry`, if any. */
export function askedThread(
  threads: Thread[],
  item: HostItem,
  entry: AskEntry,
): Thread | undefined {
  const id = entry.kind === 'conflict' ? `conflict:${item.key}` : entry.id;
  return threads.find((thread) => thread.host?.prUrl === item.url && thread.host.threadId === id);
}

export function chatAttention(
  messages: Message[],
  waitingId: string | null | undefined,
  question: string | null | undefined,
  discussion: boolean,
) {
  const replyId = discussion
    ? messages.reduce(
        (latest, message) => (message.author === 'agent' ? Math.max(latest, message.id) : latest),
        0,
      )
    : null;
  return JSON.stringify([waitingId, question, discussion, replyId]);
}

/**
 * The note that auto-fix sent the entry to the session, with its time, or nothing. It shows
 * beside the entry, because the chat leaves the note out: the owner did not write it.
 */
export function AutoFixNote({
  note,
  subject = 'this',
}: {
  note: Message | undefined;
  subject?: string;
}) {
  if (!note) return null;
  return (
    <Badge>
      {note.body.replace('sent this to', `sent ${subject} to`).replace(/\.$/, '')} · {when(note.at)}
    </Badge>
  );
}

/**
 * Enter and Send keep replies private. Only Go ahead and Send to fix post the fix report.
 * The owner can collapse the chat or resolve the discussion independently of that work.
 */
export function SessionChat({
  item,
  sessionId,
  entry,
  thread,
  question,
  discussion = false,
  waitingId,
  withAgent = null,
  onMessage,
  onSettle,
  embedded,
}: {
  item: HostItem;
  sessionId: string;
  entry: AskEntry;
  thread: Thread | undefined;
  /** The question with which the session handed the entry back, while it waits. */
  question?: string | null;
  discussion?: boolean;
  /** The id that marks the entry as read, while it waits for the owner. */
  waitingId?: string | null;
  /** The agent of the session that owes the owner an answer. Null when no session owes one. */
  withAgent?: string | null;
  embedded?: { agent: string; active: boolean };
  /** Called when a message to the session starts to send. */
  onMessage?: () => void;
  /** Called when the owner resolved the discussion. */
  onSettle?: () => void;
}) {
  const action = useAction();
  const messages = (thread?.messages ?? []).filter((message) => message.author !== 'host');
  const reply = messages.findLast((message) => message.author === 'agent');
  const asked = question
    ? messages.findLast((message) => message.author === 'agent' && message.body === question)
    : undefined;
  // The daemon clears fix after it posted the answer of the fix, which comes after resolved.
  const fixing = thread?.fix === true;
  const [draft, setDraft] = useState('');
  // The draft as typed last, read when Send to fix ends.
  const latestDraft = useRef(draft);
  const changeDraft = (next: string) => {
    latestDraft.current = next;
    setDraft(next);
  };
  const lastPublic = thread && lastPublicMessage(thread);
  const waiting =
    messages.some((m) => m.privateReplyPending) ||
    (lastPublic?.author === 'you' && (discussion || !thread?.resolved));
  const canFix = entry.kind !== 'conflict' || item.pullRequest?.mergeable === 'conflicting';
  // The note of auto-fix shows on the entry, since the owner did not write it.
  const chat = messages.filter((message) => !isAutoFixNote(message));
  const run = (perform: () => Promise<unknown>) => void action.run(perform);
  const [dictating, setDictating] = useState(false);
  const name = embedded?.agent ?? reply?.authorName ?? 'the session';
  const canPost = (message: Message) =>
    entry.kind !== 'conflict' && !fixing && message.author === 'agent';

  // The chat opens by itself only when the owner has something to do in it, and stays open
  // after a message of the owner.
  const needsYou =
    discussion || Boolean(question) || Boolean(waitingId) || entry.kind === 'conflict';
  // What the owner is asked now. A choice to open or close the chat holds only while it
  // stays the same: an edit of a comment that waits again keeps its waiting id.
  const attention = needsYou ? chatAttention(messages, waitingId, question, discussion) : null;
  const [chosen, setChosen] = useState<{
    open: boolean;
    attention: string | null;
  } | null>(null);
  if (chosen && chosen.attention !== attention) setChosen(null);
  const open = !!embedded || (chosen?.attention === attention ? chosen.open : needsYou);
  const askedAt =
    openEntries(item).find((pending) => (pending.threadId ?? pending.id) === entry.id)?.askedAt ??
    null;
  const send = (body: string, fix: boolean) => {
    onMessage?.();
    return request('git.ask', {
      key: item.key,
      sessionId,
      entry,
      body,
      fix,
      askedAt,
    });
  };
  // Another session than the one that replied last can owe the answer.
  const awaited = agentLabel(withAgent ?? name);
  const works = `${awaited} works on it`;
  // An older daemon does not say whose turn an open discussion is.
  const agentsTurn = discussion && item.withAgent ? withAgent !== null : waiting || fixing;
  const status = agentsTurn
    ? works
    : question
      ? `${agentLabel(name)} asks you`
      : discussion || waitingId
        ? 'Waits for you'
        : 'Nothing to answer';
  const last = chat.at(-1);
  const questionStatus = embedded && question && !waiting && !fixing && (
    <span className={styles.chatStatus}>{status}</span>
  );

  return (
    <section
      className={embedded ? undefined : styles.chat}
      data-needs-you={(needsYou && !withAgent) || undefined}
      aria-label={`With ${name}, only you see this`}
    >
      {!embedded && (
        <div className={styles.chatHead}>
          <span className={styles.chatTitle}>With {name}</span>
          <span className={styles.chatStatus}>{status}</span>
          <Button
            size="sm"
            variant="ghost"
            className={styles.chatToggle}
            aria-expanded={open}
            onClick={() => setChosen({ open: !open, attention })}
          >
            {open ? 'Close chat' : chat.length > 0 ? `Open chat (${chat.length})` : 'Open chat'}
          </Button>
        </div>
      )}
      {!open && last && (
        <p className={styles.chatPreview}>
          <span className={styles.muted}>{last.authorName}:</span> {last.body}
        </p>
      )}
      {/* Hidden, not unmounted, while closed: a request that still runs keeps its state. */}
      <div className={styles.chatBody} hidden={!open}>
        {!embedded && (
          <p className={styles.muted}>Enter and Send keep your conversation private.</p>
        )}
        {question && !asked ? (
          <div className={styles.chatQuestion}>
            {questionStatus}
            <p>{question}</p>
          </div>
        ) : (
          questionStatus
        )}
        {chat.length > 0 && (
          <MessageList
            messages={chat}
            hostName={item.hostName}
            canPost={canPost}
            onPostToHost={(message) => request('threads.postToHost', { messageId: message.id })}
            {...(asked ? { waitingId: asked.id } : {})}
          />
        )}
        {agentsTurn && (waiting || (embedded && fixing)) && (
          <ReplyStatus>
            {waiting ? `Waiting for ${withAgent ? awaited : name} to answer.` : works}
          </ReplyStatus>
        )}
        {canFix && !embedded && (
          <p className={styles.muted}>
            {entry.kind === 'conflict'
              ? 'A fix pushes the conflict resolution to the branch.'
              : `A fix pushes changes and posts the fix report to ${item.hostName}.`}
          </p>
        )}
        <Composer
          active={embedded?.active ?? open}
          onDictating={setDictating}
          secondaryAction={
            <div className={styles.entryActions}>
              {canFix && !fixing && question && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={action.busy || dictating}
                  onClick={() => run(() => send(GO_AHEAD, true))}
                >
                  Go ahead
                </Button>
              )}
              {canFix && !fixing && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={action.busy || dictating}
                  title={`Ask ${name} to push changes and post the fix report to ${item.hostName}`}
                  onClick={() =>
                    run(async () => {
                      const sent = draft;
                      await send(sent.trim(), true);
                      if (latestDraft.current === sent) changeDraft('');
                    })
                  }
                >
                  Send to fix
                </Button>
              )}
              {discussion && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={action.busy || dictating}
                  onClick={() =>
                    run(async () => {
                      await request('git.resolveDiscussion', {
                        key: item.key,
                        ref: entry.id,
                        askedAt,
                      });
                      onSettle?.();
                    })
                  }
                >
                  Resolve discussion
                </Button>
              )}
            </div>
          }
          {...(embedded
            ? {
                hint:
                  canFix && !fixing
                    ? `Send is private. A fix pushes changes and posts the fix report to ${item.hostName}.`
                    : `Only you and ${name} can see this.`,
                label: `Message ${name}`,
              }
            : {})}
          placeholder={
            embedded
              ? `Talk to ${name} about this ${entry.kind}…`
              : entry.kind === 'conflict'
                ? `Message ${name} about the conflicts`
                : `Message ${name}`
          }
          value={draft}
          onChange={changeDraft}
          onSend={async (body) => {
            if (!(await action.run(() => send(body, false)))) throw new Error();
          }}
        />
      </div>
      <ErrorText error={action.error} />
    </section>
  );
}
