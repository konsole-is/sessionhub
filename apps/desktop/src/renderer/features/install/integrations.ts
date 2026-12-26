import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { integrationConfigured, type InstallStatus } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { keys } from '../../api/queries.ts';

export type IntegrationState = 'connected' | 'incomplete' | 'absent';

export const agentLabel = (status: InstallStatus) =>
  status.agent === 'gemini' ? 'Gemini' : status.agent === 'codex' ? 'Codex' : 'Claude Code';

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
    !(status.skills ?? (status.agent === undefined || status.agent === 'claude')) && 'skills',
  ].filter(Boolean);
  return parts.length ? `Missing or out of date: ${parts.join(', ')}.` : '';
}

export interface IntegrationResult {
  ok: boolean;
  text: string;
  /** The status right after the change. The query keeps this object until the status changes. */
  status: InstallStatus;
}

/**
 * Installs and removes integrations, one at a time in the whole window. `busy` says that a change
 * runs, from here or from another user of this hook, and `changing` is the key of the integration
 * that changes from here. `resultOf` gives the outcome of the last change from here, until the
 * status of that integration changes again. `unlisted` holds the integrations that the daemon no
 * longer lists after a change from here, such as a removed Codex home that only sessionhub knew.
 */
export function useIntegrationChanges() {
  const client = useQueryClient();
  const { data: busy } = useQuery<boolean>({
    queryKey: keys.installChange,
    queryFn: skipToken,
    initialData: false,
  });
  const [changing, setChanging] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, IntegrationResult>>({});

  const clear = (key: string) => setResults(({ [key]: _old, ...rest }) => rest);

  const change = async (status: InstallStatus, action: 'install' | 'remove') => {
    if (client.getQueryData(keys.installChange)) return;
    client.setQueryData(keys.installChange, true);
    const key = integrationKey(status);
    const { agent, configDir } = status;
    const params = agent ? { agent, configDir } : { configDir };
    setChanging(key);
    clear(key);
    let changed = status;
    let result: Omit<IntegrationResult, 'status'>;
    try {
      const next =
        action === 'install'
          ? await request('install.run', params)
          : await request('install.remove', params);
      changed = { ...status, ...next };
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
    setResults((current) => ({ ...current, [key]: { ...result, status: after ?? changed } }));
    setChanging(null);
    client.setQueryData(keys.installChange, false);
  };
  const resultOf = (status: InstallStatus) => {
    const result = results[integrationKey(status)];
    return result?.status === status ? result : undefined;
  };

  const listed = client.getQueryData<InstallStatus[]>(keys.install) ?? [];
  const unlisted = Object.entries(results)
    .filter(([key]) => !listed.some((item) => integrationKey(item) === key))
    .map(([, { status }]) => status);

  return { busy, changing, resultOf, unlisted, change, clear };
}
