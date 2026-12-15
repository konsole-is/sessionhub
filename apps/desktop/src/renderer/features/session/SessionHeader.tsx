import { useEffect, useId, useRef, useState } from 'react';
import type { Session } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { Button } from '../../components/Button.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { isLive } from '../../components/sessionState.ts';
import { clock, plural } from '../../components/format.ts';
import { useShortcuts } from '../../keys/useShortcuts.ts';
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
  const effectId = useId();
  // The daemon archives the sessions this one started, and the sessions they started, ended or not.
  const effect =
    active && childCount > 0
      ? 'Archiving stops this session and every session it started, and archives them all.'
      : active
        ? 'Archiving stops this session and archives it.'
        : 'Archiving also stops and archives every session that this session started.';
  return (
    <Dialog
      label="Archive this session?"
      describedBy={effectId}
      onClose={onClose}
      busy={archive.busy}
      width={440}
    >
      <div className={styles.confirm}>
        <h2 className={styles.confirmTitle}>Archive this session?</h2>
        <p id={effectId}>
          {effect} An archived session leaves the sidebar, and sessionhub cannot undo this.
        </p>
        <div className={styles.confirmActions}>
          <Button
            variant="ghost"
            aria-disabled={archive.busy}
            onClick={() => !archive.busy && onClose()}
          >
            Cancel
          </Button>
          <Button
            variant="danger"
            aria-disabled={archive.busy}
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

/** The shell request of the selected session, shared by the Shell button and its shortcut. */
export interface ShellControl {
  busy: boolean;
  error: string | null;
  open: () => void;
}

/** The title of a session, which a click renames, with its actions. */
export function SessionHeader({
  session,
  childCount,
  shell,
}: {
  session: Session;
  childCount: number;
  shell: ShellControl;
}) {
  const shortcuts = useShortcuts();
  const [editing, setEditing] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const action = useAction();
  const rename = useAction();
  // The title that the owner typed, shown until the session reports a new title, and kept after a failure.
  const [draft, setDraft] = useState<{ text: string; from: string } | null>(null);
  const [actionName, setActionName] = useState('');
  const titleButton = useRef<HTMLButtonElement>(null);
  const cancelRename = useRef(false);
  const refocusTitle = useRef(false);
  const active = isLive(session);
  if (draft && !rename.busy && !editing && session.title !== draft.from) setDraft(null);
  const title = draft && session.title === draft.from ? draft.text : session.title;
  const id = { sessionId: session.id };
  const run = (name: string, perform: () => Promise<unknown>) => {
    if (action.busy) return;
    setActionName(name);
    void action.run(perform);
  };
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
            defaultValue={title}
            aria-label="Session title"
            autoFocus
            onBlur={(event) => {
              setEditing(false);
              if (cancelRename.current) {
                cancelRename.current = false;
                setDraft(null);
                return;
              }
              const typed = event.target.value.trim();
              if (!typed || typed === session.title) {
                setDraft(null);
                return;
              }
              setDraft({ text: typed, from: session.title });
              void rename
                .run(() => request('sessions.rename', { ...id, title: typed }))
                .then((ok) => ok || setEditing(true));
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
          <h1 className={styles.title} aria-label={title}>
            <button
              ref={titleButton}
              type="button"
              className={styles.titleButton}
              title="Rename"
              aria-label={`Rename ${title}`}
              aria-disabled={rename.busy}
              onClick={() => !rename.busy && setEditing(true)}
            >
              {title}
            </button>
          </h1>
        )}
        <span className={styles.meta}>{meta.join(' · ')}</span>
        <ErrorText error={rename.error && `Rename: ${rename.error}`} />
        <ErrorText error={shell.error && `Shell: ${shell.error}`} />
        <ErrorText error={action.error && `${actionName}: ${action.error}`} />
      </div>
      <div className={styles.actions}>
        {active && !session.outside && (
          <Button
            shortcut={shortcuts.label('shell')}
            aria-disabled={shell.busy}
            onClick={shell.open}
          >
            Shell
          </Button>
        )}
        <Button
          variant="ghost"
          aria-disabled={action.busy}
          onClick={() => run('External terminal', () => request('terminals.openExternal', id))}
        >
          External terminal
        </Button>
        {!active && !session.outside && (
          <Button
            aria-disabled={action.busy}
            onClick={() => run('Reopen', () => request('sessions.reopen', id))}
          >
            Reopen
          </Button>
        )}
        {active && !session.outside && (
          <Button
            variant="ghost"
            aria-disabled={action.busy}
            onClick={() => run('Stop', () => request('sessions.stop', id))}
          >
            Stop
          </Button>
        )}
        <Button
          variant="ghost"
          aria-disabled={action.busy}
          onClick={() => {
            if (action.busy) return;
            if (active || childCount > 0) setConfirmArchive(true);
            else run('Archive', () => request('sessions.archive', id));
          }}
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
