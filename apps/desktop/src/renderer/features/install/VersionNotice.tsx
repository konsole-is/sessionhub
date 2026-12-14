import { useEffect, useState } from 'react';
import type { DaemonInfo } from '../../../shared/bridge.ts';
import { bridge } from '../../api/bridge.ts';
import { useConnection } from '../../api/useConnection.ts';
import styles from './InstallNotice.module.css';

/** Tells the owner to stop a daemon whose version differs from the app's, after each connect. */
export function VersionNotice() {
  const { state, epoch } = useConnection();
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

  return (
    <div className={styles.notice} role="status">
      The daemon runs sessionhub {info.daemon}, and the app is {info.app}. Run{' '}
      <code>sessionhub daemon stop</code> to start the daemon of the app. Its sessions stop with it.
    </div>
  );
}
