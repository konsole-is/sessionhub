import { useState } from 'react';
import type { Message } from '@sessionhub/protocol';
import { useAction } from '../../api/useAction.ts';
import { ErrorText } from '../ErrorText.tsx';
import { clock } from '../format.ts';
import styles from './Chat.module.css';

interface MessageListProps {
  messages: Message[];
  /** Shown on the owner's unposted messages in a GitHub thread. */
  onPostToGithub?: (message: Message) => Promise<unknown>;
}

function PostButton({ message, onPost }: { message: Message; onPost: () => Promise<unknown> }) {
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
        Post to GitHub
      </button>
      <ErrorText error={action.error} />
    </>
  );
}

const senderClass = { you: styles.you, agent: styles.agent, github: styles.github } as const;

/** The messages of a thread. The owner's messages are indented and tinted, the agent's name is orange, reviewers are outlined. */
export function MessageList({ messages, onPostToGithub }: MessageListProps) {
  return (
    <ol className={styles.messages}>
      {messages.map((message) => (
        <li
          key={message.id}
          className={`${styles.message} ${senderClass[message.author]}`}
          data-author={message.author}
        >
          <div className={styles.meta}>
            <span className={styles.sender}>
              {message.author === 'you' ? 'You' : message.authorName}
            </span>
            <span>{clock(message.at)}</span>
            {message.fromTranscript && (
              <span title="Read from the session transcript">from transcript</span>
            )}
            {message.author !== 'github' && message.postedToGithub && <span>posted to GitHub</span>}
          </div>
          <div className={styles.body}>{message.body}</div>
          {onPostToGithub && message.author !== 'github' && !message.postedToGithub && (
            <PostButton message={message} onPost={() => onPostToGithub(message)} />
          )}
        </li>
      ))}
    </ol>
  );
}
