import type { InstallStatus } from '@sessionhub/protocol';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { bridge } from '../../api/bridge.ts';
import { keys, useInstallStatus } from '../../api/queries.ts';
import { AgentIcon } from '../../components/AgentIcon.tsx';
import { Badge, type Tone } from '../../components/Badge.tsx';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { Icon } from '../../components/Icon.tsx';
import {
  integrationKey,
  integrationState,
  missingParts,
  useIntegrationChanges,
} from '../install/integrations.ts';
import { RadioSetting } from '../settings/fields.tsx';
import type { SectionProps } from '../settings/SettingsView.tsx';
import settings from '../settings/Settings.module.css';
import { agentOf, agents, signInCommand, type AgentId } from './agents.ts';
import { Command } from './Command.tsx';
import { LookAgain } from './LookAgain.tsx';
import { Note } from './Note.tsx';

const badges: Record<'connected' | 'incomplete' | 'absent', { tone: Tone; text: string }> = {
  connected: { tone: 'done', text: 'Connected' },
  incomplete: { tone: 'attention', text: 'Needs repair' },
  absent: { tone: 'neutral', text: 'Not connected' },
};

const signedOut = { tone: 'attention', text: 'Not signed in' } as const;

/** The agents that every daemon looks for. It lists any other agent that it knows. */
const always: AgentId[] = ['claude', 'codex'];

/** Connects the agents that the daemon finds, and picks the one that new sessions start. */
export function AgentsStep({ config, save, errors }: SectionProps) {
  const { data, error } = useInstallStatus();
  const { busy, changing, resultOf, change } = useIntegrationChanges();
  const client = useQueryClient();
  const agentIds = (Object.keys(agents) as AgentId[]).filter(
    (agent) => always.includes(agent) || data?.some((status) => agentOf(status) === agent),
  );
  const found = agentIds.filter((agent) =>
    data?.some((status) => agentOf(status) === agent && status.available !== false),
  );
  const only = found.length === 1 ? found[0]! : null;

  const corrected = useRef(false);
  const { defaultAgent } = config;
  const missingDefault = agentIds.find((agent) => agent === defaultAgent && !found.includes(agent));
  useEffect(() => {
    if (!only || !missingDefault || corrected.current) return;
    corrected.current = true;
    void save('defaultAgent', (current) => ({ ...current, defaultAgent: only }));
  }, [only, missingDefault, save]);

  const row = (status: InstallStatus) => {
    const key = integrationKey(status);
    const { label } = agents[agentOf(status)];
    const state = integrationState(status);
    const result = resultOf(status);
    const verb = state === 'absent' ? 'Connect' : 'Repair';
    const detail = status.problem || (state === 'incomplete' ? missingParts(status) : '');
    const signIn = state === 'connected' ? signInCommand(status) : null;
    const badge = signIn ? signedOut : badges[state];
    const oneFolder = data?.filter((item) => agentOf(item) === agentOf(status)).length === 1;
    return (
      <div key={key} role="group" aria-label={label} className={settings.row}>
        <div className={settings.rowText}>
          <span className={settings.integrationName}>
            <AgentIcon agent={agentOf(status)} />
            {label}
            <Badge tone={badge.tone}>{badge.text}</Badge>
          </span>
          {!oneFolder && <span className={settings.path}>{status.configDir}</span>}
          {detail && detail !== result?.text && <span className={settings.hint}>{detail}</span>}
          <ErrorText error={result && !result.ok ? result.text : null} />
          {signIn && (
            <>
              <span className={settings.hint}>
                Run this command in a terminal to sign in to Google, then look again.
              </span>
              <Command>{signIn}</Command>
            </>
          )}
        </div>
        {signIn && (
          <Button
            aria-label={`Look again for the sign-in of ${label}`}
            onClick={() => void client.invalidateQueries({ queryKey: keys.install })}
          >
            Look again
          </Button>
        )}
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
    const { label, installUrl, about } = agents[agent];
    return (
      <div key={agent} role="group" aria-label={label} className={settings.row}>
        <div className={settings.rowText}>
          <span className={settings.integrationName}>
            <AgentIcon agent={agent} />
            {label}
            <Badge>Not found</Badge>
          </span>
          {about && <span className={settings.hint}>{about}</span>}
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
  const codexConnected = data.some((status) => agentOf(status) === 'codex' && resultOf(status)?.ok);
  const missing = agentIds.filter((agent) => !found.includes(agent));
  return (
    <>
      {found.length === 0 && (
        <Note attention>
          sessionhub needs a coding agent, and it found none on this computer. Install one of these,
          then look again.
        </Note>
      )}
      <div className={settings.card}>
        {agentIds.flatMap((agent) =>
          found.includes(agent)
            ? data.filter((status) => agentOf(status) === agent).map(row)
            : [missingRow(agent)],
        )}
      </div>
      {missing.length > 0 && (
        <LookAgain queryKey={keys.install} missing={missing.map((agent) => agents[agent].label)} />
      )}
      {codexConnected && (
        <Note attention>
          One step is left in Codex: start it, approve the hooks of sessionhub with{' '}
          <code>/hooks</code>, then restart Codex.
        </Note>
      )}
      {found.length > 1 && missingDefault && (
        <Note attention>
          {agents[missingDefault].label} is the default agent, but it is not on this computer. Pick
          another one.
        </Note>
      )}
      {found.length > 1 && (
        <div className={settings.card}>
          <RadioSetting
            label="Default agent"
            hint="New sessions start with this agent."
            value={defaultAgent}
            options={found.map((agent) => ({ value: agent, label: agents[agent].label }))}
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
      <ErrorText error={found.length > 1 ? null : (errors.defaultAgent ?? null)} />
      {found.some((agent) => agent !== 'claude' && agent === defaultAgent) && (
        <Note>sessionhub can review pull requests only with Claude Code as the default agent.</Note>
      )}
    </>
  );
}
