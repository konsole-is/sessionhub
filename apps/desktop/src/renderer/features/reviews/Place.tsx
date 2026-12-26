import { use } from 'react';
import type { HostReviewThread, ReviewComment } from '@sessionhub/protocol';
import { Button } from '../../components/Button.tsx';
import { InTour } from '../tour/in-tour.ts';
import { lineLabel } from './ReviewComments.tsx';
import { useReviewState } from './reviewState.ts';
import styles from './ReviewsView.module.css';

/** Opens a file in Changes, at a line when it has one. */
export type OpenFile = (path: string, line?: number) => void;

export type Lines = Pick<ReviewComment, 'path' | 'fromLine' | 'toLine'>;

/** The file and the lines of a comment. */
export function Place({ at }: { at: Lines }) {
  const slash = at.path.lastIndexOf('/') + 1;
  return (
    <>
      <code className={styles.path} title={at.path}>
        <span>{at.path.slice(0, slash)}</span>
        {at.path.slice(slash)}
      </code>
      {at.toLine !== null && <span className={styles.dim}>{lineLabel(at)}</span>}
    </>
  );
}

export function OpenInChanges({ onOpen }: { onOpen: () => void }) {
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
      onOpen={() => (line === null ? onOpenFile(thread.path) : onOpenFile(thread.path, line))}
    />
  );
}
