import { useEffect, useState, type ReactNode } from 'react';
import { bridge } from '../../api/bridge.ts';
import { Icon } from '../../components/Icon.tsx';
import { platform, type Platform } from '../../platform.ts';
import styles from './TitleBar.module.css';

/** Whether the window of this page is maximized. It starts false until the main process answers. */
export function useMaximized(): boolean {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => bridge().appWindow.onMaximized(setMaximized), []);
  return maximized;
}

/**
 * The title bar of the main window, which drags the window. On Linux and Windows it has
 * the minimize, maximize and close buttons. On macOS the system draws its traffic lights
 * at its left end, and the bar omits window controls.
 */
export function TitleBar({ on = platform, children }: { children?: ReactNode; on?: Platform }) {
  return (
    <header className={on === 'mac' ? `${styles.bar} ${styles.mac}` : styles.bar}>
      <span className={styles.name}>sessionhub</span>
      {children}
      {on !== 'mac' && <WindowButtons />}
    </header>
  );
}

function WindowButtons() {
  const maximized = useMaximized();
  const appWindow = bridge().appWindow;
  return (
    <span className={styles.buttons}>
      <button
        type="button"
        className={styles.button}
        aria-label="Minimize"
        title="Minimize"
        onClick={() => void appWindow.minimize()}
      >
        <Icon name="minimize" size={14} />
      </button>
      <button
        type="button"
        className={styles.button}
        aria-label={maximized ? 'Restore' : 'Maximize'}
        title={maximized ? 'Restore' : 'Maximize'}
        onClick={() => void appWindow.toggleMaximize()}
      >
        <Icon name={maximized ? 'restore' : 'maximize'} size={14} />
      </button>
      <button
        type="button"
        className={`${styles.button} ${styles.close}`}
        aria-label="Close"
        title="Close"
        onClick={() => void appWindow.close()}
      >
        <Icon name="close" size={14} />
      </button>
    </span>
  );
}
