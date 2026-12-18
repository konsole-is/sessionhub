import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { integrationConfigured, type InstallStatus } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { keys } from '../../api/queries.ts';
import { Button } from '../../components/Button.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import type { StartRequest } from './starts.ts';
import styles from './Launcher.module.css';

interface SetupProps {
  start: StartRequest;
  status?: InstallStatus;
  error?: string;
  onCancel: () => void;
  onStart: (selection: StartRequest) => void;
}

export function SetupDialog({ start, status, error, onCancel, onStart }: SetupProps) {
  const client = useQueryClient();
  const controls = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(error ?? status?.problem);
  const codex = status?.agent === 'codex';
  const label = codex ? 'Codex' : 'Claude';
  const repair = status && (status.managed || status.hooks || status.mcp || status.skills);
  const title =
    !status || !status.configDir
      ? 'Could not check integration setup'
      : repair
        ? `${label} setup is incomplete`
        : `${label} is not configured for SessionHub`;
  const launch = async (install: boolean) => {
    if (busy) return;
    setBusy(true);
    if (install && status?.agent && status.configDir) {
      try {
        const result = await request('install.run', {
          agent: status.agent,
          configDir: status.configDir,
        });
        if (!integrationConfigured({ ...result, agent: status.agent })) {
          setProblem(
            result.problem ?? 'Setup is still incomplete. Try again or start without setup.',
          );
          setBusy(false);
          return;
        }
      } catch (failure) {
        setProblem((failure as Error).message);
        setBusy(false);
        return;
      } finally {
        void client.invalidateQueries({ queryKey: keys.install });
      }
    }
    if (controls.current) onStart(start);
  };

  return (
    <Dialog label={title} onClose={onCancel} busy={busy} top width={620}>
      <section className={styles.setup}>
        <h2>{title}</h2>
        {status?.configDir && (
          <>
            <p>
              {repair ? 'Repair' : 'Install'} the SessionHub integration in{' '}
              <code>{status.configDir}</code> before starting {start.name}?
            </p>
            <p>
              Hooks {status.hooks ? 'configured' : 'missing'} · MCP{' '}
              {status.mcp ? 'configured' : 'missing'}
              {(codex || status.skills !== undefined) &&
                ` · Skills ${status.skills ? 'installed' : 'missing'}`}
            </p>
            {codex && <p>After setup, review SessionHub in /hooks and restart Codex.</p>}
          </>
        )}
        {problem && <p role="alert">{problem}</p>}
        <div ref={controls} className={styles.actions}>
          <Button disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
          <Button disabled={busy} onClick={() => void launch(false)}>
            Start without setup
          </Button>
          {status?.configDir && (
            <Button variant="primary" disabled={busy} onClick={() => void launch(true)}>
              {busy ? 'Setting up…' : repair ? 'Repair and start' : 'Install and start'}
            </Button>
          )}
        </div>
      </section>
    </Dialog>
  );
}
