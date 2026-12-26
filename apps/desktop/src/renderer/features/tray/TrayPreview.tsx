import { useState } from 'react';
import type { Session } from '@sessionhub/protocol';
import { StateDot } from '../../components/StateDot.tsx';
import { menuBarIcon, svgUrl, trayIcon, type TrayLook } from './tray-icon.ts';
import styles from './TrayPreview.module.css';

export type Desktop = 'ubuntu' | 'macos' | 'windows';
type Row = Pick<Session, 'id' | 'title' | 'state'>;

const count = (sessions: Row[], ...states: Row['state'][]) =>
  sessions.filter(({ state }) => states.includes(state)).length;

function summary(sessions: Row[]): string {
  const waiting = count(sessions, 'needs_you');
  const working = count(sessions, 'working', 'starting');
  const parts = [
    waiting > 0 && `${waiting} need${waiting === 1 ? 's' : ''} you`,
    working > 0 && `${working} working`,
  ].filter(Boolean);
  return parts.join(', ') || 'No agent is working';
}

function TrayMenu({ sessions, onPick }: { sessions: Row[]; onPick: (what: string) => void }) {
  const order: Row['state'][] = ['needs_you', 'working', 'starting', 'waiting', 'idle'];
  const rows = [...sessions].sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state));
  const shown = rows.slice(0, 8);
  const item = (label: string, picked = label) => (
    <li>
      <button type="button" onClick={() => onPick(picked)}>
        {label}
      </button>
    </li>
  );
  return (
    <ul className={styles.menu}>
      <li className={styles.info}>{summary(sessions)}</li>
      {shown.map((session) => (
        <li key={session.id}>
          <button type="button" onClick={() => onPick(`The window opens at “${session.title}”.`)}>
            <StateDot state={session.state} />
            {session.title}
          </button>
        </li>
      ))}
      {rows.length > shown.length &&
        item(`${rows.length - shown.length} more…`, 'The window opens.')}
      <li className={styles.line} />
      {item('Open sessionhub', 'The window opens.')}
      {item('Show floating panel', 'The floating panel opens.')}
      <li className={styles.line} />
      {item('Quit (agents keep working)', 'sessionhub ends. The agents keep working.')}
    </ul>
  );
}

/** The bar of a desktop with the tray icon at its real size. A click opens the menu. */
export function TrayPreview({
  desktop,
  light = false,
  look = 'eyes',
  sessions,
  startOpen = true,
}: {
  desktop: Desktop;
  light?: boolean;
  look?: TrayLook;
  sessions: Row[];
  startOpen?: boolean;
}) {
  const [open, setOpen] = useState(startOpen);
  const [said, setSaid] = useState('');
  const waiting = count(sessions, 'needs_you');
  const icon =
    desktop === 'macos'
      ? menuBarIcon(waiting, light ? '#1d1d1f' : '#ffffff')
      : trayIcon(look, waiting);
  return (
    <div className={`${styles.desktop} ${styles[desktop]} ${light ? styles.light : ''}`}>
      <div className={styles.bar}>
        <span className={styles.start}>
          {desktop === 'macos' ? 'Finder   File   Edit   View' : desktop === 'ubuntu' ? '●  ○' : ''}
        </span>
        <span className={styles.end}>
          <span className={styles.anchor}>
            <button
              type="button"
              className={styles.icon}
              aria-expanded={open}
              aria-label={`sessionhub: ${summary(sessions)}`}
              title={`sessionhub: ${summary(sessions)}`}
              onClick={() => setOpen(!open)}
            >
              <img src={svgUrl(icon)} alt="" />
              {desktop === 'macos' && waiting > 0 && waiting}
            </button>
            {open && (
              <TrayMenu
                sessions={sessions}
                onPick={(what) => {
                  setSaid(what);
                  setOpen(false);
                }}
              />
            )}
          </span>
          <span>{desktop === 'macos' ? '100%' : 'EN'}</span>
          <span>{desktop === 'macos' ? 'Sat 26 Dec  14:05' : '14:05'}</span>
        </span>
      </div>
      <p className={styles.said} aria-live="polite">
        {said || 'Click the octopus to open or close its menu.'}
      </p>
    </div>
  );
}
