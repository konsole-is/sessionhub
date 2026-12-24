import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { bridge } from '../../api/bridge.ts';
import { afterDialogs, dialogOpen } from '../../components/Dialog.tsx';
import { IconButton } from '../../components/Button.tsx';
import { Icon } from '../../components/Icon.tsx';
import { clock, when } from '../../components/format.ts';
import { ResolveQuestion } from '../git/ResolveQuestion.tsx';
import type { Notice } from '../../../shared/bridge.ts';
import styles from './Notifications.module.css';

function Bell() {
  return (
    <svg
      width="17"
      height="17"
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

export function Notifications({
  floating = false,
  onOpen,
}: {
  floating?: boolean;
  onOpen?: ((notice: Notice) => void) | undefined;
}) {
  const [items, setItems] = useState<Notice[]>([]);
  const [unreadOnly, filter] = useState(false);
  const [open, setOpen] = useState(false);
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let cancel: (() => void) | undefined;
    const showInbox = () => {
      if (!panel.current || panel.current.matches(':popover-open')) return;
      trigger.current?.focus();
      panel.current.showPopover();
    };
    const off = bridge().alerts.onInbox((items, show) => {
      setItems(items);
      if (show) {
        cancel?.();
        cancel = afterDialogs(showInbox, dialogOpen);
      }
    });
    return () => {
      off();
      cancel?.();
    };
  }, []);
  const unread = items.filter((n) => !n.read);
  const visible = unreadOnly ? unread : items;
  const focused = useRef<{ button: HTMLButtonElement; index: number } | null>(null);
  useLayoutEffect(() => {
    const last = focused.current;
    if (!open || !panel.current) {
      focused.current = null;
      return;
    }
    if (!last || (last.button.isConnected && !last.button.disabled)) return;
    focused.current = null;
    if (document.activeElement !== document.body && document.activeElement !== last.button) return;
    const toggles = panel.current.querySelectorAll<HTMLButtonElement>('[data-read-toggle]');
    const next = toggles[Math.min(last.index, toggles.length - 1)];
    (next ?? panel.current.querySelector<HTMLButtonElement>('[aria-pressed="true"]'))?.focus();
  });
  const today = new Date().setHours(0, 0, 0, 0);
  const setRead = (id: string, read: boolean) => bridge().alerts.mark([id], read);
  const bell = (
    <button
      ref={trigger}
      popoverTarget={floating ? undefined : id}
      onClick={floating ? () => bridge().alerts.showInbox() : undefined}
      className={styles.bell}
      aria-label={'Notifications, ' + unread.length + ' unread'}
      title="Notifications"
      aria-haspopup="dialog"
    >
      <Bell />
      {unread.length > 0 && <span>{unread.length}</span>}
    </button>
  );
  if (floating) return bell;
  return (
    <>
      {bell}
      <div
        ref={panel}
        id={id}
        popover="auto"
        data-section="dialogs"
        data-inbox-open={open || undefined}
        role="dialog"
        aria-label="Notifications"
        className={styles.panel}
        onFocusCapture={(event) => {
          const button = event.target;
          if (button instanceof HTMLButtonElement) {
            focused.current = { button, index: Number(button.dataset.readToggle ?? -1) };
          }
        }}
        onBeforeToggle={(e) => {
          setOpen(e.newState === 'open');
          if (e.newState === 'open' && trigger.current) {
            e.currentTarget.style.setProperty(
              '--top',
              trigger.current.getBoundingClientRect().bottom + 10 + 'px',
            );
          }
        }}
      >
        {open && (
          <>
            <div className={styles.head}>
              <strong>Notifications</strong>
              <button
                className={styles.mark}
                disabled={!unread.length}
                onClick={() =>
                  bridge().alerts.mark(
                    unread.map((n) => n.id),
                    true,
                  )
                }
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
              {!items.length && <div className={styles.empty}>No notifications yet.</div>}
              {!!items.length && !visible.length && (
                <div className={styles.empty}>
                  <Icon name="check" /> You’re caught up.{' '}
                  <button className={styles.mark} onClick={() => filter(false)}>
                    View all
                  </button>
                </div>
              )}
              {visible.map((n, i) => {
                const seen = n.read;
                const action = seen ? 'Mark as unread' : 'Mark as read';
                return (
                  <div key={n.id}>
                    {(!i || (visible[i - 1]!.at >= today && n.at < today)) && (
                      <div className={styles.date}>{n.at < today ? 'Earlier' : 'Today'}</div>
                    )}
                    <div className={styles.row} data-unread={!seen}>
                      <button
                        className={styles.item}
                        onClick={() => {
                          panel.current?.hidePopover();
                          onOpen?.(n);
                        }}
                      >
                        <span className={styles.avatar} aria-hidden>
                          <Icon name="document" />
                        </span>
                        <span className={styles.body}>
                          <span className={styles.title}>{n.title}</span>
                          <span className={styles.detail}>{n.body}</span>
                        </span>
                        <time title={when(n.at)}>
                          {n.at >= today
                            ? clock(n.at)
                            : new Date(n.at).toLocaleDateString(undefined, {
                                month: 'short',
                                day: 'numeric',
                              })}
                        </time>
                      </button>
                      <button
                        className={styles.dot}
                        data-read-toggle={i}
                        title={action}
                        aria-label={action + ' · ' + n.title}
                        onClick={() => setRead(n.id, !seen)}
                      >
                        <span />
                      </button>
                    </div>
                    {!seen &&
                      n.source.kind === 'git' &&
                      !n.source.entries &&
                      n.source.entry.askedAt !== undefined && (
                        <div className={styles.resolve}>
                          <ResolveQuestion itemKey={n.source.key} entry={n.source.entry} />
                        </div>
                      )}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </>
  );
}
