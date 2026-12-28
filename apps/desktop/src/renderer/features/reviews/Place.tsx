import { use } from 'react';
import type { HostReviewThread } from '@sessionhub/protocol';
import { Button } from '../../components/Button.tsx';
import { InTour } from '../tour/in-tour.ts';
import { useReviewState } from './reviewState.ts';
import { setWriting } from './writing.ts';

/** Opens a file in Changes, at a line when it has one. */
export type OpenFile = (path: string, line?: number) => void;

function OpenInChanges({ onOpen }: { onOpen: () => void }) {
  if (use(InTour)) return null;
  return (
    <Button size="sm" variant="ghost" onClick={onOpen}>
      Open in Changes
    </Button>
  );
}

/** Opens the code of a thread in Changes. It shows only for a file that is in the diff. */
export function OpenThread({
  thread,
  onOpenFile,
}: {
  thread: HostReviewThread;
  onOpenFile: OpenFile;
}) {
  const { view } = useReviewState();
  if (!view.workspace.diff.some((file) => file.path === thread.path)) return null;
  // Without a line on the new side, the file opens at its start.
  const line = thread.oldSide ? null : thread.line;
  return (
    <OpenInChanges
      onOpen={() => {
        // Changes hides the concerns while it shows the new review.
        if (view.concerns?.some(({ id }) => id === thread.id)) setWriting(view.sessionId, false);
        if (line === null) onOpenFile(thread.path);
        else onOpenFile(thread.path, line);
      }}
    />
  );
}
