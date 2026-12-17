import { useState } from 'react';
import type { HostItem, Thread } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { Markdown } from '../overview/Markdown.tsx';
import styles from './Git.module.css';

export type AskEntry = { kind: 'thread' | 'comment' | 'review' | 'conflict'; id: string };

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
 * Ask the session and Send to fix for one entry, with the private conversation that
 * follows: the owner's messages and the session's answers, which reach the code host only
 * with Post. A conflict can only be sent to fix.
 */
export function AskSession({
  item,
  sessionId,
  entry,
  thread,
}: {
  item: HostItem;
  sessionId: string;
  entry: AskEntry;
  thread: Thread | undefined;
}) {
  const [mode, setMode] = useState<'ask' | 'fix' | null>(null);
  const [text, setText] = useState('');
  const send = useAction();
  const post = useAction();
  const firstYou = thread?.messages.findIndex((message) => message.author === 'you') ?? -1;
  const messages = firstYou < 0 ? [] : thread!.messages.slice(firstYou);
  const last = messages.at(-1);
  const waiting = last?.author === 'you' && !thread!.resolved;
  const canPost = entry.kind !== 'conflict';

  return (
    <>
      {messages.length > 0 && (
        <div className={styles.private} aria-label="With the session">
          <p className={styles.muted}>
            {thread!.fix
              ? 'Sent to fix. The answer is posted on ' + item.hostName + '.'
              : 'Only you see this.'}
          </p>
          {messages.map((message) => (
            <div key={message.id} className={styles.privateMessage}>
              <p className={styles.muted}>{message.authorName}</p>
              <Markdown text={message.body} />
              {message.author === 'agent' && canPost && !message.postedToHost && !thread!.fix && (
                <Button
                  size="sm"
                  disabled={post.busy}
                  onClick={() =>
                    void post.run(() => request('threads.postToHost', { messageId: message.id }))
                  }
                >
                  Post to {item.hostName}
                </Button>
              )}
              {message.author === 'agent' && message.postedToHost && (
                <p className={styles.muted}>Posted on {item.hostName}.</p>
              )}
            </div>
          ))}
          {waiting && (
            <p className={styles.muted} role="status">
              Waiting for the session to answer.
            </p>
          )}
          <ErrorText error={post.error} />
        </div>
      )}
      {mode === null ? (
        <div className={styles.entryActions}>
          {entry.kind !== 'conflict' && (
            <Button size="sm" variant="ghost" onClick={() => setMode('ask')}>
              Ask the session
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => setMode('fix')}>
            Send to fix
          </Button>
        </div>
      ) : (
        <form
          className={styles.editor}
          onSubmit={(event) => {
            event.preventDefault();
            void send
              .run(() =>
                request('git.ask', {
                  key: item.key,
                  sessionId,
                  entry,
                  body: text,
                  fix: mode === 'fix',
                }),
              )
              .then((sent) => {
                if (!sent) return;
                setText('');
                setMode(null);
              });
          }}
        >
          <textarea
            aria-label={mode === 'ask' ? 'Question for the session' : 'Note for the fix'}
            placeholder={mode === 'fix' ? 'Optional' : undefined}
            value={text}
            rows={3}
            autoFocus
            onChange={(event) => setText(event.target.value)}
          />
          <ErrorText error={send.error} />
          <div className={styles.editorButtons}>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={send.busy || (mode === 'ask' && !text.trim())}
            >
              {mode === 'ask' ? 'Ask' : 'Send to fix'}
            </Button>
            <Button size="sm" disabled={send.busy} onClick={() => setMode(null)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </>
  );
}
