import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { integrationConfigured, type InstallStatus } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { keys, useInstallStatus } from '../../api/queries.ts';
import { Button } from '../../components/Button.tsx';
import styles from './InstallNotice.module.css';

export function InstallNotice() {
  const client = useQueryClient();
  const { data = [], error } = useInstallStatus();
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  if (!data.length && !error) return null;

  const suggested = [
    ...new Set(
      data
        .filter((status) => status.available && !integrationConfigured(status))
        .map((status) => (status.agent === 'codex' ? 'Codex' : 'Claude')),
    ),
  ];
  const change = async (targets: InstallStatus[], remove = false) => {
    if (busy) return;
    setBusy(true);
    const failures: string[] = [];
    for (const { agent, configDir } of targets) {
      try {
        const params = agent ? { agent, configDir } : { configDir };
        const result = remove
          ? await request('install.remove', params)
          : await request('install.run', params);
        if (result.problem) failures.push(`${configDir}: ${result.problem}`);
      } catch (failure) {
        failures.push(`${configDir}: ${(failure as Error).message}`);
      }
    }
    setProblems(failures);
    await client.invalidateQueries({ queryKey: keys.install });
    setBusy(false);
  };

  return (
    <details className={styles.install}>
      <summary>
        <span>Install integrations</span>
        {suggested.length > 0 && (
          <span className={styles.suggestion}>
            {suggested.join(' and ')} detected. Install{' '}
            {suggested.length > 1 ? 'integrations' : 'integration'}?
          </span>
        )}
      </summary>
      {data.map((status) => {
        const codex = status.agent === 'codex';
        const label = codex ? 'Codex' : 'Claude';
        const present = status.managed || status.hooks || status.mcp || status.skills;
        return (
          <div key={`${label}:${status.configDir}`} className={styles.row}>
            <span>
              {label}
              {status.available === false ? ' (not found on PATH)' : ''} ·{' '}
              <code>{status.configDir}</code>
            </span>
            <span>
              Hooks {status.hooks ? 'configured' : 'missing'} · MCP{' '}
              {status.mcp ? 'configured' : 'missing'}
              {(codex || status.skills !== undefined) &&
                ` · Skills ${status.skills ? 'installed' : 'missing'}`}
            </span>
            {codex && status.hooks && <span>Review SessionHub in /hooks and restart Codex.</span>}
            {status.problem && <span className={styles.error}>{status.problem}</span>}
            <div className={styles.actions}>
              <Button size="sm" disabled={busy} onClick={() => void change([status])}>
                {present ? 'Repair' : 'Install'} {label}
              </Button>
              {present && (
                <Button
                  size="sm"
                  variant="danger"
                  disabled={busy}
                  onClick={() => void change([status], true)}
                >
                  Remove {label}
                </Button>
              )}
            </div>
          </div>
        );
      })}
      {data.length >= 2 &&
        data.some((status) => status.agent === 'codex') &&
        data.some((status) => status.agent !== 'codex') && (
          <Button size="sm" disabled={busy} onClick={() => void change(data)}>
            {data.length === 2 ? 'Install both' : 'Install in all folders'}
          </Button>
        )}
      {busy && <p role="status">Updating integrations…</p>}
      {error && <p className={styles.error}>{error.message}</p>}
      {problems.length > 0 && (
        <p role="alert" className={styles.error}>
          {problems.join(' ')}
        </p>
      )}
    </details>
  );
}
