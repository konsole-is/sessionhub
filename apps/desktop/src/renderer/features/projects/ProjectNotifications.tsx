import { useId, useLayoutEffect, useRef, useState } from 'react';
import { IconButton } from '../../components/Button.tsx';
import { Icon } from '../../components/Icon.tsx';
import type { DiscussionState } from './DecisionDiscussion.tsx';
import {
  decision,
  originalDecision,
  pastDecisions,
  type PastDecision,
} from './decisionImpactData.ts';
import styles from './ProjectNotifications.module.css';

type Destination = 'review' | 'previous' | PastDecision | number;
type Notice = {
  id: string;
  source: Destination;
  title: string;
  detail: string;
  time: string;
  kind: 'person' | 'agent' | 'decision';
  earlier?: boolean;
};

const history: Notice[] = [
  {
    id: 'proposal',
    source: 'review',
    title: 'Sam requested your review',
    detail: 'Decision 017 · ' + decision.title,
    time: '10:20',
    kind: 'decision',
  },
  ...pastDecisions.map((record, i): Notice => ({
    id: record.id,
    source: record,
    title: record.from + (i === 0 ? ' mentioned you' : ' replied'),
    detail: record.topic + ' · ' + record.message,
    time: ['09:41', 'Yesterday', 'Mon'][i]!,
    kind: record.from === 'Sam' ? 'person' : 'agent',
    earlier: i > 0,
  })),
  {
    id: 'previous',
    source: 'previous',
    title: 'Decision ' + originalDecision.id + ' was accepted',
    detail: originalDecision.title,
    time: 'Dec 9',
    kind: 'decision',
    earlier: true,
  },
];

function Bell() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5.5 10a6.5 6.5 0 0 1 13 0c0 3 1 5 2 6.5a1 1 0 0 1-.9 1.5H4.4a1 1 0 0 1-.9-1.5c1-1.5 2-3.5 2-6.5ZM10 21a3 3 0 0 0 4 0M12 2v1.5" />
    </svg>
  );
}

export function ProjectNotifications({
  thread,
  initiallyOpen,
  visit,
}: {
  thread: DiscussionState;
  initiallyOpen: boolean;
  visit: (source: Destination) => void;
}) {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [unreadOnly, filter] = useState(false);
  const [read, mark] = useState(() => new Set(history.filter((n) => n.earlier).map((n) => n.id)));
  const replies = thread.messages
    .flatMap((message, index): Notice[] =>
      message.from === 'You'
        ? []
        : [
            {
              id: 'reply-' + index,
              source: index,
              kind: message.from === 'Sam' ? 'person' : 'agent',
              title: message.from + ' replied in decision ' + decision.id,
              detail: message.text,
              time: message.time,
            },
          ],
    )
    .reverse();
  const items = [...replies, ...history];
  const unread = items.filter((n) => !read.has(n.id));
  const visible = unreadOnly ? unread : items;
  function setRead(key: string, next: boolean) {
    mark((previous) => {
      const copy = new Set(previous);
      if (next) copy.add(key);
      else copy.delete(key);
      return copy;
    });
  }
  useLayoutEffect(() => {
    if (initiallyOpen) panel.current?.showPopover();
  }, [initiallyOpen]);
  return (
    <>
      <button
        ref={trigger}
        popoverTarget={id}
        className={styles.bell}
        aria-label={'Notifications, ' + unread.length + ' unread'}
        title="Notifications"
        aria-haspopup="dialog"
      >
        <Bell />
        {unread.length > 0 && <span>{unread.length}</span>}
      </button>
      <div
        ref={panel}
        id={id}
        popover="auto"
        data-section="dialogs"
        role="dialog"
        aria-label="Notifications"
        className={styles.panel}
        onBeforeToggle={(e) => {
          if (e.newState === 'open' && trigger.current) {
            e.currentTarget.style.setProperty(
              '--top',
              trigger.current.getBoundingClientRect().bottom + 10 + 'px',
            );
          }
        }}
      >
        <div className={styles.head}>
          <strong>Notifications</strong>
          <button
            className={styles.mark}
            disabled={!unread.length}
            onClick={() => mark(new Set(items.map((n) => n.id)))}
          >
            Mark all as read
          </button>
          <IconButton
            label="Close notifications"
            onClick={() => {
              panel.current?.hidePopover();
              trigger.current?.focus();
            }}
          >
            <Icon name="close" />
          </IconButton>
        </div>
        <div className={styles.filters} aria-label="Notification filters">
          <button aria-pressed={!unreadOnly} onClick={() => filter(false)}>
            All
          </button>
          <button aria-pressed={unreadOnly} onClick={() => filter(true)}>
            Unread <span>{unread.length}</span>
          </button>
        </div>
        <div className={styles.list} key={String(unreadOnly)}>
          {!visible.length && (
            <div className={styles.empty}>
              <Icon name="check" /> You’re caught up.{' '}
              <button className={styles.mark} onClick={() => filter(false)}>
                View all
              </button>
            </div>
          )}
          {visible.map((n, i) => {
            const seen = read.has(n.id);
            const action = seen ? 'Mark as unread' : 'Mark as read';
            return (
              <div key={n.id}>
                {(!i || Boolean(visible[i - 1]?.earlier) !== Boolean(n.earlier)) && (
                  <div className={styles.date}>{n.earlier ? 'Earlier' : 'Today'}</div>
                )}
                <div className={styles.row} data-unread={!seen}>
                  <button
                    className={styles.item}
                    onClick={() => {
                      setRead(n.id, true);
                      panel.current?.hidePopover();
                      visit(n.source);
                    }}
                  >
                    <span className={styles.avatar} data-kind={n.kind} aria-hidden>
                      {n.kind === 'agent' ? (
                        '✦'
                      ) : n.kind === 'person' ? (
                        'S'
                      ) : (
                        <Icon name="document" />
                      )}
                    </span>
                    <span className={styles.body}>
                      <span className={styles.title}>{n.title}</span>
                      <span className={styles.detail}>{n.detail}</span>
                    </span>
                    <time>{n.time}</time>
                  </button>
                  <button
                    className={styles.dot}
                    title={action}
                    aria-label={action + ' · ' + n.title}
                    onClick={() => setRead(n.id, !seen)}
                  >
                    <span />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}
