import { use } from 'react';
import type { Thread } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { Badge } from '../../components/Badge.tsx';
import { Button } from '../../components/Button.tsx';
import { Composer } from '../../components/chat/Composer.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { MessageList } from '../../components/chat/MessageList.tsx';
import styles from './Changes.module.css';
import { ViewerContext } from './threads.ts';

export function rangeLabel(thread: Pick<Thread, 'fromLine' | 'toLine'>): string {
  if (thread.fromLine === null || thread.toLine === null) return 'Whole file';
  return thread.fromLine === thread.toLine
    ? `Line ${thread.toLine}`
    : `Lines ${thread.fromLine}-${thread.toLine}`;
}

/**
 * A comment thread as a chat with the session. A GitHub review thread works the
 * same way, and adds posting to GitHub and resolving there.
 */
export function ThreadBlock({ thread, focused = false }: { thread: Thread; focused?: boolean }) {
  const github = thread.github;
  const viewer = use(ViewerContext) ?? thread.sessionId;
  const resolve = useAction();
  // A daemon older than firstReply does not send it.
  const firstReply =
    thread.firstReply ?? !thread.messages.some((message) => message.author === 'you');
  const waitingForFirstReply = github !== null && firstReply;
  // The owner's message reached the session, and its reply is still to come.
  const replyComing = !thread.resolved && thread.messages.at(-1)?.author === 'you';
  const resolveLabel = github
    ? thread.resolved
      ? 'Unresolve on GitHub'
      : 'Resolve on GitHub'
    : thread.resolved
      ? 'Reopen'
      : 'Resolve';

  return (
    <div
      id={`thread-${thread.id}`}
      className={`${styles.thread} ${focused ? styles.focused : ''}`}
      data-resolved={thread.resolved}
    >
      <div className={styles.threadHeader}>
        <span>{github ? 'GitHub review' : 'Comment'}</span>
        <span className={styles.muted}>· {rangeLabel(thread)}</span>
        {github?.outdated && <Badge>outdated</Badge>}
        {thread.resolved && <Badge tone="done">resolved</Badge>}
        <Button
          size="sm"
          variant="ghost"
          aria-disabled={resolve.busy}
          onClick={() =>
            void resolve.run(() =>
              request('threads.resolve', { threadId: thread.id, resolved: !thread.resolved }),
            )
          }
        >
          {resolveLabel}
        </Button>
      </div>
      <ErrorText error={resolve.error} />
      <MessageList
        messages={thread.messages}
        {...(github
          ? {
              onPostToGithub: (message) =>
                request('threads.postToGithub', { messageId: message.id }),
            }
          : {})}
      />
      {replyComing && (
        <p
          className={styles.replyComing}
          role="status"
          aria-label="Waiting for the session's reply"
        >
          <span className={styles.replyComingDot} aria-hidden="true" />
          Waiting for the session's reply
        </p>
      )}
      <Composer
        placeholder={
          waitingForFirstReply
            ? 'Ask the session about this review comment'
            : 'Reply to the session'
        }
        allowEmpty={waitingForFirstReply}
        onSend={(body) =>
          request('threads.reply', { threadId: thread.id, body, sessionId: viewer })
        }
      />
    </div>
  );
}
