import { useState } from 'react';
import { geminiSignInHint, type InstallStatus } from '@sessionhub/protocol';
import { useInstallStatus } from '../../api/queries.ts';
import { AgentIcon } from '../../components/AgentIcon.tsx';
import { Button } from '../../components/Button.tsx';
import {
  agentLabel,
  integrationKey,
  integrationState,
  missingParts,
  useIntegrationChanges,
} from './integrations.ts';
import styles from './InstallNotice.module.css';

const dismissedKey = (key: string) => `install.dismissed.${key}`;

/**
 * Offers to connect an agent that is on the PATH and not connected, or to repair one whose
 * integration is incomplete. Shows nothing when every agent works. "Not now" hides the offer to
 * connect an agent for good: Settings still has it.
 */
export function InstallNotice() {
  const { data = [] } = useInstallStatus();
  const { busy, changing, resultOf, change, clear } = useIntegrationChanges();
  const [, setDismissals] = useState(0);

  const needsOwner = (status: InstallStatus) => {
    const key = integrationKey(status);
    const state = integrationState(status);
    if (changing === key || resultOf(status)) return true;
    if (!status.available || state === 'connected') return false;
    return state === 'incomplete' || localStorage.getItem(dismissedKey(key)) === null;
  };

  const shown = data.filter(needsOwner);
  if (!shown.length) return null;
  const card = (status: InstallStatus) => {
    const key = integrationKey(status);
    const label = agentLabel(status);
    const hint = geminiSignInHint(status);
    const state = integrationState(status);
    const absent = state === 'absent';
    const oneFolder = data.filter((item) => agentLabel(item) === label).length === 1;
    const result = resultOf(status);
    const verb = absent ? 'Connect' : 'Repair';
    return (
      <section key={key} className={styles.card} aria-label={`${label} integration`}>
        <div className={styles.title} title={status.configDir}>
          <AgentIcon agent={status.agent ?? 'claude'} />
          {state === 'connected'
            ? `${label} is connected`
            : absent
              ? `Connect ${label}?`
              : `${label} needs a repair`}
        </div>
        {!oneFolder && <code>{status.configDir}</code>}
        {result ? (
          <p role={result.ok ? 'status' : 'alert'} className={result.ok ? '' : styles.error}>
            {result.text}
          </p>
        ) : (
          <p>
            {status.problem ||
              (absent
                ? 'sessionhub can then follow its sessions and show its reports.'
                : missingParts(status))}
          </p>
        )}
        {hint && status.auth !== 'signed-in' && <p>{hint}</p>}
        <div className={styles.actions}>
          {result?.ok ? (
            <Button size="sm" onClick={() => clear(key)}>
              OK
            </Button>
          ) : (
            <>
              <Button
                size="sm"
                variant="primary"
                disabled={busy}
                aria-label={`${verb} ${label}`}
                onClick={() => void change(status, 'install')}
              >
                {changing === key ? 'Setting up…' : verb}
              </Button>
              {absent && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    localStorage.setItem(dismissedKey(key), '1');
                    clear(key);
                    setDismissals((count) => count + 1);
                  }}
                >
                  Not now
                </Button>
              )}
            </>
          )}
        </div>
      </section>
    );
  };
  return <div className={styles.cards}>{shown.map(card)}</div>;
}
