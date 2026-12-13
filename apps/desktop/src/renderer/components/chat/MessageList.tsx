import type { Message } from '@sessionhub/protocol';
import { clock } from '../format.ts';
import styles from './Chat.module.css';

interface MessageListProps {
  messages: Message[];
  /** Shown on the owner's unposted messages in a GitHub thread. */
  onPostToGithub?: (message: Message) => void;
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
            <button type="button" className={styles.post} onClick={() => onPostToGithub(message)}>
              Post to GitHub
            </button>
          )}
        </li>
      ))}
    </ol>
  );
}
