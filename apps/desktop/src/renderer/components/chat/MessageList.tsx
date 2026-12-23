import { useState, type ReactNode } from 'react';
import type { Message } from '@sessionhub/protocol';
import { useAction } from '../../api/useAction.ts';
import { ErrorText } from '../ErrorText.tsx';
import { when } from '../format.ts';
import styles from './Chat.module.css';

interface MessageListProps {
  messages: Message[];
  /**
   * Posts an owner's message on the code host. Shown on the owner's unposted messages in a
   * review thread of a code host.
   */
  onPostToHost?: (message: Message) => Promise<unknown>;
  /** The name of the code host of the thread, such as "GitHub". */
  hostName?: string;
  /** Which messages offer Post. Without it, every message but the reviewer's does. */
  canPost?: (message: Message) => boolean;
  /** The id of the message that asks the owner a question that still waits. */
  waitingId?: number;
  /** How the text of a message shows. Without it, the text shows as it was written. */
  renderBody?: (body: string) => ReactNode;
}

function PostButton({
  message,
  hostName,
  onPost,
}: {
  message: Message;
  hostName: string;
  onPost: () => Promise<unknown>;
}) {
  const action = useAction();
  // The message as it was when its post succeeded. New data for it that is still unposted
  // enables the button again; data that is posted hides it.
  const [postedVersion, setPostedVersion] = useState<Pick<Message, 'id' | 'body'> | null>(null);
  const posted = postedVersion?.id === message.id && postedVersion.body === message.body;
  return (
    <>
      <button
        type="button"
        className={styles.post}
        aria-disabled={action.busy || posted}
        onClick={() => {
          if (!posted)
            void action
              .run(onPost)
              .then((ok) => ok && setPostedVersion({ id: message.id, body: message.body }));
        }}
      >
        Post to {hostName}
      </button>
      <ErrorText error={action.error} />
    </>
  );
}

const senderClass = { you: styles.you, agent: styles.agent, host: styles.host } as const;

/** The messages of a thread. The owner's messages are indented and tinted, the agent's name is orange, reviewers are outlined. */
export function MessageList({
  messages,
  onPostToHost,
  hostName = 'the code host',
  canPost = (message) => message.author !== 'host',
  waitingId,
  renderBody,
}: MessageListProps) {
  return (
    <ol className={styles.messages}>
      {messages.map((message) => (
        <li
          key={message.id}
          className={`${styles.message} ${senderClass[message.author]}`}
          data-author={message.author}
        >
          <div className={styles.meta}>
            <span className={styles.sender}>{message.authorName}</span>
            <span>{when(message.at)}</span>
            {message.id === waitingId && <span className={styles.waits}>Waits for you</span>}
            {message.fromTranscript && (
              <span title="Read from the session transcript">from transcript</span>
            )}
            {message.author !== 'host' && message.postedToHost && <span>posted to {hostName}</span>}
          </div>
          {renderBody ? (
            renderBody(message.body)
          ) : (
            <div className={styles.body}>{message.body}</div>
          )}
          {onPostToHost && canPost(message) && !message.postedToHost && (
            <PostButton
              message={message}
              hostName={hostName}
              onPost={() => onPostToHost(message)}
            />
          )}
        </li>
      ))}
    </ol>
  );
}
