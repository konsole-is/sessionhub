import { useRef, useState } from 'react';
import type { RestartStatus, Session } from '@sessionhub/protocol';
import { bridge } from '../../api/bridge.ts';
import { useRestartStatus } from '../../api/queries.ts';
import { Icon } from '../../components/Icon.tsx';
import { StateDot } from '../../components/StateDot.tsx';
import { statusText } from '../../components/sessionState.ts';
import { InstallNotice } from '../install/InstallNotice.tsx';
import { VersionNotice } from '../install/VersionNotice.tsx';
import type { GroupedSessions } from './grouping.ts';
import { useFocusZone } from '../../keys/FocusZones.tsx';
import { useShortcuts } from '../../keys/useShortcuts.ts';
import { sessionPlace } from './place.ts';
import styles from './Sidebar.module.css';

interface SidebarProps {
  grouped: GroupedSessions;
  selectedId: string | null;
  onSelect: (sessionId: string) => void;
  onOpenLauncher: () => void;
  onOpenRestart: () => void;
  onOpenSettings: () => void;
  width: number;
}

function meta(session: Session): string {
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
}: {
  session: Session;
  selected: boolean;
  onSelect: () => void;
  child?: boolean;
  /** Whether Tab reaches this row. One row of the list is reachable at a time. */
  tabStop: boolean;
  onFocus: () => void;
}) {
  return (
    <button
      type="button"
      className={`${styles.session} ${child ? styles.child : ''}`}
      aria-current={selected ? 'true' : undefined}
      tabIndex={tabStop ? 0 : -1}
      onClick={onSelect}
      onFocus={onFocus}
    >
      <StateDot state={session.state} />
      <span className={styles.text}>
        <span className={styles.title}>{session.title}</span>
        <span className={styles.meta}>{meta(session)}</span>
      </span>
    </button>
  );
}

/** Every session, the launcher, the floating panel and whether a restart is safe. */
export function Sidebar({
  grouped,
  selectedId,
  onSelect,
  onOpenLauncher,
  onOpenRestart,
  onOpenSettings,
  width,
}: SidebarProps) {
  const [showEnded, setShowEnded] = useState(false);
  const restart = useRestartStatus().data;
  const shortcuts = useShortcuts();
  // The zone holds the rows and the buttons below them, so the gear button ends the list.
  const zone = useRef<HTMLDivElement>(null);
  useFocusZone({ kind: 'sessions' }, zone);
  // The row that Tab reaches: the one that has the focus, else the selected one, else the first.
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const shown = [
    ...grouped.active.flatMap(({ session, children }) => [session, ...children]),
    ...(showEnded ? grouped.ended : []),
  ].map((session) => session.id);
  const tabStopId = [focusedId, selectedId].find((id) => id && shown.includes(id)) ?? shown[0];
  const row = (session: Session) => ({
    session,
    selected: session.id === selectedId,
    onSelect: () => onSelect(session.id),
    tabStop: session.id === tabStopId,
    onFocus: () => setFocusedId(session.id),
  });

  return (
    <nav className={styles.sidebar} style={{ width }} aria-label="Sessions">
      <div className={styles.brand}>
        <span className={styles.logo} aria-hidden="true" />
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
          {grouped.active.length === 0 && (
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
          {grouped.ended.length > 0 && (
            <>
              <button
                type="button"
                className={styles.section}
                aria-expanded={showEnded}
                onClick={() => setShowEnded(!showEnded)}
              >
                Ended <span className={styles.count}>{grouped.ended.length}</span>
              </button>
              {showEnded &&
                grouped.ended.map((session) => <SessionLink key={session.id} {...row(session)} />)}
            </>
          )}
        </div>
        <div className={styles.footer}>
          {restart && (
            <button
              type="button"
              className={styles.restart}
              data-safe={restart.safe}
              title="Whether a restart of the daemon or the computer cuts work off"
              onClick={onOpenRestart}
            >
              <Icon name="restart" />
              <span>
                {restart.needsReopen.length > 0
                  ? `${restart.needsReopen.length} to reopen after a restart`
                  : restart.safe
                    ? 'Safe to restart'
                    : `Not safe to restart: ${notSafeReason(restart)}`}
              </span>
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
    </nav>
  );
}

/** Why a restart now cuts work off, such as "1 mid-turn, 2 with commands running". */
function notSafeReason(restart: RestartStatus): string {
  const parts: string[] = [];
  if (restart.midTurn.length > 0) parts.push(`${restart.midTurn.length} mid-turn`);
  const background = restart.background?.length ?? 0;
  if (background > 0) parts.push(`${background} with commands running`);
  return parts.join(', ');
}
