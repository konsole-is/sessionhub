import { useRestartStatus } from '../../api/queries.ts';

/**
 * How the owner restarts the daemon, as whole sentences: with the restart button of the
 * sidebar while it shows, else with the command, for a daemon that reports no restart status.
 */
export function useRestartHint(): string {
  return useRestartStatus().data
    ? 'Restart the daemon with the restart button at the bottom of the sidebar.'
    : 'Run sessionhub daemon stop to start the daemon of the app. Its sessions stop with it.';
}
