import { useEffect, useRef, useState } from 'react';
import type { Session } from '@sessionhub/protocol';
import { bridge, request } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { useRestartStatus } from '../../api/queries.ts';
import { restartLabel } from '../restart/label.ts';
import { ErrorText } from '../../components/ErrorText.tsx';
import { Icon } from '../../components/Icon.tsx';
import { StateDot } from '../../components/StateDot.tsx';
import { isDone, statusText } from '../../components/sessionState.ts';
import { InstallNotice } from '../install/InstallNotice.tsx';
import { VersionNotice } from '../install/VersionNotice.tsx';
import type { Start } from '../launcher/starts.ts';
import type { GroupedSessions } from './grouping.ts';
import { useFocusZone } from '../../keys/FocusZones.tsx';
import { useShortcuts } from '../../keys/useShortcuts.ts';
import { sessionPlace } from './place.ts';
import { ClearEndedDialog } from './ClearEndedDialog.tsx';
import { StartReview } from '../reviews/StartReview.tsx';
import logoUrl from '../../assets/logo.svg';
import styles from './Sidebar.module.css';

interface SidebarProps {
  grouped: GroupedSessions;
  /** The sessions that start and that the daemon did not store yet, shown first. */
  starts?: Start[];
  /** The selected session, or the key of the selected start. */
  selectedId: string | null;
  /** The session that Ctrl+Tab marked, which opens when Ctrl is released. */
  switchTargetId?: string | null;
  onSelect: (sessionId: string) => void;
  onOpenLauncher: () => void;
  onOpenRestart: () => void;
  onOpenSettings: () => void;
  width: number;
}

function title(session: Session): string {
  return session.review ? `#${session.review.number} ${session.review.title}` : session.title;
}

function meta(session: Session): string {
  if (session.review) return `${session.review.slug} · ${statusText(session)}`;
  const parts = [statusText(session), sessionPlace(session)];
  if (session.outside) parts.push('outside');
  if (session.needsReopen) parts.push('reopen');
  return parts.join(' · ');
}

function SessionLink({
  session,
  selected,
  onSelect,
  child = false,
  tabStop,
  onFocus,
  switchTarget = false,
}: {
  session: Session;
  selected: boolean;
  /** Whether Ctrl+Tab marked this row. */
  switchTarget?: boolean;
  onSelect: () => void;
  child?: boolean;
  /** Whether Tab reaches this row. One row of the list is reachable at a time. */
  tabStop: boolean;
  /** Called with the row when it gets the focus. */
  onFocus: (row: HTMLElement) => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (switchTarget) ref.current?.scrollIntoView?.({ block: 'nearest' });
  }, [switchTarget]);
  return (
    <button
      ref={ref}
      type="button"
      className={`${styles.session} ${child ? styles.child : ''}`}
      aria-current={selected ? 'true' : undefined}
      data-switch-target={switchTarget ? 'true' : undefined}
      data-session-id={session.id}
      tabIndex={tabStop ? 0 : -1}
      onClick={onSelect}
      onFocus={(event) => onFocus(event.currentTarget)}
    >
      <StateDot state={session.state} done={isDone(session)} />
      <span className={styles.text}>
        <span className={styles.title}>{title(session)}</span>
        <span className={styles.meta}>{meta(session)}</span>
      </span>
    </button>
  );
}

/**
 * A row with a button that shows on hover or focus: Stop in the Done group, Reopen in the
 * Ended group. Like the rows, the button is no tab stop: the arrow keys reach it, and Alt+S
 * stops or reopens the selected session.
 */
function ActionLink({
  action,
  onAct,
  ...props
}: Parameters<typeof SessionLink>[0] & {
  action: 'stop' | 'reopen';
  /** Called with the button when the owner clicks it. */
  onAct: (button: HTMLElement) => void;
}) {
  const act = useAction();
  const label = action === 'stop' ? 'Stop' : 'Reopen';
  return (
    <div className={styles.withAction}>
      <SessionLink {...props} />
      <button
        type="button"
        className={styles.rowAction}
        tabIndex={-1}
        aria-label={`${label} ${props.session.title}`}
        title={action === 'stop' ? 'Stop this session and move it to Ended' : 'Reopen this session'}
        aria-disabled={act.busy}
        onClick={(event) => {
          if (act.busy) return;
          onAct(event.currentTarget);
          const sessionId = props.session.id;
          void act.run(() =>
            action === 'stop'
              ? request('sessions.stop', { sessionId })
              : request('sessions.reopen', { sessionId }),
          );
        }}
      >
        {label}
      </button>
      <ErrorText error={act.error} />
    </div>
  );
}

