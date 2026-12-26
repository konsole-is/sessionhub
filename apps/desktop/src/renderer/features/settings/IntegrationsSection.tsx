import { geminiSignInHint, type InstallStatus } from '@sessionhub/protocol';
import { useInstallStatus } from '../../api/queries.ts';
import { AgentIcon } from '../../components/AgentIcon.tsx';
import { Badge, type Tone } from '../../components/Badge.tsx';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import {
  agentLabel,
  integrationKey,
  integrationState,
  missingParts,
  useIntegrationChanges,
  type IntegrationState,
} from '../install/integrations.ts';
import { SettingsGroup } from './SettingsGroup.tsx';
import styles from './Settings.module.css';

const badges: Record<IntegrationState, { tone: Tone; text: string }> = {
  connected: { tone: 'done', text: 'Connected' },
  incomplete: { tone: 'attention', text: 'Needs repair' },
  absent: { tone: 'neutral', text: 'Not connected' },
};

/**
 * The integration of each agent configuration folder, with its state and the
 * changes that the state allows. A connected integration has nothing to repair, so it offers
 * only its removal.
 */
export function IntegrationsSection() {
  const { data, error } = useInstallStatus();
  const { busy, resultOf, unlisted, change } = useIntegrationChanges();

  const row = (status: InstallStatus) => {
    const key = integrationKey(status);
    const label = agentLabel(status);
    const hint = geminiSignInHint(status);
    const state = integrationState(status);
    const result = resultOf(status);
    const detail = state === 'incomplete' ? status.problem || missingParts(status) : status.problem;
    const verb = state === 'absent' ? 'Connect' : 'Repair';
    return (
      <div
        key={key}
        role="group"
        aria-label={`${label} in ${status.configDir}`}
        className={styles.integration}
      >
        <div className={styles.integrationText}>
          <span className={styles.integrationName}>
            <AgentIcon agent={status.agent ?? 'claude'} />
            {label}
            <Badge tone={badges[state].tone}>{badges[state].text}</Badge>
          </span>
          <span className={styles.path} title={status.configDir}>
            {status.configDir}
          </span>
          {hint && <span className={styles.hint}>{hint}</span>}
          {!hint && status.available === false && (
            <span className={styles.hint}>{label} is not on your PATH.</span>
          )}
          {detail && detail !== result?.text && <span className={styles.hint}>{detail}</span>}
          {result?.ok && (
            <span role="status" className={styles.hint}>
              {result.text}
            </span>
          )}
          <ErrorText error={result && !result.ok ? result.text : null} />
        </div>
        <div className={styles.controlRow}>
          {state !== 'connected' && (
            <Button
              size="sm"
              disabled={busy}
              aria-label={`${verb} ${label}`}
              onClick={() => void change(status, 'install')}
            >
              {verb}
            </Button>
          )}
          {state !== 'absent' && (
            <Button
              size="sm"
              variant="danger"
              disabled={busy}
              aria-label={`Remove ${label}`}
              onClick={() => void change(status, 'remove')}
            >
              Remove
            </Button>
          )}
        </div>
      </div>
    );
  };

  return (
    <SettingsGroup id="integrations">
      {error && (
        <div className={styles.cardNote}>
          <ErrorText error={error.message} />
        </div>
      )}
      {!data && !error && (
        <p className={`${styles.hint} ${styles.cardNote}`}>Checking the integrations</p>
      )}
      {data?.length === 0 && unlisted.length === 0 && (
        <p className={`${styles.hint} ${styles.cardNote}`}>No configuration folders found.</p>
      )}
      {data && [...data, ...unlisted].map(row)}
    </SettingsGroup>
  );
}
