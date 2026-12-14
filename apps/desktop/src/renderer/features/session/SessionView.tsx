import type { Session } from '@sessionhub/protocol';
import { ChangesView } from '../changes/ChangesView.tsx';
import type { ThreadFocus } from '../changes/focus.ts';
import { Overview } from '../overview/Overview.tsx';
import { TerminalView } from '../terminal/TerminalView.tsx';
import { SessionHeader } from './SessionHeader.tsx';
import { shortcutLabels } from '../../platform.ts';
import styles from './Session.module.css';

export type Tab = 'terminal' | 'overview' | 'changes';

export const tabs: Array<{ id: Tab; label: string; shortcut: string }> = [
  { id: 'terminal', label: 'Terminal', shortcut: shortcutLabels().tab(1) },
  { id: 'overview', label: 'Overview', shortcut: shortcutLabels().tab(2) },
  { id: 'changes', label: 'Changes', shortcut: shortcutLabels().tab(3) },
];

interface SessionViewProps {
  session: Session;
  childCount: number;
  tab: Tab;
  onTab: (tab: Tab) => void;
  focus: ThreadFocus | null;
  onShowSession: (sessionId: string) => void;
  onOpenThreads: (prUrl: string) => void;
  connectionEpoch: number;
}

/** One session: its header, and its terminal, overview and changes as tabs. */
export function SessionView({
  session,
  childCount,
  tab,
  onTab,
  focus,
  onShowSession,
  onOpenThreads,
  connectionEpoch,
}: SessionViewProps) {
  return (
    <main className={styles.view}>
      <SessionHeader session={session} childCount={childCount} />
      <nav className={styles.tabs} aria-label="Session views" role="tablist">
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            title={item.shortcut}
            onClick={() => onTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </nav>
      <div className={styles.content}>
        {/* The terminal stays mounted, so switching tabs keeps its screen and scroll position. */}
        <div className={styles.panel} hidden={tab !== 'terminal'}>
          <TerminalView session={session} connectionEpoch={connectionEpoch} />
        </div>
        {tab === 'overview' && (
          <div className={styles.panel}>
            <Overview
              sessionId={session.id}
              onShowSession={onShowSession}
              onOpenThreads={onOpenThreads}
            />
          </div>
        )}
        {tab === 'changes' && (
          <div className={styles.panel}>
            <ChangesView sessionId={session.id} focus={focus} />
          </div>
        )}
      </div>
    </main>
  );
}
