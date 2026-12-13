import { useMemo } from 'react';
import type { Session } from '@sessionhub/protocol';
import { bridge } from '../../api/bridge.ts';
import { useSessions } from '../../api/queries.ts';
import { StateDot, stateLabel } from '../../components/StateDot.tsx';
import { groupSessions } from '../sidebar/grouping.ts';
import styles from './Panel.module.css';

const noSessions: Session[] = [];

/** The floating panel: the active sessions, the ones that need the owner first. A click shows one in the main window. */
export function Panel() {
  const { data: sessions = noSessions } = useSessions();
  const active = useMemo(
    () => groupSessions(sessions).active.flatMap((group) => [group.session, ...group.children]),
    [sessions],
  );
  const waiting = active.filter((session) => session.state === 'needs_you').length;

  return (
    <div className={styles.panel}>
      <header className={styles.header}>
        sessionhub{' '}
        <span className={styles.count}>
          {waiting > 0 ? `${waiting} need you` : 'nothing needs you'}
        </span>
      </header>
      <ul className={styles.list}>
        {active.map((session) => (
          <li key={session.id}>
            <button type="button" onClick={() => void bridge().showSession(session.id)}>
              <StateDot state={session.state} />
              <span className={styles.text}>
                <span className={styles.title}>{session.title}</span>
                <span className={styles.meta}>
                  {session.state === 'needs_you' && session.attention
                    ? session.attention
                    : stateLabel[session.state]}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
