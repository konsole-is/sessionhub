import type { InstallStatus } from '@sessionhub/protocol';
import { useEffect, useRef } from 'react';
import { bridge } from '../../api/bridge.ts';
import { keys, useInstallStatus } from '../../api/queries.ts';
import { AgentIcon } from '../../components/AgentIcon.tsx';
import { Badge, type Tone } from '../../components/Badge.tsx';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { Icon } from '../../components/Icon.tsx';
import {
  agentLabel,
  integrationKey,
  integrationState,
  missingParts,
  useIntegrationChanges,
} from '../install/integrations.ts';
import { RadioSetting } from '../settings/fields.tsx';
import type { SectionProps } from '../settings/SettingsView.tsx';
import settings from '../settings/Settings.module.css';
import { LookAgain } from './LookAgain.tsx';
import { Note } from './Note.tsx';

type AgentId = 'claude' | 'codex';

const agents: Record<AgentId, { label: string; installUrl: string }> = {
  claude: { label: 'Claude Code', installUrl: 'https://code.claude.com/docs/en/setup' },
  codex: { label: 'Codex', installUrl: 'https://learn.chatgpt.com/docs/codex/cli' },
};
const agentIds = Object.keys(agents) as AgentId[];

const idOf = (status: InstallStatus): AgentId => status.agent ?? 'claude';

const badges: Record<'connected' | 'incomplete' | 'absent', { tone: Tone; text: string }> = {
  connected: { tone: 'done', text: 'Connected' },
  incomplete: { tone: 'attention', text: 'Needs repair' },
  absent: { tone: 'neutral', text: 'Not connected' },
};

/** Connects the agents that the daemon finds, and picks the one that new sessions start. */
export function AgentsStep({ config, save, errors }: SectionProps) {
  const { data, error } = useInstallStatus();
  const { busy, changing, resultOf, change } = useIntegrationChanges();
  const found = agentIds.filter((agent) =>
    data?.some((status) => idOf(status) === agent && status.available !== false),
  );
  const only = found.length === 1 ? found[0]! : null;

  const corrected = useRef(false);
  const { defaultAgent } = config;
  const cannotStart = agentIds.some((agent) => agent === defaultAgent && !found.includes(agent));
  useEffect(() => {
    if (!only || !cannotStart || corrected.current) return;
    corrected.current = true;
    void save('defaultAgent', (current) => ({ ...current, defaultAgent: only }));
  }, [only, cannotStart, save]);

  const row = (status: InstallStatus) => {
    const key = integrationKey(status);
    const label = agentLabel(status);
    const state = integrationState(status);
    const result = resultOf(status);
    const verb = state === 'absent' ? 'Connect' : 'Repair';
    const detail = status.problem || (state === 'incomplete' ? missingParts(status) : '');
    const oneFolder = data?.filter((item) => idOf(item) === idOf(status)).length === 1;
    return (
      <div key={key} role="group" aria-label={label} className={settings.row}>
        <div className={settings.rowText}>
          <span className={settings.integrationName}>
            <AgentIcon agent={idOf(status)} />
            {label}
            <Badge tone={badges[state].tone}>{badges[state].text}</Badge>
          </span>
          {!oneFolder && <span className={settings.path}>{status.configDir}</span>}
          {detail && detail !== result?.text && <span className={settings.hint}>{detail}</span>}
          <ErrorText error={result && !result.ok ? result.text : null} />
        </div>
        {state !== 'connected' && (
          <Button
            variant="primary"
            disabled={busy}
            aria-label={`${verb} ${label}`}
            onClick={() => void change(status, 'install')}
          >
            {changing === key ? 'Setting up…' : verb}
          </Button>
        )}
      </div>
    );
  };

  const missingRow = (agent: AgentId) => {
    const { label, installUrl } = agents[agent];
    return (
      <div key={agent} role="group" aria-label={label} className={settings.row}>
        <div className={settings.rowText}>
          <span className={settings.integrationName}>
            <AgentIcon agent={agent} />
            {label}
            <Badge>Not found</Badge>
          </span>
        </div>
        <Button
          aria-label={`How to install ${label}`}
          onClick={() => void bridge().openUrl(installUrl)}
        >
          How to install
          <Icon name="external" size={12} />
        </Button>
      </div>
    );
  };

  if (error) return <ErrorText error={error.message} />;
  if (!data) return <p className={settings.hint}>Looking for your agents…</p>;
  const codexConnected = data.some((status) => idOf(status) === 'codex' && resultOf(status)?.ok);
  const missing = agentIds.filter((agent) => !found.includes(agent));
  return (
    <>
      {found.length === 0 && (
        <Note attention>
          sessionhub needs Claude Code or Codex, and it found neither on this computer. Install one
          of them, then look again.
        </Note>
      )}
      <div className={settings.card}>
        {agentIds.flatMap((agent) =>
          found.includes(agent)
            ? data.filter((status) => idOf(status) === agent).map(row)
            : [missingRow(agent)],
        )}
      </div>
      {missing.length > 0 && (
        <LookAgain
          queryKey={keys.install}
          missing={missing.length === 1 ? agents[missing[0]!].label : 'An agent'}
        />
      )}
      {codexConnected && (
        <Note attention>
          One step is left in Codex: start it, approve the hooks of sessionhub with{' '}
          <code>/hooks</code>, then restart Codex.
        </Note>
      )}
      {found.length === 2 && (
        <div className={settings.card}>
          <RadioSetting
            label="Default agent"
            hint="New sessions start this agent, unless you pick the other one."
            value={defaultAgent}
            options={agentIds.map((agent) => ({ value: agent, label: agents[agent].label }))}
            error={errors.defaultAgent}
            onSave={(agent) =>
              save('defaultAgent', (current) => ({ ...current, defaultAgent: agent }))
            }
          />
        </div>
      )}
      {only && defaultAgent === only && (
        <Note>New sessions start {agents[only].label}, because it is the only agent found.</Note>
      )}
      <ErrorText error={found.length === 2 ? null : (errors.defaultAgent ?? null)} />
      {found.length > 0 && defaultAgent === 'codex' && (
        <Note>sessionhub can review pull requests only with Claude Code as the default agent.</Note>
      )}
    </>
  );
}
