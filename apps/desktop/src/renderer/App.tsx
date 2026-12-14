import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Session } from '@sessionhub/protocol';
import { bridge, request } from './api/bridge.ts';
import { useSessions } from './api/queries.ts';
import { useAction } from './api/useAction.ts';
import { useConnection } from './api/useConnection.ts';
import { IconButton } from './components/Button.tsx';
import { Icon } from './components/Icon.tsx';
import { Kbd } from './components/Kbd.tsx';
import { isLive } from './components/StateDot.tsx';
import type { ThreadFocus } from './features/changes/focus.ts';
import { Launcher } from './features/launcher/Launcher.tsx';
import { RestartDialog } from './features/restart/RestartDialog.tsx';
import { SessionView, type Tab } from './features/session/SessionView.tsx';
import { groupSessions, navigationOrder } from './features/sidebar/grouping.ts';
import { Sidebar } from './features/sidebar/Sidebar.tsx';
import { platform, shortcutLabels } from './platform.ts';
import { appShortcut, isTextField, stepSession } from './shortcuts.ts';
import styles from './App.module.css';

const LAST_SESSION = 'sessionhub.lastSession';
const noSessions: Session[] = [];

export function App() {
  const connection = useConnection();
  const { data: sessions = noSessions } = useSessions();
  const grouped = useMemo(() => groupSessions(sessions), [sessions]);
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    localStorage.getItem(LAST_SESSION),
  );
  const [tab, setTab] = useState<Tab>('terminal');
  const [launcherOpen, setLauncherOpen] = useState(false);
  const [restartOpen, setRestartOpen] = useState(false);
  // Kept with its session, so a request that a session did not use does not reach another one.
  const [focus, setFocus] = useState<{ sessionId: string; focus: ThreadFocus } | null>(null);
  const clearFocus = useCallback(() => setFocus(null), []);
  const shell = useAction();
  const runShell = shell.run;
  // The session of the last shell request, so its error does not follow the owner to another session.
  const [shellSession, setShellSession] = useState<string | null>(null);

  const selected =
    sessions.find((session) => session.id === selectedId) ?? grouped.active[0]?.session ?? null;
  const childCount = selected
    ? sessions.filter((session) => session.parentId === selected.id && session.state !== 'archived')
        .length
    : 0;

  const select = (sessionId: string) => {
    setSelectedId(sessionId);
    localStorage.setItem(LAST_SESSION, sessionId);
  };

  useEffect(() => bridge().onShowSession(select), []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // A dialog takes the keyboard while it is open.
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      const action = appShortcut(
        {
          key: event.key,
          code: event.code,
          ctrlKey: event.ctrlKey,
          shiftKey: event.shiftKey,
          altKey: event.altKey,
          metaKey: event.metaKey,
          isComposing: event.isComposing,
          inTextField: isTextField(event.target),
        },
        platform,
      );
      if (!action) return;
      event.preventDefault();
      event.stopPropagation();
      if (action.kind === 'launcher') setLauncherOpen(true);
      else if (action.kind === 'tab') setTab(action.tab);
      else if (action.kind === 'shell' && selected && !selected.outside && isLive(selected)) {
        const sessionId = selected.id;
        setShellSession(sessionId);
        setTab('terminal');
        void runShell(() => request('terminals.openShell', { sessionId }));
      } else if (action.kind === 'session') {
        const next = stepSession(navigationOrder(grouped), selected?.id ?? null, action.step);
        if (next) select(next);
      }
    };
    // The capture phase runs before the terminal sees the key.
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [grouped, selected, runShell]);

  return (
    <div className={styles.app}>
      {connection.state !== 'connected' && (
        <div className={styles.connection} role="status">
          {connection.state === 'connecting'
            ? 'Starting the sessionhub daemon'
            : 'The daemon stopped. Reconnecting'}
        </div>
      )}
      {shell.error && shellSession === selected?.id && (
        <div className={styles.actionError} role="alert">
          The shell did not open: {shell.error}
          <IconButton label="Dismiss" onClick={shell.dismiss}>
            <Icon name="close" size={12} />
          </IconButton>
        </div>
      )}
      <div className={styles.body}>
        <Sidebar
          grouped={grouped}
          selectedId={selected?.id ?? null}
          onSelect={select}
          onOpenLauncher={() => setLauncherOpen(true)}
          onOpenRestart={() => setRestartOpen(true)}
        />
        {selected ? (
          <SessionView
            key={selected.id}
            session={selected}
            childCount={childCount}
            tab={tab}
            onTab={setTab}
            focus={focus?.sessionId === selected.id ? focus.focus : null}
            onFocusHandled={clearFocus}
            onShowSession={select}
            onOpenThreads={(prUrl) => {
              setTab('changes');
              setFocus({ sessionId: selected.id, focus: { prUrl, nonce: Date.now() } });
            }}
            connectionEpoch={connection.epoch}
          />
        ) : (
          <div className={styles.empty}>
            <p>No session is open.</p>
            <p>
              Press{' '}
              {shortcutLabels()
                .launcher.split(' ')
                .map((key) => (
                  <Kbd key={key}>{key}</Kbd>
                ))}{' '}
              to open a repo and start an agent in it.
            </p>
          </div>
        )}
      </div>
      {launcherOpen && (
        <Launcher
          onClose={() => setLauncherOpen(false)}
          onStarted={(sessionId) => {
            setLauncherOpen(false);
            setTab('terminal');
            select(sessionId);
          }}
        />
      )}
      {restartOpen && <RestartDialog onClose={() => setRestartOpen(false)} />}
    </div>
  );
}
