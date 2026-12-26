import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { geminiSignInHint, integrationConfigured, type InstallStatus } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { keys } from '../../api/queries.ts';
import { AgentIcon } from '../../components/AgentIcon.tsx';
import { Button } from '../../components/Button.tsx';
import { Dialog, DialogActions } from '../../components/Dialog.tsx';
import { agentLabel, integrationState, missingParts } from '../install/integrations.ts';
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
  const state = status && integrationState(status);
  const label = status ? agentLabel(status) : '';
  const hint = status && geminiSignInHint(status);
  const title = !status?.configDir
    ? 'The agent setup could not be checked'
    : state === 'incomplete'
      ? `${label} needs a repair`
      : `Connect ${label}?`;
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
    <Dialog label={title} onClose={onCancel} busy={busy} top width={480}>
      <section className={styles.setup}>
        <h2>
          {status?.agent && <AgentIcon agent={status.agent} size={16} />}
          {title}
        </h2>
        <p>
          {!status?.configDir
            ? 'You can still start the session, but sessionhub may not follow it.'
            : state === 'absent'
              ? 'sessionhub can then follow the session and show its reports.'
              : 'Without it, sessionhub may not follow the session or show its reports.'}
        </p>
        {(status?.configDir || problem) && (
          <div className={styles.setupDetail}>
            {status?.configDir && !problem?.includes(status.configDir) && (
              <code>{status.configDir}</code>
            )}
            {problem ? (
              <p role="alert">{problem}</p>
            ) : (
              status && state === 'incomplete' && <p>{missingParts(status)}</p>
            )}
          </div>
        )}
        {status?.configDir && status.agent === 'codex' && !status.hooks && (
          <p>Codex then asks you to review the SessionHub hooks. Approve them in /hooks.</p>
        )}
        {hint && status?.auth !== 'signed-in' && <p>{hint}</p>}
        <DialogActions ref={controls}>
          <Button variant="ghost" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
          <Button disabled={busy} onClick={() => void launch(false)}>
            Start without setup
          </Button>
          {status?.configDir && (
            <Button variant="primary" disabled={busy} onClick={() => void launch(true)}>
              {busy
                ? 'Setting up…'
                : state === 'incomplete'
                  ? 'Repair and start'
                  : 'Connect and start'}
            </Button>
          )}
        </DialogActions>
      </section>
    </Dialog>
  );
}
