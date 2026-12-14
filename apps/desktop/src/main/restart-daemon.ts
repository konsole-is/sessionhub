import type { RestartStatus } from '@sessionhub/protocol';

export interface Restartable {
  restartStatus(): Promise<RestartStatus>;
  restartDaemon(): Promise<void>;
}

/**
 * Restarts the daemon when that cuts no work off. Otherwise it asks `confirm` first, with
 * the reason. Resolves whether the daemon restarts. The renderer cannot stop the daemon
 * without this check.
 */
export async function restartDaemon(
  daemon: Restartable,
  confirm: (reason: string) => Promise<boolean>,
): Promise<boolean> {
  const status = await daemon.restartStatus();
  if (!status.safe && !(await confirm(notSafeReason(status)))) return false;
  await daemon.restartDaemon();
  return true;
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Such as "1 session is in the middle of a turn. 2 sessions run commands that their agent started." */
export function notSafeReason(status: RestartStatus): string {
  const reasons: string[] = [];
  if (status.midTurn.length > 0)
    reasons.push(
      `${count(status.midTurn.length, 'session is', 'sessions are')} in the middle of a turn.`,
    );
  const background = status.background?.length ?? 0;
  if (background > 0)
    reasons.push(
      `${count(background, 'session runs', 'sessions run')} commands that their agent started.`,
    );
  return reasons.join(' ');
}
