import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Session } from '@sessionhub/protocol';
import { bridge, request } from './api/bridge.ts';
import { useSessions } from './api/queries.ts';
import { useKeyedAction } from './api/useAction.ts';
import { useConnection } from './api/useConnection.ts';
import { Button } from './components/Button.tsx';
import { Kbd } from './components/Kbd.tsx';
import { isLive } from './components/sessionState.ts';
import type { ThreadFocus } from './features/changes/focus.ts';
import { TitleBar } from './features/frame/TitleBar.tsx';
import { Launcher } from './features/launcher/Launcher.tsx';
import { RestartDialog } from './features/restart/RestartDialog.tsx';
import type { SessionActions } from './features/session/SessionHeader.tsx';
import { SessionView, type Tab } from './features/session/SessionView.tsx';
import { groupSessions, navigationOrder } from './features/sidebar/grouping.ts';
import { Sidebar } from './features/sidebar/Sidebar.tsx';
import { SidebarResizer, useSidebarWidth } from './features/sidebar/SidebarResizer.tsx';
import { keyParts } from './keys/shortcuts-map.ts';
import { useShortcuts } from './keys/useShortcuts.ts';
import { platform } from './platform.ts';
import { appShortcut, isTextField, stepSession } from './shortcuts.ts';
import styles from './App.module.css';

const LAST_SESSION = 'sessionhub.lastSession';
const noSessions: Session[] = [];

/** Closes the shell whose pane holds the focus, through its Close button, so a failure shows there. */
function closeFocusedShell() {
  document.activeElement
    ?.closest('[data-shell]')
    ?.querySelector<HTMLButtonElement>('[data-close-shell]')
    ?.click();
}

export function App() {
  const connection = useConnection();
  const { data: sessions = noSessions } = useSessions();
  const grouped = useMemo(() => groupSessions(sessions), [sessions]);
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    localStorage.getItem(LAST_SESSION),
  );
  const [tab, setTab] = useState<Tab>('terminal');
  const [view, setView] = useState<'session' | 'settings'>('session');
  const sessionActions = useRef<SessionActions>(null);
  const [launcherOpen, setLauncherOpen] = useState(false);
  const [restartOpen, setRestartOpen] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useSidebarWidth();
  // Kept with its session, so a request that a session did not use does not reach another one.
  const [focus, setFocus] = useState<{ sessionId: string; focus: ThreadFocus } | null>(null);
  const clearFocus = useCallback(() => setFocus(null), []);
  const shortcuts = useShortcuts();
  const shortcutMap = shortcuts.map;
  const shell = useKeyedAction();
  const runShell = shell.run;
  const openShell = useCallback(
    (sessionId: string) =>
      void runShell(sessionId, () => {
        setTab('terminal');
        return request('terminals.openShell', { sessionId });
      }),
    [runShell],
  );

  const selected =
    sessions.find((session) => session.id === selectedId) ?? grouped.active[0]?.session ?? null;
  const childCount = selected
    ? sessions.filter((session) => session.parentId === selected.id && session.state !== 'archived')
        .length
    : 0;

  const select = (sessionId: string) => {
    setView('session');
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
        shortcutMap,
      );
      if (!action) return;
      event.preventDefault();
      event.stopPropagation();
      const header = sessionActions.current;
      header?.closeMenu();
      if (action === 'launcher') setLauncherOpen(true);
      else if (action === 'settings') setView('settings');
      else if (action === 'prevSession' || action === 'nextSession') {
        const step = action === 'nextSession' ? 1 : -1;
        const next = stepSession(navigationOrder(grouped), selected?.id ?? null, step);
        if (next) select(next);
      }
      // The other actions act on the session view, which Settings hides.
      if (view !== 'session') return;
      const hosted = selected && !selected.outside && isLive(selected);
      if (action === 'tab1') setTab('terminal');
      else if (action === 'tab2') setTab('overview');
      else if (action === 'tab3') setTab('changes');
      else if (action === 'shell' && hosted) openShell(selected.id);
      else if (action === 'closeShell') closeFocusedShell();
      else if (action === 'editor') header?.openEditor();
      else if (action === 'external') header?.openExternal();
      else if (action === 'rename') header?.startRename();
      else if (action === 'archive') header?.askArchive();
    };
    // The capture phase runs before the terminal sees the key.
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [grouped, selected, openShell, shortcutMap, view]);

  const settingsHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (view === 'settings') settingsHeading.current?.focus();
  }, [view]);
  const launcherKeys = keyParts(shortcutMap.get('launcher')?.text ?? '', platform);

  return (
    <div className={styles.app}>
      <TitleBar />
      {connection.state !== 'connected' && (
        <div className={styles.connection} role="status">
          {connection.state === 'connecting'
            ? 'Starting the sessionhub daemon'
            : 'The daemon stopped. Reconnecting'}
        </div>
      )}
      <div className={styles.body}>
        <Sidebar
          grouped={grouped}
          selectedId={selected?.id ?? null}
          onSelect={select}
          onOpenLauncher={() => setLauncherOpen(true)}
          onOpenRestart={() => setRestartOpen(true)}
          width={sidebarWidth}
        />
        <SidebarResizer width={sidebarWidth} onWidth={setSidebarWidth} />
        {view === 'settings' ? (
          <main className={styles.settings}>
            <h1 ref={settingsHeading} tabIndex={-1}>
              Settings
            </h1>
            <p>
              The Settings page is not built yet. To change the configuration, edit config.json.
            </p>
            <Button onClick={() => setView('session')}>
              {selected ? 'Back to the session' : 'Back'}
            </Button>
          </main>
        ) : selected ? (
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
            shell={{ ...shell.get(selected.id), open: () => openShell(selected.id) }}
            actions={sessionActions}
            onOpenSettings={() => setView('settings')}
          />
        ) : (
          <div className={styles.empty}>
            <p>No session is open.</p>
            {launcherKeys.length > 0 ? (
              <p>
                Press{' '}
                {launcherKeys.map((key) => (
                  <Kbd key={key}>{key}</Kbd>
                ))}{' '}
                to open a repo and start an agent in it.
              </p>
            ) : (
              <p>Click Open a repo in the sidebar to start an agent in a repo.</p>
            )}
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
