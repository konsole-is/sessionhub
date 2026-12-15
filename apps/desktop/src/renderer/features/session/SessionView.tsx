import { useId, useRef, useState, type Ref } from 'react';
import type { Session } from '@sessionhub/protocol';
import { ChangesView } from '../changes/ChangesView.tsx';
import type { ThreadFocus } from '../changes/focus.ts';
import { Overview } from '../overview/Overview.tsx';
import type { Placement } from '../terminal/placement.ts';
import { TerminalView } from '../terminal/TerminalView.tsx';
import { SessionHeader, type SessionActions, type ShellControl } from './SessionHeader.tsx';
import { focusFirstInOrder, focusMainScroller, useFocusZone } from '../../keys/FocusZones.tsx';
import { useShortcuts } from '../../keys/useShortcuts.ts';
import type { ShortcutId } from '../../keys/shortcuts-map.ts';
import styles from './Session.module.css';

export type Tab = 'terminal' | 'overview' | 'changes';

export const tabs: Array<{ id: Tab; label: string; shortcut: ShortcutId }> = [
  { id: 'terminal', label: 'Terminal', shortcut: 'tab1' },
  { id: 'overview', label: 'Overview', shortcut: 'tab2' },
  { id: 'changes', label: 'Changes', shortcut: 'tab3' },
];

interface SessionViewProps {
  session: Session;
  childCount: number;
  tab: Tab;
  onTab: (tab: Tab) => void;
  focus: ThreadFocus | null;
  onFocusHandled: () => void;
  onShowSession: (sessionId: string) => void;
  onOpenThreads: (prUrl: string) => void;
  connectionEpoch: number;
  shell: ShellControl;
  actions?: Ref<SessionActions>;
  onOpenSettings: () => void;
  /** Where the shells of the session show, kept while the view closes. */
  shellPlacement: Placement;
  onShellPlacement: (placement: Placement) => void;
}

/** One session: its header, and its terminal, overview and changes as tabs. */
export function SessionView({
  session,
  childCount,
  tab,
  onTab,
  focus,
  onFocusHandled,
  onShowSession,
  onOpenThreads,
  connectionEpoch,
  shell,
  actions,
  onOpenSettings,
  shellPlacement,
  onShellPlacement,
}: SessionViewProps) {
  const prefix = useId();
  const shortcuts = useShortcuts();
  const tabId = (id: Tab) => `${prefix}-tab-${id}`;
  const panelId = (id: Tab) => `${prefix}-panel-${id}`;
  // Changes loads on its first visit, then stays mounted like the terminal.
  const [changesOpened, setChangesOpened] = useState(tab === 'changes');
  if (tab === 'changes' && !changesOpened) setChangesOpened(true);

  // The tab that Tab reaches in the tab row: the one that has the focus, else the open tab.
  const [rovingTab, setRovingTab] = useState(tab);
  const [shownTab, setShownTab] = useState(tab);
  if (shownTab !== tab) {
    setShownTab(tab);
    setRovingTab(tab);
  }
  const tabRow = useRef<HTMLDivElement>(null);
  const openPanel = useRef<HTMLDivElement>(null);
  useFocusZone({ kind: 'tabs' }, tabRow);
  useFocusZone(
    { kind: 'panel' },
    openPanel,
    () => focusFirstInOrder(openPanel.current) || focusMainScroller(openPanel.current),
  );

  const panel = (id: Tab) => ({
    id: panelId(id),
    role: 'tabpanel',
    'aria-labelledby': tabId(id),
    className: styles.panel,
    hidden: tab !== id,
  });

  return (
    <main className={styles.view}>
      <SessionHeader
        session={session}
        childCount={childCount}
        shell={shell}
        actions={actions}
        onOpenSettings={onOpenSettings}
      />
      <div
        ref={tabRow}
        className={styles.tabs}
        aria-label="Session views"
        role="tablist"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setRovingTab(tab);
        }}
      >
        {tabs.map((item) => (
          <button
            key={item.id}
            id={tabId(item.id)}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            aria-controls={panelId(item.id)}
            tabIndex={rovingTab === item.id ? 0 : -1}
            title={shortcuts.label(item.shortcut) || undefined}
            onClick={() => onTab(item.id)}
            onFocus={() => setRovingTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div className={styles.content}>
        {/* The terminal stays mounted, so switching tabs keeps its screen and scroll position. */}
        <div {...panel('terminal')}>
          <TerminalView
            session={session}
            connectionEpoch={connectionEpoch}
            placement={shellPlacement}
            onPlacement={onShellPlacement}
          />
        </div>
        <div {...panel('overview')} ref={tab === 'overview' ? openPanel : undefined}>
          {tab === 'overview' && (
            <Overview
              sessionId={session.id}
              onShowSession={onShowSession}
              onOpenThreads={onOpenThreads}
            />
          )}
        </div>
        {/* Changes stays mounted too, so comment drafts, the selected file and the scroll position survive. */}
        <div {...panel('changes')} ref={tab === 'changes' ? openPanel : undefined}>
          {changesOpened && (
            <ChangesView
              sessionId={session.id}
              focus={focus}
              onFocusHandled={onFocusHandled}
              visible={tab === 'changes'}
            />
          )}
        </div>
      </div>
    </main>
  );
}
