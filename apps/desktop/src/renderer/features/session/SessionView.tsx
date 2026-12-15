import { useId, useState, type KeyboardEvent, type Ref } from 'react';
import type { Session } from '@sessionhub/protocol';
import { ChangesView } from '../changes/ChangesView.tsx';
import type { ThreadFocus } from '../changes/focus.ts';
import { Overview } from '../overview/Overview.tsx';
import { TerminalView } from '../terminal/TerminalView.tsx';
import { SessionHeader, type SessionActions, type ShellControl } from './SessionHeader.tsx';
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
}: SessionViewProps) {
  const prefix = useId();
  const shortcuts = useShortcuts();
  const tabId = (id: Tab) => `${prefix}-tab-${id}`;
  const panelId = (id: Tab) => `${prefix}-panel-${id}`;
  // Changes loads on its first visit, then stays mounted like the terminal.
  const [changesOpened, setChangesOpened] = useState(tab === 'changes');
  if (tab === 'changes' && !changesOpened) setChangesOpened(true);

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const index = tabs.findIndex((item) => item.id === tab);
    const next =
      event.key === 'ArrowRight'
        ? (index + 1) % tabs.length
        : event.key === 'ArrowLeft'
          ? (index + tabs.length - 1) % tabs.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? tabs.length - 1
              : null;
    if (next === null) return;
    event.preventDefault();
    const id = tabs[next]!.id;
    onTab(id);
    document.getElementById(tabId(id))?.focus();
  };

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
      <div className={styles.tabs} aria-label="Session views" role="tablist">
        {tabs.map((item) => (
          <button
            key={item.id}
            id={tabId(item.id)}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            aria-controls={panelId(item.id)}
            tabIndex={tab === item.id ? 0 : -1}
            title={shortcuts.label(item.shortcut) || undefined}
            onClick={() => onTab(item.id)}
            onKeyDown={onTabKeyDown}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div className={styles.content}>
        {/* The terminal stays mounted, so switching tabs keeps its screen and scroll position. */}
        <div {...panel('terminal')}>
          <TerminalView session={session} connectionEpoch={connectionEpoch} />
        </div>
        <div {...panel('overview')}>
          {tab === 'overview' && (
            <Overview
              sessionId={session.id}
              onShowSession={onShowSession}
              onOpenThreads={onOpenThreads}
            />
          )}
        </div>
        {/* Changes stays mounted too, so comment drafts, the selected file and the scroll position survive. */}
        <div {...panel('changes')}>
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
