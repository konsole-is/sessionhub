import type { Session } from '@sessionhub/protocol';
import { bridge, request } from '../../api/bridge.ts';
import { useRestartStatus } from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';
import { Button } from '../../components/Button.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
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
  const restartButton = (label: string, variant: 'primary' | 'default') => (
    <>
      <Button
        variant={variant}
        aria-disabled={restart.busy}
        onClick={() =>
          void restart.run(async () => {
            // False when the owner declined the restart, so the dialog stays.
            if (await bridge().restartDaemon()) onClose();
          })
        }
      >
        {label}
      </Button>
      <ErrorText error={restart.error} />
    </>
  );
  return (
    <Dialog label="Restart" onClose={onClose} busy={reopen.busy} width={520}>
      <div className={styles.body}>
        <p className={styles.muted}>
          Closing sessionhub never stops a session. Only a restart of the daemon or the computer
          does.
        </p>
        {status.needsReopen.length > 0 ? (
          <>
            <h2 className={styles.title}>Reopen after the restart</h2>
            <p>These sessions ran before the computer restarted. Each resumes where it stopped.</p>
            <List sessions={status.needsReopen} />
            <Button
              variant="primary"
              aria-disabled={reopen.busy}
              onClick={() =>
                void reopen
                  .run(() => request('sessions.reopenAll', {}))
                  .then((ok) => ok && onClose())
              }
            >
              Reopen all
            </Button>
            <ErrorText error={reopen.error} />
          </>
        ) : status.safe ? (
          <>
            <h2 className={styles.title}>Safe to restart the daemon</h2>
            <p>
              No session is in the middle of a turn or runs commands, so you can restart the daemon
              or the computer now. A restart stops the terminals of every session, and a restart of
              the daemon starts the newest sessionhub. After the restart, sessionhub offers to
              reopen {plural(status.live.length, 'session')}.
            </p>
            {restartButton('Restart daemon', 'primary')}
          </>
        ) : (
          <>
            <h2 className={styles.title}>The daemon is busy</h2>
            {status.midTurn.length > 0 && (
              <>
                <p>These sessions are in the middle of a turn. A restart now cuts them off.</p>
                <List sessions={status.midTurn} />
              </>
            )}
            {(status.background?.length ?? 0) > 0 && (
              <>
                <p>
                  These sessions still run commands that their agent started, such as a background
                  job. A restart now stops those commands.
                </p>
                <List sessions={status.background!} />
              </>
            )}
            {restartButton('Restart anyway', 'default')}
          </>
        )}
      </div>
    </Dialog>
  );
}
