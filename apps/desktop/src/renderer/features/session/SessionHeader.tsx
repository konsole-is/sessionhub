import { useEffect, useId, useImperativeHandle, useRef, useState, type Ref } from 'react';
import type { Feature, Session } from '@sessionhub/protocol';
import { bridge, request } from '../../api/bridge.ts';
import { useProjects, useReview } from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';
import { useConnection } from '../../api/useConnection.ts';
import { Button } from '../../components/Button.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { isLive } from '../../components/sessionState.ts';
import { when, plural } from '../../components/format.ts';
import { useFocusZone } from '../../keys/FocusZones.tsx';
import type { LetterId } from '../../keys/shortcuts-map.ts';
import { useShortcuts } from '../../keys/useShortcuts.ts';
import { AddToProjectDialog, NewProjectDialog } from '../projects/ProjectDialogs.tsx';
import { MoreMenu, type MenuItem } from './MoreMenu.tsx';
import styles from './Session.module.css';

/**
 * Asks before it archives the session. While sessions below it still run, it also asks
 * whether to keep them, which is the default, or to stop and archive them too.
 */
function ArchiveDialog({
  session,
  active,
  childCount,
  runningBelow,
  onClose,
}: {
  session: Session;
  active: boolean;
  childCount: number;
  runningBelow: number;
  onClose: () => void;
}) {
  const archive = useAction();
  const effectId = useId();
  const [choice, setChoice] = useState<'keep' | 'archive'>('keep');
  // Null until the main process answers. A daemon from before the choice stops the sessions
  // below whatever the app sends, so the dialog offers the choice only when the daemon keeps it.
  // A new connection can be to another daemon, so the dialog asks again after each one.
  const { epoch } = useConnection();
  const [answer, setAnswer] = useState<{ epoch: number; keeps: boolean } | null>(null);
  const keeps = answer?.epoch === epoch ? answer.keeps : null;
  useEffect(() => {
    let live = true;
    const feature: Feature = 'archive-keeps-running';
    void bridge()
      .daemonInfo()
      .then((info) => live && setAnswer({ epoch, keeps: info.features.includes(feature) }));
    return () => {
      live = false;
    };
  }, [epoch]);
  const asks = runningBelow > 0 && keeps === true;
  const waits = runningBelow > 0 && keeps === null;
  const count =
    runningBelow === 1
      ? '1 session that this session started still runs.'
      : `${runningBelow} sessions that this session started still run.`;
  const own = active ? 'Archiving stops this session and archives it.' : 'This session ended.';
  // The drafts of a review session are not sent anywhere, so archiving loses them.
  const review = useReview(session.id, Boolean(session.review));
  const drafts = review.data?.comments.filter((comment) => comment.state === 'draft').length ?? 0;
  // Until the review answers, the dialog cannot tell whether drafts would be lost.
  const loading = Boolean(session.review) && review.isPending && !review.isError;
  const title = drafts > 0 ? 'Archive this review?' : `Archive ${session.title}?`;
  const blocked = archive.busy || waits || loading;
  const effect =
    runningBelow > 0 || childCount === 0
      ? own
      : `${own} Archiving also archives the ended sessions that this session started.`;
  const options = [
    ['keep', 'Keep them running. They stay in the sidebar without this session.'],
    ['archive', 'Stop and archive them too.'],
  ] as const;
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
        {asks && (
          <fieldset className={styles.confirmChoice} disabled={archive.busy}>
            <legend>{count}</legend>
            {options.map(([value, label]) => (
              <label key={value}>
                <input
                  type="radio"
                  name="running"
                  checked={choice === value}
                  onChange={() => setChoice(value)}
                />
                {label}
              </label>
            ))}
          </fieldset>
        )}
        {runningBelow > 0 && keeps === false && (
          <p>
            {count} Archiving stops and archives them too, because the daemon that runs is older
            than the app and cannot keep them.
          </p>
        )}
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
            aria-disabled={blocked}
            onClick={() =>
              !blocked &&
              void archive
                .run(() =>
                  request('sessions.archive', {
                    sessionId: session.id,
                    running: asks ? choice : 'archive',
                  }),
                )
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

/**
 * The project items of the More menu: "Remove from project" for a project session, else
 * "Add to project" when a project exists and "New project from this session". None for a
 * session from a daemon without projects, which leaves `projectId` out.
 */
function projectItems(
  session: Session,
  projectsExist: boolean,
  actions: { add: () => void; create: () => void; remove: () => void; busy: boolean },
): MenuItem[] {
  if (session.projectId === undefined) return [];
  const item = (id: string, label: string, onSelect: () => void, dividerBefore = false) => ({
    id,
    label,
    keys: '',
    onSelect,
    disabled: actions.busy,
    dividerBefore,
  });
  if (session.projectId !== null)
    return [item('removeFromProject', 'Remove from project', actions.remove, true)];
  return [
    ...(projectsExist ? [item('addToProject', 'Add to project', actions.add, true)] : []),
    item('newProject', 'New project from this session', actions.create, !projectsExist),
  ];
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
  runningBelow,
  shell,
  actions,
  onOpenSettings,
}: {
  session: Session;
  childCount: number;
  /** The number of live sessions below this one, at every level. */
  runningBelow: number;
  shell: ShellControl;
  actions?: Ref<SessionActions>;
  onOpenSettings: () => void;
}) {
  const shortcuts = useShortcuts();
  const [editing, setEditing] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [projectDialog, setProjectDialog] = useState<'add' | 'new' | null>(null);
  const projects = useProjects();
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
    ...projectItems(session, projects.length > 0, {
      add: () => setProjectDialog('add'),
      create: () => setProjectDialog('new'),
      remove: () =>
        run('Remove from project', () =>
          request('projects.removeSession', { sessionId: session.id }),
        ),
      busy: action.busy,
    }),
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
          runningBelow={runningBelow}
          onClose={() => setConfirmArchive(false)}
        />
      )}
      {projectDialog === 'add' && (
        <AddToProjectDialog
          session={session}
          projects={projects}
          onClose={() => setProjectDialog(null)}
        />
      )}
      {projectDialog === 'new' && (
        <NewProjectDialog session={session} onClose={() => setProjectDialog(null)} />
      )}
    </header>
  );
}
