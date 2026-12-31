import { useCallback, useId, useState, type FormEvent } from 'react';
import { RpcError, type Project, type Session } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { useAction, type Action } from '../../api/useAction.ts';
import { useRestartHint } from '../restart/hint.ts';
import { Button } from '../../components/Button.tsx';
import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import { Dialog, DialogActions } from '../../components/Dialog.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import styles from './ProjectDialogs.module.css';

/** A project request whose error, from a daemon of a release before projects, says how to restart it. */
function useProjectAction(unsupported = 'This daemon does not know projects yet.'): Action {
  const action = useAction();
  const hint = useRestartHint();
  const [older, setOlder] = useState(false);
  const { run: runAction } = action;
  const run = useCallback(
    (perform: () => Promise<unknown>) => {
      setOlder(false);
      return runAction(() =>
        perform().catch((error: unknown) => {
          if (error instanceof RpcError && error.code === 'unknown_method') setOlder(true);
          throw error;
        }),
      );
    },
    [runAction],
  );
  const error = older && action.error ? `${unsupported} ${hint} Then try again.` : action.error;
  return { busy: action.busy, error, run };
}

export function RenameProjectDialog({
  project,
  onClose,
}: {
  project: Project;
  onClose: () => void;
}) {
  const rename = useProjectAction('This daemon cannot rename projects yet.');
  const [name, setName] = useState(project.name);
  const typed = name.trim();
  const blocked = rename.busy || !typed;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (blocked) return;
    if (typed === project.name) {
      onClose();
      return;
    }
    void rename
      .run(() => request('projects.rename', { projectId: project.id, name: typed }))
      .then((ok) => ok && onClose());
  };
  return (
    <Dialog label="Rename project" onClose={onClose} busy={rename.busy} width={440}>
      <form className={styles.body} onSubmit={submit}>
        <h2 className={styles.title}>Rename project</h2>
        <label className={styles.field}>
          <span>Project name</span>
          <input
            value={name}
            maxLength={200}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <DialogActions>
          <Button
            variant="ghost"
            aria-disabled={rename.busy}
            onClick={() => !rename.busy && onClose()}
          >
            Cancel
          </Button>
          <Button type="submit" variant="primary" aria-disabled={blocked}>
            Rename
          </Button>
        </DialogActions>
        <ErrorText error={rename.error} />
      </form>
    </Dialog>
  );
}

export function DeleteProjectDialog({
  project,
  count,
  onClose,
  onDeleted,
}: {
  project: Project;
  count: number;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const remove = useProjectAction('This daemon cannot delete projects yet.');
  return (
    <ConfirmDialog
      title={`Delete “${project.name}”?`}
      icon="warning"
      confirm="Delete project"
      variant="danger"
      busy={remove.busy}
      error={remove.error}
      onClose={onClose}
      onConfirm={() => {
        void remove
          .run(() => request('projects.delete', { projectId: project.id }))
          .then((ok) => {
            if (ok) onDeleted();
          });
      }}
    >
      <p>This permanently deletes the project, its plan and its history. You cannot undo this.</p>
      {count > 0 && (
        <p>
          {count === 1 ? '1 session will' : `${count} sessions will`} move out of the project.
          Running sessions will keep running.
        </p>
      )}
    </ConfirmDialog>
  );
}

/** Puts a session that is in no project into the project that the owner picks. */
export function AddToProjectDialog({
  session,
  projects,
  onClose,
}: {
  session: Session;
  projects: Project[];
  onClose: () => void;
}) {
  const add = useProjectAction();
  const effectId = useId();
  const [projectId, setProjectId] = useState(projects[0]?.id ?? '');
  const title = `Add ${session.title} to a project`;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (add.busy || !projectId) return;
    void add
      .run(() => request('projects.addSession', { projectId, sessionId: session.id }))
      .then((ok) => ok && onClose());
  };
  return (
    <Dialog label={title} describedBy={effectId} onClose={onClose} busy={add.busy} width={440}>
      <form className={styles.body} onSubmit={submit}>
        <h2 className={styles.title}>{title}</h2>
        <p id={effectId}>
          The session can then take steps of the project plan. Its phases and its history stay as
          they are.
        </p>
        <label className={styles.field}>
          <span>Project</span>
          <select value={projectId} onChange={(event) => setProjectId(event.target.value)}>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        </label>
        <DialogActions>
          <Button variant="ghost" aria-disabled={add.busy} onClick={() => !add.busy && onClose()}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" aria-disabled={add.busy || !projectId}>
            Add
          </Button>
        </DialogActions>
        <ErrorText error={add.error} />
      </form>
    </Dialog>
  );
}

/**
 * Makes a project. From a session, the session joins, and each of its phases becomes a step that
 * it holds. Without one, the project starts empty.
 */
export function NewProjectDialog({ session, onClose }: { session?: Session; onClose: () => void }) {
  const create = useProjectAction();
  const effectId = useId();
  const [name, setName] = useState(session?.title ?? '');
  const title = session ? `New project from ${session.title}` : 'New project';
  const blocked = create.busy || !name.trim();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (blocked) return;
    void create
      .run(() =>
        request('projects.create', {
          name: name.trim(),
          ...(session ? { fromSessionId: session.id } : {}),
        }),
      )
      .then((ok) => ok && onClose());
  };
  return (
    <Dialog label={title} describedBy={effectId} onClose={onClose} busy={create.busy} width={440}>
      <form className={styles.body} onSubmit={submit}>
        <h2 className={styles.title}>{title}</h2>
        <p id={effectId}>
          {session
            ? 'Each phase of this session becomes a step of the project plan, held by this session.'
            : 'The project starts with no sessions and an empty plan. To add a session, use Add to project in the More menu of the session.'}
        </p>
        <label className={styles.field}>
          <span>Project name</span>
          <input
            value={name}
            maxLength={200}
            autoFocus
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <DialogActions>
          <Button
            variant="ghost"
            aria-disabled={create.busy}
            onClick={() => !create.busy && onClose()}
          >
            Cancel
          </Button>
          <Button type="submit" variant="primary" aria-disabled={blocked}>
            Create
          </Button>
        </DialogActions>
        <ErrorText error={create.error} />
      </form>
    </Dialog>
  );
}
