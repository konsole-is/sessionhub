import { useEffect, useRef, useState } from 'react';
import type { Session } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { Button } from '../../components/Button.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { clock, plural } from '../../components/format.ts';
import { shortcutLabels } from '../../platform.ts';
import styles from './Session.module.css';

function ArchiveDialog({
  session,
  active,
  childCount,
  onClose,
}: {
  session: Session;
  active: boolean;
  childCount: number;
  onClose: () => void;
}) {
  const archive = useAction();
  const children = `the ${plural(childCount, 'session')} it started`;
  const effect =
    active && childCount > 0
      ? `Archiving stops this session and ${children}.`
      : active
        ? 'Archiving stops this session.'
        : `Archiving also stops and archives ${children}.`;
  return (
    <Dialog label="Archive this session?" onClose={onClose} width={440}>
      <div className={styles.confirm}>
        <h2 className={styles.confirmTitle}>Archive this session?</h2>
        <p>{effect} An archived session leaves the sidebar, and sessionhub cannot undo this.</p>
        <div className={styles.confirmActions}>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            disabled={archive.busy}
            onClick={() =>
              void archive
                .run(() => request('sessions.archive', { sessionId: session.id }))
                .then((ok) => ok && onClose())
            }
          >
            Archive
          </Button>
        </div>
        <ErrorText error={archive.error} />
      </div>
    </Dialog>
  );
}

/** The title of a session, which a click renames, with its actions. */
export function SessionHeader({ session, childCount }: { session: Session; childCount: number }) {
  const [editing, setEditing] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const action = useAction();
  const titleButton = useRef<HTMLButtonElement>(null);
  const cancelRename = useRef(false);
  const refocusTitle = useRef(false);
  const active = session.state !== 'ended' && session.state !== 'archived';
  const id = { sessionId: session.id };
  const run = (perform: () => Promise<unknown>) => void action.run(perform);
  const meta = [
    childCount > 0 ? `Orchestrates ${plural(childCount, 'session')}` : null,
    session.agent,
    session.cwd,
    `since ${clock(session.createdAt)}`,
  ].filter(Boolean);

  useEffect(() => {
    if (editing || !refocusTitle.current) return;
    refocusTitle.current = false;
    titleButton.current?.focus();
  }, [editing]);

  return (
    <header className={styles.header}>
      <div className={styles.heading}>
        {editing ? (
          <input
            className={styles.titleInput}
            defaultValue={session.title}
            aria-label="Session title"
            autoFocus
            onBlur={(event) => {
              setEditing(false);
              if (cancelRename.current) {
                cancelRename.current = false;
                return;
              }
              const title = event.target.value.trim();
              if (title && title !== session.title)
                run(() => request('sessions.rename', { ...id, title }));
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' && event.key !== 'Escape') return;
              if (event.nativeEvent.isComposing) return;
              cancelRename.current = event.key === 'Escape';
              refocusTitle.current = true;
              event.currentTarget.blur();
            }}
          />
        ) : (
          <h1 className={styles.title}>
            <button
              ref={titleButton}
              type="button"
              className={styles.titleButton}
              title="Rename"
              onClick={() => setEditing(true)}
            >
              {session.title}
            </button>
          </h1>
        )}
        <span className={styles.meta}>{meta.join(' · ')}</span>
        <ErrorText error={action.error} />
      </div>
      <div className={styles.actions}>
        {active && !session.outside && (
          <Button
            shortcut={shortcutLabels().shell}
            disabled={action.busy}
            onClick={() => run(() => request('terminals.openShell', id))}
          >
            Shell
          </Button>
        )}
        <Button
          variant="ghost"
          disabled={action.busy}
          onClick={() => run(() => request('terminals.openExternal', id))}
        >
          External terminal
        </Button>
        {!active && !session.outside && (
          <Button disabled={action.busy} onClick={() => run(() => request('sessions.reopen', id))}>
            Reopen
          </Button>
        )}
        {active && !session.outside && (
          <Button
            variant="ghost"
            disabled={action.busy}
            onClick={() => run(() => request('sessions.stop', id))}
          >
            Stop
          </Button>
        )}
        <Button
          variant="ghost"
          disabled={action.busy}
          onClick={() =>
            active || childCount > 0
              ? setConfirmArchive(true)
              : run(() => request('sessions.archive', id))
          }
        >
          Archive
        </Button>
      </div>
      {confirmArchive && (
        <ArchiveDialog
          session={session}
          active={active}
          childCount={childCount}
          onClose={() => setConfirmArchive(false)}
        />
      )}
    </header>
  );
}
