import type { RestartStatus } from '@sessionhub/protocol';
import { plural } from '../../components/format.ts';

/**
 * The short text of the restart button in the sidebar: the sessions to reopen, else whether
 * the daemon can restart now. The dialog names the busy sessions.
 */
export function restartLabel(restart: RestartStatus): string {
  if (restart.needsReopen.length > 0)
    return `${plural(restart.needsReopen.length, 'session')} to reopen`;
  return restart.safe ? 'Safe to restart daemon' : 'Daemon busy';
}
