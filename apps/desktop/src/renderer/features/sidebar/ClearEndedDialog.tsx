import { request } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import { plural } from '../../components/format.ts';

/** Asks before it archives the ended sessions, or the stopped reviews, that the sidebar lists. */
export function ClearEndedDialog({
  sessionIds,
  reviews = false,
  onClose,
}: {
  sessionIds: string[];
  /** Whether the sessions are reviews. */
  reviews?: boolean;
  onClose: () => void;
}) {
  const clear = useAction();
  return (
    <ConfirmDialog
      title={`Clear ${plural(sessionIds.length, reviews ? 'stopped review' : 'ended session')}?`}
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
      {reviews ? (
        <p>
          This archives the reviews in the Stopped group and removes them from the sidebar.
          sessionhub no longer follows their pull requests, and draft comments that you did not send
          are lost. You cannot undo this.
        </p>
      ) : (
        <p>
          This archives the sessions in the Ended group and removes them from the sidebar. Running
          sessions stay open. You cannot undo this.
        </p>
      )}
    </ConfirmDialog>
  );
}
