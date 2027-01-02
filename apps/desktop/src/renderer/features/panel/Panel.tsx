import { useMemo } from 'react';
import type { Session } from '@sessionhub/protocol';
import { bridge } from '../../api/bridge.ts';
import { useSessions } from '../../api/queries.ts';
import { Icon } from '../../components/Icon.tsx';
import { StateDot } from '../../components/StateDot.tsx';
import { dotState, hasPrompt, isDone, isLive, statusText } from '../../components/sessionState.ts';
import { awaitsClear, groupSessions } from '../sidebar/grouping.ts';
import { Notifications } from '../alerts/Notifications.tsx';
import styles from './Panel.module.css';

const noSessions: Session[] = [];

/**
 * The floating panel: the active sessions without their done children, then the live review
 * sessions. A click shows one in the main window.
 */
export function Panel() {
  const { data: sessions = noSessions } = useSessions();
  const active = useMemo(() => {
    const grouped = groupSessions(sessions);
    return [
      ...grouped.active.flatMap((group) => [
        group.session,
        ...group.children.filter((child) => !awaitsClear(child)),
      ]),
      ...grouped.reviews.active,
      ...grouped.reviews.done.filter(isLive),
    ];
  }, [sessions]);
  const waiting = active.filter(hasPrompt).length;

  return (
    <div data-section="floating-panel" className={styles.panel}>
      <header className={styles.header} data-waiting={waiting > 0}>
        <span className={styles.grip}>
          <Icon name="grip" size={14} />
        </span>
        <span className={styles.name}>sessionhub</span>
        <span className={styles.count}>
          {waiting > 0 ? `${waiting} need you` : 'nothing needs you'}
        </span>
        <Notifications floating />
        <span className={styles.buttons}>
          <button
            type="button"
            aria-label="Hide the panel"
            title="Hide the panel"
            onClick={() => void bridge().appWindow.minimize()}
          >
            <Icon name="minimize" size={14} />
          </button>
          <button
            type="button"
            aria-label="Open the main window"
            title="Open the main window"
            onClick={() => void bridge().openMain()}
          >
            <Icon name="expand" size={14} />
          </button>
        </span>
      </header>
      <ul className={styles.list}>
        {active.map((session) => (
          <li key={session.id}>
            <button type="button" onClick={() => void bridge().showSession(session.id)}>
              <StateDot state={dotState(session)} done={isDone(session) && !hasPrompt(session)} />
              <span className={styles.text}>
                <span className={styles.title}>{session.title}</span>
                <span className={styles.meta}>{statusText(session)}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
