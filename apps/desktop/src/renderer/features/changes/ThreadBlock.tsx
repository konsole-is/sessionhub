import { createContext, use, useState, type ReactNode } from 'react';
import type { Thread } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { useKeyedAction, type KeyedAction } from '../../api/useAction.ts';
import { Badge } from '../../components/Badge.tsx';
import { Button } from '../../components/Button.tsx';
import { Composer } from '../../components/chat/Composer.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { Icon } from '../../components/Icon.tsx';
import { MessageList } from '../../components/chat/MessageList.tsx';
import { Markdown } from '../overview/Markdown.tsx';
import { ReplyStatus } from '../../components/chat/ReplyStatus.tsx';
import styles from './Changes.module.css';
import { ThreadLookContext, ViewerContext, waitingForSession } from './threads.ts';

const formatted = (body: string) => <Markdown breaks text={body} />;

const Drafts = createContext<{
  sends: KeyedAction;
  texts: Map<number, string>;
  update: (id: number, text: string, sent?: string) => void;
} | null>(null);

export function ReplyDrafts({ children }: { children: ReactNode }) {
  const sends = useKeyedAction();
  const [texts, setTexts] = useState(new Map<number, string>());
  const update = (id: number, text: string, sent?: string) => {
    setTexts((current) => {
      if (sent !== undefined && current.get(id) !== sent) return current;
      const next = new Map(current);
      if (text) next.set(id, text);
      else next.delete(id);
      return next;
    });
  };
  return <Drafts value={{ texts, update, sends }}>{children}</Drafts>;
}

export function rangeLabel(thread: Pick<Thread, 'fromLine' | 'toLine'>): string {
  if (thread.fromLine === null || thread.toLine === null) return 'Whole file';
  return thread.fromLine === thread.toLine
    ? `Line ${thread.toLine}`
    : `Lines ${thread.fromLine}-${thread.toLine}`;
}

function keepFocusOnMove(section: HTMLElement | null) {
  if (!section) return;
  return () => {
    if (!section.contains(document.activeElement)) return;
    const file = section.closest('article');
    queueMicrotask(() => {
      if (document.activeElement === document.body)
        file?.querySelector<HTMLElement>(`#${section.id}`)?.focus({ preventScroll: true });
    });
  };
}

/**
 * A comment thread as a chat with the session. A review thread of a code host works the
 * same way, and adds posting to the code host and resolving there.
 *
 * A resolved thread shows collapsed to its header and the start of its first message, and a
 * click on the header expands it. The thread collapses when it is resolved, and expands when
 * it is reopened or when the view moves the focus to it.
 */
export function ThreadBlock({
  thread,
  focused = false,
  canReply = true,
}: {
  thread: Thread;
  focused?: boolean;
  canReply?: boolean;
}) {
  const drafts = use(Drafts);
  const draft = drafts?.texts.get(thread.id) ?? '';
  const key = String(thread.id);
  const send = drafts?.sends.get(key);
  const host = thread.host;
  const viewer = use(ViewerContext) ?? thread.sessionId;
  const look = host ? null : use(ThreadLookContext);
  const resolutions = useKeyedAction();
  const resolve = resolutions.get(key);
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
      ref={focused ? keepFocusOnMove : undefined}
      id={`thread-${thread.id}`}
      aria-label={`${kind} · ${range}`}
      className={`${styles.thread} ${focused ? styles.focused : ''}`}
      data-collapsed={collapsed}
      data-comment-kind={look?.kind}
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
            void resolutions.run(key, () =>
              request('threads.resolve', {
                threadId: thread.id,
                resolved: !thread.resolved,
                ...(thread.askedAt === undefined ? {} : { askedAt: thread.askedAt }),
              }),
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
            {...(look ? { renderBody: formatted } : {})}
            messages={thread.messages}
            {...(host
              ? {
                  hostName: host.hostName,
                  onPostToHost: (message) =>
                    request('threads.postToHost', { messageId: message.id }),
                }
              : {})}
          />
          {waitingForSession(thread) && <ReplyStatus>Waiting for the session's reply</ReplyStatus>}
          {look?.footer(thread)}
          <ErrorText error={send?.error ?? null} />
          {canReply && (
            <Composer
              busy={send?.busy ?? false}
              {...(drafts
                ? { value: draft, onChange: (text: string) => drafts.update(thread.id, text) }
                : {})}
              placeholder={
                waitingForFirstReply
                  ? 'Ask the session about this review comment'
                  : 'Reply to the session'
              }
              allowEmpty={waitingForFirstReply}
              onSend={async (body) => {
                const submit = () =>
                  request('threads.reply', { threadId: thread.id, body, sessionId: viewer });
                if (!drafts) return submit();
                if (!(await drafts.sends.run(key, submit))) throw new Error();
                drafts.update(thread.id, '', draft);
              }}
            />
          )}
        </div>
      )}
    </section>
  );
}
