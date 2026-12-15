import type { RestartStatus } from '@sessionhub/protocol';
import { plural } from '../../components/format.ts';

/**
 * The short text of the restart button in the sidebar: the sessions to reopen, else whether
 * the daemon can restart now, else how many sessions a restart cuts off. A session that is
 * mid-turn and also runs commands counts once.
 */
export function restartLabel(restart: RestartStatus): string {
  if (restart.needsReopen.length > 0)
    return `${plural(restart.needsReopen.length, 'session')} to reopen`;
  if (restart.safe) return 'Safe to restart daemon';
  const busy = new Set([...restart.midTurn, ...(restart.background ?? [])].map(({ id }) => id));
  return `Daemon busy: ${plural(busy.size, 'session')}`;
}
