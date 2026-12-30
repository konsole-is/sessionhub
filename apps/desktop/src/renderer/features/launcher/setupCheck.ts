import { integrationConfigured, type InstallStatus } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import type { StartRequest } from './starts.ts';

/** What the owner decides in the setup dialog before `start` runs. */
export interface SetupQuestion {
  start: StartRequest;
  status?: InstallStatus;
  error?: string;
}

/** Null when sessionhub can follow the agent of `start`, else the question for the owner. */
export async function checkSetup(start: StartRequest): Promise<SetupQuestion | null> {
  let rows: InstallStatus[];
  try {
    rows = await request('install.status', { profile: start.agent ?? '' });
  } catch (error) {
    return { start, error: (error as Error).message };
  }
  // Older daemons ignore the profile and return unrelated Claude folders without an agent.
  const status = rows[0];
  return rows.length === 1 && status?.agent && !integrationConfigured(status)
    ? { start, status }
    : null;
}
