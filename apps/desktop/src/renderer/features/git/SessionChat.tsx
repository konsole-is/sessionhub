import { useRef, useState } from 'react';
import { isAutoFixNote, type HostItem, type Message, type Thread } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { Badge } from '../../components/Badge.tsx';
import { Button } from '../../components/Button.tsx';
import { Composer } from '../../components/chat/Composer.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { when } from '../../components/format.ts';
import { MessageList } from '../../components/chat/MessageList.tsx';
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

/**
 * The note that auto-fix sent the entry to the session, with its time, or nothing. It shows
 * beside the entry, because the chat leaves the note out: the owner did not write it.
 */
export function AutoFixNote({ thread }: { thread: Thread | undefined }) {
  const note = thread?.messages.findLast(isAutoFixNote);
  if (!note) return null;
  return (
    <Badge>
      {note.body.replace(/\.$/, '')} · {when(note.at)}
    </Badge>
  );
}

/**
 * The private chat with the session about one entry: what auto-fix sent, the session's
 * question and answers, and the owner's messages. Nothing here reaches the code host, except
 * the session's answer to a fix and a message that the owner posts with Post.
 *
 * While the session's question waits, the message field answers it, and Go ahead answers
 * "Yes, go ahead as you propose."; either closes the question and lets the session finish
 * the fix. Close without answering marks the entry as read and tells the session nothing.
 * Otherwise the field asks the session, which answers here without changing code, and Send
 * to fix has it make the change, with the text of the field as its instruction. While a fix runs, the field adds to that fix.
 */
export function SessionChat({
  item,
  sessionId,
  entry,
  thread,
  question,
  waitingId,
  onMessage,
  embedded,
}: {
  item: HostItem;
  sessionId: string;
  entry: AskEntry;
  thread: Thread | undefined;
  /** The question with which the session handed the entry back, while it waits. */
  question?: string | null;
  /** The id that marks the entry as read, while it waits for the owner. */
  waitingId?: string | null;
  /** Called when a message to the session starts to send. */
  embedded?: { agent: string; active: boolean };
  onMessage?: () => void;
}) {
  const action = useAction();
  const messages = (thread?.messages ?? []).filter((message) => message.author !== 'host');
  const agent = messages.findLast((message) => message.author === 'agent')?.authorName;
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
  const waiting = messages.at(-1)?.author === 'you' && !thread?.resolved;
  // The note of auto-fix shows on the entry, since the owner did not write it.
  const chat = messages.filter((message) => !isAutoFixNote(message));
  const run = (perform: () => Promise<unknown>) => void action.run(perform);
  const [dictating, setDictating] = useState(false);
  const name = embedded?.agent ?? agent ?? 'the session';
  const canPost = (message: Message) =>
    entry.kind !== 'conflict' && !fixing && message.author === 'agent';

  // The chat opens by itself only when the owner has something to do in it, and stays open
  // after a message of the owner.
  const needsYou = Boolean(question) || Boolean(waitingId) || entry.kind === 'conflict';
  // What the owner is asked now. A choice to open or close the chat holds only while it
  // stays the same: an edit of a comment that waits again keeps its waiting id.
  const attention = needsYou ? `${waitingId ?? ''}:${question ?? ''}` : null;
  const [chosen, setChosen] = useState<{
    open: boolean;
    attention: string | null;
    /** The owner sent a message, so the chat stays open when its question closes. */
    sent?: boolean;
  } | null>(null);
  if (chosen && chosen.attention !== attention)
    setChosen(chosen.sent ? { ...chosen, attention } : null);
  const open = !!embedded || (chosen && chosen.attention === attention ? chosen.open : needsYou);
  const send = (body: string, fix: boolean) => {
    onMessage?.();
    setChosen({ open: true, attention, sent: true });
    return request('git.ask', { key: item.key, sessionId, entry, body, fix });
  };
  const Name = name.charAt(0).toUpperCase() + name.slice(1);
  const status = question
    ? `${Name} asks you`
    : waitingId
      ? 'Waits for you'
      : waiting || fixing
        ? `${Name} works on it`
        : 'Nothing to answer';
  const last = chat.at(-1);

  return (
    <section
      className={embedded ? undefined : styles.chat}
      data-needs-you={needsYou || undefined}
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
        {!embedded && <p className={styles.muted}>A private chat, only you see this.</p>}
        {embedded && ((question && asked) || (fixing && !waiting)) && (
          <span className={styles.chatStatus}>{status}</span>
        )}
        {question && !asked && (
          <p className={styles.chatQuestion}>
            <span className={styles.muted}>{name} asks you</span> {question}
          </p>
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
        {waiting && (
          <p className={styles.muted} role="status">
            {fixing
              ? `Waiting for ${name}. Its answer is posted on ${item.hostName}.`
              : `Waiting for ${name} to answer.`}
          </p>
        )}
        {question && (
          <div className={styles.entryActions}>
            <Button
              size="sm"
              disabled={action.busy || dictating}
              onClick={() => run(() => send(GO_AHEAD, true))}
            >
              Go ahead
            </Button>
            {waitingId && (
              <Button
                size="sm"
                disabled={action.busy || dictating}
                onClick={() =>
                  run(() => request('git.markRead', { key: item.key, ids: [waitingId] }))
                }
              >
                Close without answering
              </Button>
            )}
          </div>
        )}
        <Composer
          secondaryAction={
            !question &&
            !fixing && (
              <Button
                size="sm"
                variant="ghost"
                title={`Ask ${name} to fix this and post the result on ${item.hostName}`}
                disabled={action.busy || dictating}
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
            )
          }
          active={embedded?.active ?? open}
          onDictating={setDictating}
          {...(embedded
            ? {
                hint:
                  question || fixing
                    ? `Your message is private. The fix reply will be posted on ${item.hostName}.`
                    : `Only you and ${name} can see this.`,
                label: question ? `Answer ${name}` : fixing ? 'Add to the fix' : `Message ${name}`,
              }
            : {})}
          placeholder={
            embedded && !question && !fixing
              ? `Talk to ${name} about this ${entry.kind}…`
              : question
                ? `Answer ${name}`
                : fixing
                  ? `Add to the fix`
                  : entry.kind === 'conflict'
                    ? `Message ${name} about the conflicts`
                    : `Message ${name}`
          }
          value={draft}
          onChange={changeDraft}
          // A conflict can only be sent to fix, so a message about it is a note for the fix.
          onSend={async (body) => {
            const fix = Boolean(question) || fixing || entry.kind === 'conflict';
            // One send at a time with the buttons. ErrorText shows a failure, and the draft stays.
            if (!(await action.run(() => send(body, fix)))) throw new Error();
          }}
        />
      </div>
      <ErrorText error={action.error} />
    </section>
  );
}
