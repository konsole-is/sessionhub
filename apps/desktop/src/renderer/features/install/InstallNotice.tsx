import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request } from '../../api/bridge.ts';
import { keys, useInstallStatus } from '../../api/queries.ts';
import { Button } from '../../components/Button.tsx';
import styles from './InstallNotice.module.css';

/** Offers to install the hooks and the MCP server in each Claude configuration folder that lacks them. */
export function InstallNotice() {
  const client = useQueryClient();
  const missing = (useInstallStatus().data ?? []).filter((status) => !status.hooks || !status.mcp);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (missing.length === 0) return null;

  const install = async (configDir: string) => {
    if (busy !== null) return;
    setBusy(configDir);
    setError(null);
    try {
      await request('install.run', { configDir });
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(null);
      void client.invalidateQueries({ queryKey: keys.install });
    }
  };

  return (
    <div className={styles.notice} role="status">
      {missing.map((status) => (
        <div key={status.configDir} className={styles.row}>
          <span>
            Claude in <code>{status.configDir}</code> does not report to sessionhub yet.
          </span>
          <Button
            size="sm"
            variant="primary"
            aria-disabled={busy !== null}
            onClick={() => void install(status.configDir)}
          >
            {busy === status.configDir ? 'Installing' : 'Install'}
          </Button>
        </div>
      ))}
      {error && <p className={styles.error}>{error}</p>}
    </div>
  );
}
