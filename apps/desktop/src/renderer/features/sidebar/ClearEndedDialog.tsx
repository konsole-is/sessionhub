import { request } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import { plural } from '../../components/format.ts';

/**
 * Asks before it archives the ended sessions that the sidebar lists: the stopped reviews, those in
 * the Stopped group of the project called `projectName`, or else those in the Ended group.
 */
export function ClearEndedDialog({
  sessionIds,
  projectName,
  reviews = false,
  onClose,
}: {
  sessionIds: string[];
  projectName?: string | undefined;
  /** Whether the sessions are reviews. */
  reviews?: boolean | undefined;
  onClose: () => void;
}) {
  const clear = useAction();
  const noun = reviews ? 'stopped review' : projectName ? 'stopped session' : 'ended session';
  return (
    <ConfirmDialog
      title={`Clear ${plural(sessionIds.length, noun)}?`}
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
      ) : projectName ? (
        <p>
          This archives the stopped sessions of {projectName} and removes them from the sidebar. The
          project keeps their finished steps, pull requests and issues. You cannot undo this.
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
