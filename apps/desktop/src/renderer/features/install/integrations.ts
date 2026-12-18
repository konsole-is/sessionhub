import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { integrationConfigured, type InstallStatus } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { keys } from '../../api/queries.ts';

export type IntegrationState = 'connected' | 'incomplete' | 'absent';

export const agentLabel = (status: InstallStatus) =>
  status.agent === 'codex' ? 'Codex' : 'Claude Code';

export const integrationKey = (status: InstallStatus) =>
  `${status.agent ?? 'claude'}:${status.configDir}`;

export function integrationState(status: InstallStatus): IntegrationState {
  if (integrationConfigured(status)) return 'connected';
  return status.managed || status.hooks || status.mcp || status.skills ? 'incomplete' : 'absent';
}

/** What an incomplete integration lacks, such as "Missing or out of date: hooks, skills." */
export function missingParts(status: InstallStatus): string {
  const parts = [
    !status.hooks && 'hooks',
    !status.mcp && 'MCP server',
    !(status.skills ?? status.agent !== 'codex') && 'skills',
  ].filter(Boolean);
  return parts.length ? `Missing or out of date: ${parts.join(', ')}.` : '';
}

export interface IntegrationResult {
  ok: boolean;
  text: string;
  /** The state of the integration right after the change. */
  state: IntegrationState | undefined;
}

/**
 * Installs and removes integrations, one at a time. `busy` is the key of the integration that
 * changes now. `resultOf` gives the outcome of the last change of one, until its state changes
 * in another way, such as from the CLI or from another part of the app.
 */
export function useIntegrationChanges() {
  const client = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, IntegrationResult>>({});

  const change = async (status: InstallStatus, action: 'install' | 'remove') => {
    if (busy) return;
    const key = integrationKey(status);
    const { agent, configDir } = status;
    const params = agent ? { agent, configDir } : { configDir };
    setBusy(key);
    setResults(({ [key]: _old, ...rest }) => rest);
    let result: Omit<IntegrationResult, 'state'>;
    try {
      const next =
        action === 'install'
          ? await request('install.run', params)
          : await request('install.remove', params);
      if (next.problem) result = { ok: false, text: next.problem };
      else if (action === 'remove') result = { ok: true, text: 'Removed.' };
      else if (!integrationConfigured({ ...next, agent }))
        result = { ok: false, text: `Setup is still incomplete. ${missingParts(next)}`.trim() };
      else
        result = {
          ok: true,
          text:
            agent === 'codex'
              ? 'Review SessionHub in /hooks, then restart Codex.'
              : 'New sessions use it.',
        };
    } catch (failure) {
      result = { ok: false, text: (failure as Error).message };
    }
    await client.invalidateQueries({ queryKey: keys.install });
    const after = client
      .getQueryData<InstallStatus[]>(keys.install)
      ?.find((item) => integrationKey(item) === key);
    const state = after && integrationState(after);
    setResults((current) => ({ ...current, [key]: { ...result, state } }));
    setBusy(null);
  };
  const clear = (key: string) => setResults(({ [key]: _old, ...rest }) => rest);
  const resultOf = (status: InstallStatus) => {
    const result = results[integrationKey(status)];
    return result?.state === integrationState(status) ? result : undefined;
  };

  return { busy, resultOf, change, clear };
}
