import { useEffect, useState } from 'react';
import type { DaemonInfo } from '../../../shared/bridge.ts';
import { bridge } from '../../api/bridge.ts';
import { useRestartStatus } from '../../api/queries.ts';
import { useConnection } from '../../api/useConnection.ts';
import { Button } from '../../components/Button.tsx';
import styles from './InstallNotice.module.css';

/**
 * Tells the owner to restart a daemon whose version differs from the app's, after each connect:
 * with a button that calls `onOpenRestart` when the daemon reports its restart status, else with
 * the command.
 */
export function VersionNotice({ onOpenRestart }: { onOpenRestart?: () => void }) {
  const { state, epoch } = useConnection();
  const restart = useRestartStatus().data;
  const [info, setInfo] = useState<DaemonInfo | null>(null);
  useEffect(() => {
    if (state !== 'connected') return;
    let live = true;
    void bridge()
      .daemonInfo()
      .then((next) => live && setInfo(next));
    return () => {
      live = false;
    };
  }, [state, epoch]);
  if (!info?.daemon || info.daemon === info.app) return null;
  const versions = `The daemon runs sessionhub ${info.daemon}, and the app is ${info.app}.`;
  if (restart && onOpenRestart)
    return (
      <div className={`${styles.notice} ${styles.row}`} role="status">
        {versions} A restart starts the daemon of the app.
        <Button size="sm" onClick={onOpenRestart}>
          Restart daemon
        </Button>
      </div>
    );

  return (
    <div className={styles.notice} role="status">
      {versions} Run <code>sessionhub daemon stop</code> to start the daemon of the app. Its
      sessions stop with it.
    </div>
  );
}
