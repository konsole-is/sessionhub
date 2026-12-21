import { request } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import { plural } from '../../components/format.ts';

/** Asks before it archives the ended sessions that the sidebar lists. */
export function ClearEndedDialog({
  sessionIds,
  onClose,
}: {
  sessionIds: string[];
  onClose: () => void;
}) {
  const clear = useAction();
  return (
    <ConfirmDialog
      title={`Clear ${plural(sessionIds.length, 'ended session')}?`}
      icon="archive"
      confirm="Clear"
      variant="danger"
      busy={clear.busy}
      error={clear.error}
      onClose={onClose}
      onConfirm={() =>
        void clear
          .run(() => request('sessions.archiveEnded', { sessionIds }))
          .then((ok) => ok && onClose())
      }
    >
      <p>
        This archives the sessions in the Ended group and removes them from the sidebar. Running
        sessions stay open. You cannot undo this.
      </p>
    </ConfirmDialog>
  );
}
