import { useEffect, useId, useImperativeHandle, useRef, useState, type Ref } from 'react';
import type { Session } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { useReview } from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';
import { Button } from '../../components/Button.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { isLive } from '../../components/sessionState.ts';
import { when, plural } from '../../components/format.ts';
import { useFocusZone } from '../../keys/FocusZones.tsx';
import type { LetterId } from '../../keys/shortcuts-map.ts';
import { useShortcuts } from '../../keys/useShortcuts.ts';
import { MoreMenu, type MenuItem } from './MoreMenu.tsx';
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
  // The drafts of a review session are not sent anywhere, so archiving loses them.
  const review = useReview(session.id, Boolean(session.review));
  const drafts = review.data?.comments.filter((comment) => comment.state === 'draft').length ?? 0;
  // Until the review answers, the dialog cannot tell whether drafts would be lost.
  const loading = Boolean(session.review) && review.isPending && !review.isError;
  const title = drafts > 0 ? 'Archive this review?' : `Archive ${session.title}?`;
  // The daemon archives the sessions this one started, and the sessions they started, ended or not.
  const effect =
    active && childCount > 0
      ? 'Archiving stops this session and every session it started, and archives them all.'
      : active
        ? 'Archiving stops this session and archives it.'
        : childCount > 0
          ? 'Archiving also stops and archives every session that this session started.'
          : 'This session ended.';
  return (
    <Dialog label={title} describedBy={effectId} onClose={onClose} busy={archive.busy} width={440}>
      <div className={styles.confirm}>
        <h2 className={styles.confirmTitle}>{title}</h2>
        {drafts > 0 && (
          <p>
            Its {plural(drafts, 'draft comment')} {drafts === 1 ? 'is' : 'are'} not sent and will be
            lost.
          </p>
        )}
        {session.review && review.isError && (
          <>
            <ErrorText error={review.error.message} />
            <p>
              sessionhub could not read the review. Its draft comments, if it has any, are not sent
              and will be lost.
            </p>
          </>
        )}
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
            aria-disabled={archive.busy || loading}
            onClick={() => {
              if (loading) return;
              void archive
                .run(() => request('sessions.archive', { sessionId: session.id }))
                .then((ok) => ok && onClose());
            }}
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

/**
 * The actions of the session header, for the shortcuts. Each shows its error in the header.
 * askArchive always asks before it archives. stopOrReopen does nothing for a session that runs
 * outside sessionhub. closeMenu gives the focus to the More button when the menu was open, so
 * call it before an action that moves the focus.
 */
export interface SessionActions {
  openEditor(): void;
  openExternal(): void;
  startRename(): void;
  askArchive(): void;
  stopOrReopen(): void;
  closeMenu(): void;
}

/** The title of a session, which a click renames, with its actions. */
export function SessionHeader({
  session,
  childCount,
  shell,
  actions,
  onOpenSettings,
}: {
  session: Session;
  childCount: number;
  shell: ShellControl;
  actions?: Ref<SessionActions>;
  onOpenSettings: () => void;
}) {
  const shortcuts = useShortcuts();
  const [editing, setEditing] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const moreButton = useRef<HTMLButtonElement>(null);
  const headingZone = useRef<HTMLDivElement>(null);
  const buttonsZone = useRef<HTMLDivElement>(null);
  useFocusZone({ kind: 'name' }, headingZone);
  useFocusZone({ kind: 'buttons' }, buttonsZone);
  const letter = (id: LetterId) => shortcuts.map.get(id)?.text;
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
  const sessionActions: SessionActions = {
    openEditor: () => run('Open in editor', () => request('sessions.openInEditor', id)),
    openExternal: () => run('External terminal', () => request('terminals.openExternal', id)),
    startRename: () => !rename.busy && setEditing(true),
    askArchive: () => !action.busy && setConfirmArchive(true),
    stopOrReopen: () => {
      if (session.outside) return;
      if (active) run('Stop', () => request('sessions.stop', id));
      else run('Reopen', () => request('sessions.reopen', id));
    },
    closeMenu: () => {
      if (!menuOpen) return;
      setMenuOpen(false);
      moreButton.current?.focus();
    },
  };
  useImperativeHandle(actions, () => sessionActions);
  const menuItems: MenuItem[] = [
    {
      id: 'editor',
      label: 'Open in editor',
      keys: shortcuts.label('editor'),
      letter: letter('letterEditor'),
      onSelect: sessionActions.openEditor,
      disabled: action.busy,
    },
    {
      id: 'external',
      label: 'External terminal',
      keys: shortcuts.label('external'),
      letter: letter('letterExternal'),
      onSelect: sessionActions.openExternal,
      disabled: action.busy,
    },
    {
      id: 'rename',
      label: 'Rename',
      keys: shortcuts.label('rename'),
      letter: letter('letterRename'),
      onSelect: sessionActions.startRename,
      disabled: rename.busy,
    },
    ...(session.outside
      ? []
      : [
          {
            id: 'stopOrReopen',
            label: active ? 'Stop' : 'Reopen',
            keys: shortcuts.label('stop'),
            letter: letter('letterStop'),
            onSelect: sessionActions.stopOrReopen,
            disabled: action.busy,
          },
        ]),
    {
      id: 'archive',
      label: 'Archive',
      keys: shortcuts.label('archive'),
      letter: letter('letterArchive'),
      onSelect: sessionActions.askArchive,
      disabled: action.busy,
    },
    {
      id: 'settings',
      label: 'Settings',
      keys: shortcuts.label('settings'),
      onSelect: onOpenSettings,
      dividerBefore: true,
    },
  ];
  const meta = [
    childCount > 0 ? `Orchestrates ${plural(childCount, 'session')}` : null,
    session.agent,
    session.cwd,
    `since ${when(session.createdAt)}`,
  ].filter(Boolean);

  useEffect(() => {
    if (editing || !refocusTitle.current) return;
    refocusTitle.current = false;
    titleButton.current?.focus();
  }, [editing]);

  return (
    <header className={styles.header}>
      <div ref={headingZone} className={styles.heading}>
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
      <div ref={buttonsZone} className={styles.actions}>
        {active && !session.outside && (
          <Button
            shortcut={shortcuts.label('shell')}
            aria-disabled={shell.busy}
            onClick={shell.open}
          >
            Shell
          </Button>
        )}
        <MoreMenu
          items={menuItems}
          open={menuOpen}
          onOpenChange={setMenuOpen}
          buttonRef={moreButton}
        />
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
