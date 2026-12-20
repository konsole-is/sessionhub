import { use, useState } from 'react';
import type { Thread } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { Badge } from '../../components/Badge.tsx';
import { Button } from '../../components/Button.tsx';
import { Composer } from '../../components/chat/Composer.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { Icon } from '../../components/Icon.tsx';
import { MessageList } from '../../components/chat/MessageList.tsx';
import styles from './Changes.module.css';
import { ThreadLookContext, ViewerContext } from './threads.ts';

export function rangeLabel(thread: Pick<Thread, 'fromLine' | 'toLine'>): string {
  if (thread.fromLine === null || thread.toLine === null) return 'Whole file';
  return thread.fromLine === thread.toLine
    ? `Line ${thread.toLine}`
    : `Lines ${thread.fromLine}-${thread.toLine}`;
}

/**
 * A comment thread as a chat with the session. A review thread of a code host works the
 * same way, and adds posting to the code host and resolving there.
 *
 * A resolved thread shows collapsed to its header and the start of its first message, and a
 * click on the header expands it. The thread collapses when it is resolved, and expands when
 * it is reopened or when the view moves the focus to it.
 */
export function ThreadBlock({ thread, focused = false }: { thread: Thread; focused?: boolean }) {
  const host = thread.host;
  const viewer = use(ViewerContext) ?? thread.sessionId;
  const look = host ? null : use(ThreadLookContext);
  const resolve = useAction();
  const [expanded, setExpanded] = useState(!thread.resolved || focused);
  const [seen, setSeen] = useState({ resolved: thread.resolved, focused });
  if (seen.resolved !== thread.resolved || seen.focused !== focused) {
    setSeen({ resolved: thread.resolved, focused });
    if (seen.resolved !== thread.resolved) setExpanded(!thread.resolved);
    if (focused && !seen.focused) setExpanded(true);
  }
  const collapsed = thread.resolved && !expanded;
  // A daemon older than firstReply does not send it.
  const firstReply =
    thread.firstReply ?? !thread.messages.some((message) => message.author === 'you');
  const waitingForFirstReply = host !== null && firstReply;
  // The owner's message reached the session, and its reply is still to come.
  const replyComing = !thread.resolved && thread.messages.at(-1)?.author === 'you';
  const resolveLabel = host
    ? thread.resolved
      ? `Unresolve on ${host.hostName}`
      : `Resolve on ${host.hostName}`
    : thread.resolved
      ? 'Reopen'
      : 'Resolve';

  const kind = host ? `${host.hostName} review` : (look?.label ?? 'Comment');
  const range = rangeLabel(thread);
  const label = (
    <>
      <span className={styles.threadKind}>
        <Icon name={host ? 'file' : 'comment'} size={15} />
        {kind}
      </span>
      <span>· {range}</span>
      {host?.outdated && <Badge>outdated</Badge>}
      {thread.resolved && <Badge tone="done">resolved</Badge>}
      {collapsed && <span className={styles.threadExcerpt}>{thread.messages[0]?.body}</span>}
    </>
  );

  return (
    // In a view with parts, a thread is a part that takes the focus itself; Tab then goes into it.
    <section
      id={`thread-${thread.id}`}
      aria-label={`${kind} · ${range}`}
      className={`${styles.thread} ${focused ? styles.focused : ''}`}
      data-collapsed={collapsed}
      data-part
      data-part-self
      tabIndex={-1}
    >
      <div className={styles.threadHeader}>
        {thread.resolved ? (
          <button
            type="button"
            className={styles.threadToggle}
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {label}
            <Icon name={expanded ? 'up' : 'chevron'} size={14} />
          </button>
        ) : (
          label
        )}
        <Button
          size="sm"
          variant={thread.resolved ? 'ghost' : 'primary'}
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
      {!collapsed && (
        <div className={styles.threadDetail}>
          <MessageList
            messages={thread.messages}
            {...(host
              ? {
                  hostName: host.hostName,
                  onPostToHost: (message) =>
                    request('threads.postToHost', { messageId: message.id }),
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
          {look?.footer(thread)}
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
      )}
    </section>
  );
}
