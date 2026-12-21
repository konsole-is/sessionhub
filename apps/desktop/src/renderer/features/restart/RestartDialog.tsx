import type { Session } from '@sessionhub/protocol';
import { bridge, request } from '../../api/bridge.ts';
import { useRestartStatus } from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';
import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import { plural } from '../../components/format.ts';
import styles from './RestartDialog.module.css';

function List({ sessions }: { sessions: Session[] }) {
  return (
    <ul className={styles.list}>
      {sessions.map((session) => (
        <li key={session.id}>
          {session.title} <span className={styles.muted}>· {session.cwd}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Whether the daemon or the computer can restart without cutting work off, a button that
 * restarts the daemon, and the sessions to reopen after a restart. It closes when the daemon
 * restarts.
 */
export function RestartDialog({ onClose }: { onClose: () => void }) {
  const status = useRestartStatus().data;
  const reopen = useAction();
  const restart = useAction();
  if (!status) return null;
  const reopening = status.needsReopen.length > 0;
  const action = reopening ? reopen : restart;
  const title = reopening
    ? 'Reopen after the restart'
    : status.safe
      ? 'Safe to restart the daemon'
      : 'The daemon is busy';
  const confirm = async () => {
    if (reopening) {
      await request('sessions.reopenAll', {});
    } else if (!(await bridge().restartDaemon())) {
      return;
    }
    onClose();
  };
  return (
    <ConfirmDialog
      key={title}
      title={title}
      icon="restart"
      confirm={reopening ? 'Reopen all' : status.safe ? 'Restart daemon' : 'Restart anyway'}
      variant={reopening || status.safe ? 'primary' : 'danger'}
      busy={reopen.busy || restart.busy}
      error={action.error}
      onClose={onClose}
      onConfirm={() => void action.run(confirm)}
    >
      {reopening ? (
        <>
          <p>These sessions ran before the computer restarted. Each resumes where it stopped.</p>
          <List sessions={status.needsReopen} />
        </>
      ) : status.safe ? (
        <p>
          No sessions are busy. Restarting stops all terminals and loads the newest version of
          sessionhub. After the restart, sessionhub offers to reopen{' '}
          {plural(status.live.length, 'session')}.
        </p>
      ) : (
        <>
          {status.midTurn.length > 0 && (
            <>
              <p>These sessions are in the middle of a turn. A restart now cuts them off.</p>
              <List sessions={status.midTurn} />
            </>
          )}
          {(status.background?.length ?? 0) > 0 && (
            <>
              <p>
                These sessions still run commands that their agent started. Restarting stops those
                commands.
              </p>
              <List sessions={status.background!} />
            </>
          )}
        </>
      )}
      <p className={styles.muted}>
        Closing sessionhub never stops a session. Only a restart of the daemon or the computer does.
      </p>
    </ConfirmDialog>
  );
}
