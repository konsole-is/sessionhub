import { useId } from 'react';
import { request } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { Button } from '../../components/Button.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { plural } from '../../components/format.ts';
import styles from './ClearEndedDialog.module.css';

/** Asks before it archives the ended sessions that the sidebar lists. */
export function ClearEndedDialog({
  sessionIds,
  onClose,
}: {
  sessionIds: string[];
  onClose: () => void;
}) {
  const clear = useAction();
  const effectId = useId();
  const title = `Clear ${plural(sessionIds.length, 'ended session')}?`;
  return (
    <Dialog label={title} describedBy={effectId} onClose={onClose} busy={clear.busy} width={440}>
      <div className={styles.confirm}>
        <h2 className={styles.title}>{title}</h2>
        <p id={effectId}>
          Clearing archives every ended session in the sidebar. A session that one of them started
          and that still runs stays open. An archived session leaves the sidebar, and sessionhub
          cannot undo this.
        </p>
        <div className={styles.actions}>
          <Button
            variant="ghost"
            aria-disabled={clear.busy}
            onClick={() => !clear.busy && onClose()}
          >
            Cancel
          </Button>
          <Button
            variant="danger"
            aria-disabled={clear.busy}
            onClick={() =>
              void clear
                .run(() => request('sessions.archiveEnded', { sessionIds }))
                .then((ok) => ok && onClose())
            }
          >
            Clear
          </Button>
        </div>
        <ErrorText error={clear.error} />
      </div>
    </Dialog>
  );
}