/** A row for a session that starts, until the daemon stored it. */
function StartLink({
  start,
  selected,
  onSelect,
  tabStop,
  onFocus,
}: {
  start: Start;
  selected: boolean;
  onSelect: () => void;
  tabStop: boolean;
  onFocus: () => void;
}) {
  const failed = start.error !== null;
  return (
    <button
      type="button"
      className={styles.session}
      aria-current={selected ? 'true' : undefined}
      tabIndex={tabStop ? 0 : -1}
      onClick={onSelect}
      onFocus={onFocus}
    >
      <StateDot state={failed ? 'ended' : 'starting'} />
      <span className={styles.text}>
        <span className={styles.title}>{start.name}</span>
        <span className={styles.meta}>{failed ? 'Could not start' : 'Starting'}</span>
      </span>
    </button>
  );
}

/** Every session, the launcher, the floating panel and whether a restart is safe. */
export function Sidebar({
  grouped,
  starts = [],
  selectedId,
  switchTargetId = null,
  onSelect,
  onOpenLauncher,
  onOpenRestart,
  onOpenSettings,
  width,
}: SidebarProps) {
  const [showEnded, setShowEnded] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const clearDone = useAction();
  // The ended sessions that the dialog asked about, so a session that ends while it is open stays.
  const [clearing, setClearing] = useState<string[] | null>(null);
  const [startingReview, setStartingReview] = useState(false);
  const restart = useRestartStatus().data;
  const shortcuts = useShortcuts();
  // The zone holds the rows and the buttons below them, so the gear button ends the list.
  const zone = useRef<HTMLDivElement>(null);
  useFocusZone({ kind: 'sessions' }, zone);
  // A Clear or Reopen button that the list removes takes the focus with it. The focus then
  // goes to the control that this selector names, unless the owner moved it.
  const refocus = useRef<{ from: HTMLElement; selector: string } | null>(null);
  useEffect(() => {
    const pending = refocus.current;
    if (!pending || (pending.from.isConnected && document.activeElement === pending.from)) return;
    refocus.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    zone.current?.querySelector<HTMLElement>(pending.selector)?.focus();
  });
  // The row that Tab reaches: the one that has the focus, else the selected one, else the first.
  const [focusedId, setFocusedId] = useState<string | null>(null);
  // The last row that had the focus. When the list draws its session again, in another
  // group or under another parent, the focus follows it, or goes to the Done heading while
  // the session is in the folded Done group, so the arrow keys still work.
  const lastFocused = useRef<{ id: string; row: HTMLElement } | null>(null);
  useEffect(() => {
    const last = lastFocused.current;
    if (!last || last.row.isConnected) return;
    lastFocused.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    const moved = zone.current?.querySelector<HTMLElement>(
      `[data-session-id="${CSS.escape(last.id)}"]`,
    );
    if (moved) moved.focus();
    else if (grouped.done.some((session) => session.id === last.id))
      zone.current?.querySelector<HTMLElement>('[data-group="done"]')?.focus();
  });
  const shown = [
    ...starts.map((start) => start.key),
    ...[
      ...grouped.active.flatMap(({ session, children }) => [session, ...children]),
      ...(showDone ? grouped.done : []),
      ...(showEnded ? grouped.ended : []),
      ...grouped.reviews,
    ].map((session) => session.id),
  ];
  const tabStopId = [focusedId, selectedId].find((id) => id && shown.includes(id)) ?? shown[0];
  const row = (session: Session) => ({
    session,
    selected: session.id === selectedId,
    onSelect: () => onSelect(session.id),
    tabStop: session.id === tabStopId,
    onFocus: (element: HTMLElement) => {
      setFocusedId(session.id);
      lastFocused.current = { id: session.id, row: element };
    },
    switchTarget: session.id === switchTargetId,
  });

  return (
    <nav className={styles.sidebar} style={{ width }} aria-label="Sessions">
      <div className={styles.brand}>
        <img className={styles.logo} src={logoUrl} alt="" />
        sessionhub
        <button
          type="button"
          className={styles.panelButton}
          aria-label="Open the floating panel"
          title="Open the floating panel"
          onClick={() => void bridge().openPanel()}
        >
          <Icon name="panel" size={14} />
        </button>
      </div>
      <button type="button" className={styles.launch} onClick={onOpenLauncher}>
        <Icon name="search" size={15} />
        Open a repo
        {shortcuts.label('launcher') && (
          <span className={styles.shortcut}>{shortcuts.label('launcher')}</span>
        )}
      </button>
      <InstallNotice />
      <VersionNotice />
      <div ref={zone} className={styles.zone}>
        <div
          className={styles.list}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setFocusedId(null);
          }}
        >
          <div className={styles.section}>Active</div>
          {starts.map((start) => (
            <StartLink
              key={start.key}
              start={start}
              selected={start.key === selectedId}
              onSelect={() => onSelect(start.key)}
              tabStop={start.key === tabStopId}
              onFocus={() => setFocusedId(start.key)}
            />
          ))}
          {grouped.active.length === 0 && starts.length === 0 && (
            <p className={styles.empty}>No sessions. Open a repo to start one.</p>
          )}
          {grouped.active.map(({ session, children }) => (
            <div key={session.id}>
              <SessionLink {...row(session)} />
              {children.map((child) => (
                <SessionLink key={child.id} child {...row(child)} />
              ))}
            </div>
          ))}
          {grouped.done.length > 0 && (
            <>
              <div className={styles.sectionRow}>
                <button
                  type="button"
                  className={styles.section}
                  data-group="done"
                  aria-expanded={showDone}
                  onClick={() => setShowDone(!showDone)}
                >
                  Done <span className={styles.count}>{grouped.done.length}</span>
                </button>
                <button
                  type="button"
                  className={styles.clear}
                  aria-label="Clear the done sessions"
                  title="Stop every done session and move it to Ended"
                  aria-disabled={clearDone.busy}
                  onClick={(event) => {
                    if (clearDone.busy) return;
                    refocus.current = {
                      from: event.currentTarget,
                      selector: '[data-group="ended"]',
                    };
                    void clearDone.run(() =>
                      request('sessions.clearDone', {
                        sessionIds: grouped.done.map((session) => session.id),
                      }),
                    );
                  }}
                >
                  Clear
                </button>
              </div>
              <ErrorText error={clearDone.error} />
              {showDone &&
                grouped.done.map((session) =>
                  // sessionhub cannot stop a session that started in a terminal outside it.
                  session.outside && session.state !== 'ended' ? (
                    <SessionLink key={session.id} {...row(session)} />
                  ) : (
                    <ActionLink
                      key={session.id}
                      {...row(session)}
                      action="stop"
                      onAct={(from) => {
                        refocus.current = { from, selector: '[data-group="ended"]' };
                      }}
                    />
                  ),
                )}
            </>
          )}
          {grouped.ended.length > 0 && (
            <>
              <div className={styles.sectionRow}>
                <button
                  type="button"
                  className={styles.section}
                  data-group="ended"
                  aria-expanded={showEnded}
                  onClick={() => setShowEnded(!showEnded)}
                >
                  Ended <span className={styles.count}>{grouped.ended.length}</span>
                </button>
                <button
                  type="button"
                  className={styles.clear}
                  aria-label="Clear the ended sessions"
                  title="Archive every ended session"
                  onClick={() => setClearing(grouped.ended.map((session) => session.id))}
                >
                  Clear
                </button>
              </div>
              {showEnded &&
                grouped.ended.map((session) => (
                  <ActionLink
                    key={session.id}
                    {...row(session)}
                    action="reopen"
                    onAct={(from) => {
                      refocus.current = {
                        from,
                        selector: `[data-session-id="${CSS.escape(session.id)}"]`,
                      };
                    }}
                  />
                ))}
            </>
          )}
          <div className={styles.reviewsHeader}>
            <div className={styles.section}>Reviews</div>
            <button
              type="button"
              className={styles.add}
              aria-label="Start a review"
              title="Start a review"
              onClick={() => setStartingReview(true)}
            >
              <Icon name="plus" size={12} />
            </button>
          </div>
          <ul className={styles.reviews} aria-label="Reviews">
            {grouped.reviews.map((session) => (
              <li key={session.id}>
                <SessionLink {...row(session)} />
              </li>
            ))}
          </ul>
        </div>
        <div className={styles.footer}>
          {restart && (
            <button
              type="button"
              className={styles.restart}
              data-safe={restart.safe}
              title="Whether a restart of the daemon cuts work off. Closing the app is always safe."
              onClick={onOpenRestart}
            >
              <Icon name="restart" />
              <span>{restartLabel(restart)}</span>
            </button>
          )}
          <button
            type="button"
            className={styles.gear}
            aria-label="Settings"
            title={
              shortcuts.label('settings') ? `Settings (${shortcuts.label('settings')})` : 'Settings'
            }
            onClick={onOpenSettings}
          >
            <Icon name="gear" />
          </button>
        </div>
      </div>
      {clearing && <ClearEndedDialog sessionIds={clearing} onClose={() => setClearing(null)} />}
      {startingReview && (
        <StartReview
          onClose={() => setStartingReview(false)}
          onStarted={(session) => onSelect(session.id)}
        />
      )}
    </nav>
  );
}
