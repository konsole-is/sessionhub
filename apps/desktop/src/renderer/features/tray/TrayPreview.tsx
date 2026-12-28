import { useState } from 'react';
import type { Session } from '@sessionhub/protocol';
import { trayView, type TrayView } from '../../../shared/tray-view.ts';
import calm from '../../../main/tray/icons/calm.png';
import calmOneColor from '../../../main/tray/icons/calm-one-color.png';
import needsYou from '../../../main/tray/icons/needs-you.png';
import needsYouOneColor from '../../../main/tray/icons/needs-you-one-color.png';
import { endLabel } from '../../components/sessionState.ts';
import { StateDot } from '../../components/StateDot.tsx';
import styles from './TrayPreview.module.css';

export type Desktop = 'ubuntu' | 'macos' | 'windows';

function TrayMenu({ view, onPick }: { view: TrayView; onPick: (what: string) => void }) {
  const item = (label: string, picked: string) => (
    <li>
      <button type="button" onClick={() => onPick(picked)}>
        {label}
      </button>
    </li>
  );
  return (
    <ul className={styles.menu}>
      <li className={styles.info}>{view.summary}</li>
      {view.rows.map((session) => (
        <li key={session.id}>
          <button type="button" onClick={() => onPick(`The window opens at “${session.title}”.`)}>
            <StateDot state={session.state} done={Boolean(session.ended)} />
            {session.title}
            {session.ended && ` · ${endLabel[session.ended]}`}
          </button>
        </li>
      ))}
      {view.more > 0 && item(`${view.more} more…`, 'The window opens.')}
      <li className={styles.line} />
      {item('Open sessionhub', 'The window opens.')}
      {item('Show floating panel', 'The floating panel opens.')}
      <li className={styles.line} />
      {item('Quit (agents keep working)', 'sessionhub ends. The agents keep working.')}
    </ul>
  );
}

/**
 * A drawing of the bar of a desktop, with the pictures and the content of the real tray icon. The
 * system draws the real menu, so it looks different. A click opens the menu.
 */
export function TrayPreview({
  desktop,
  light = false,
  sessions,
}: {
  desktop: Desktop;
  light?: boolean;
  sessions: Session[];
}) {
  const [open, setOpen] = useState(true);
  const [said, setSaid] = useState('');
  const view = trayView(sessions);
  const oneColor = view.waiting > 0 ? needsYouOneColor : calmOneColor;
  const color = view.waiting > 0 ? needsYou : calm;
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
              aria-label={`sessionhub: ${view.summary}`}
              title={`sessionhub: ${view.summary}`}
              onClick={() => setOpen(!open)}
            >
              <img src={desktop === 'macos' ? oneColor : color} alt="" />
              {desktop === 'macos' && view.waiting > 0 && view.waiting}
            </button>
            {open && (
              <TrayMenu
                view={view}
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
