import { useEffect, useRef, useState } from 'react';
import type { ArchivedWorktree } from '@sessionhub/protocol';
import { bridge, request } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { Button } from '../../components/Button.tsx';
import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import styles from './Settings.module.css';

type Target = Pick<ArchivedWorktree, 'sessionId' | 'path'>;

function failed(target: Target, error: unknown): ArchivedWorktree {
  return {
    ...target,
    branch: null,
    head: null,
    identity: null,
    pullRequest: null,
    eligible: false,
    removed: false,
    reason: error instanceof Error ? error.message : String(error),
  };
}

/** Reviews archived folders across repositories. No scan runs until the owner requests one. */
export function ArchivedWorktrees({ onCleanupStart }: { onCleanupStart?: () => void }) {
  const [rows, setRows] = useState<ArchivedWorktree[] | null>(null);
  const [selected, setSelected] = useState(new Set<string>());
  const [confirm, setConfirm] = useState(false);
  const [progress, setProgress] = useState('');
  const stopped = useRef(false);
  const action = useAction();
  const eligible = rows?.filter((row) => row.eligible) ?? [];
  const chosen = eligible.filter((row) => selected.has(row.sessionId));
  const removed = rows?.filter((row) => row.removed).length ?? 0;
  useEffect(
    () => () => {
      stopped.current = true;
    },
    [],
  );

  const scan = () =>
    void action.run(async () => {
      stopped.current = false;
      setProgress('Looking for worktrees…');
      setSelected(new Set());
      setRows(null);
      const targets = await request('worktrees.archived', {});
      setRows([]);
      for (const [index, target] of targets.entries()) {
        if (stopped.current) break;
        setProgress(`Checking ${index + 1} of ${targets.length}`);
        const result = await request('worktrees.checkArchived', {
          sessionId: target.sessionId,
        }).catch((error) => failed(target, error));
        setRows((previous) => [
          ...(previous ?? []),
          { ...result, path: result.path || target.path },
        ]);
      }
      setProgress(stopped.current ? 'Scan stopped.' : '');
    });
  const remove = () =>
    void action.run(async () => {
      onCleanupStart?.();
      stopped.current = false;
      setConfirm(false);
      setSelected(new Set());
      for (const [index, selection] of chosen.entries()) {
        if (stopped.current) break;
        setProgress(`Checking and removing ${index + 1} of ${chosen.length}`);
        const result = await request('worktrees.removeArchived', { selection }).catch((error) =>
          failed(selection, error),
        );
        setRows(
          (previous) =>
            previous?.map((row) => (row.sessionId === selection.sessionId ? result : row)) ?? null,
        );
      }
      setProgress(stopped.current ? 'Cleanup stopped.' : '');
    });

  return (
    <>
      <div className={styles.row}>
        <div className={styles.rowText} role="status">
          {progress && !action.error
            ? progress
            : rows
              ? `${rows.length} checked · ${eligible.length} eligible · ${removed} removed`
              : 'Check old worktrees in all repositories.'}
        </div>
        {action.busy ? (
          <Button
            onClick={() => {
              stopped.current = true;
              setProgress('Stopping after this folder…');
            }}
          >
            Stop
          </Button>
        ) : (
          <Button onClick={scan}>Scan archived sessions</Button>
        )}
      </div>
      <ErrorText error={action.error} />
      {rows && rows.length > 0 && (
        <>
          {!action.busy && eligible.length > 0 && (
            <div className={styles.row}>
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  setSelected(
                    chosen.length === eligible.length
                      ? new Set()
                      : new Set(eligible.map((row) => row.sessionId)),
                  )
                }
              >
                {chosen.length === eligible.length ? 'Clear selection' : 'Select all eligible'}
              </Button>
              <Button
                size="sm"
                variant="danger"
                disabled={!chosen.length}
                onClick={() => setConfirm(true)}
              >
                Remove selected ({chosen.length})
              </Button>
            </div>
          )}
          <ul className={styles.archivedWorktrees}>
            {rows.map((row) => (
              <li key={row.sessionId}>
                <input
                  type="checkbox"
                  aria-label={row.path}
                  disabled={action.busy || !row.eligible}
                  checked={selected.has(row.sessionId)}
                  onChange={() =>
                    setSelected((previous) => {
                      const next = new Set(previous);
                      if (next.has(row.sessionId)) next.delete(row.sessionId);
                      else next.add(row.sessionId);
                      return next;
                    })
                  }
                />
                <div>
                  <div>{row.path}</div>
                  <div className={styles.hint}>
                    {row.branch}
                    {row.pullRequest && (
                      <>
                        {' '}
                        ·{' '}
                        <a
                          href={row.pullRequest}
                          onClick={(event) => {
                            event.preventDefault();
                            if (row.pullRequest) void bridge().openUrl(row.pullRequest);
                          }}
                        >
                          #{row.pullRequest.match(/\/pull\/(\d+)/)?.[1]}
                        </a>
                      </>
                    )}
                  </div>
                  <div className={row.eligible || row.removed ? styles.hint : styles.warning}>
                    {row.reason}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {confirm && (
        <ConfirmDialog
          title={`Remove ${chosen.length} ${chosen.length === 1 ? 'worktree' : 'worktrees'}?`}
          icon="folder"
          confirm="Remove"
          variant="danger"
          busy={action.busy}
          error={null}
          onClose={() => setConfirm(false)}
          onConfirm={remove}
        >
          <p>
            Sessionhub will check each folder again and delete it with its generated files. Local
            and remote branches stay. Closing Settings stops cleanup after the current folder.
          </p>
          <ul className={styles.archivedWorktrees}>
            {chosen.map((row) => (
              <li key={row.sessionId}>{row.path}</li>
            ))}
          </ul>
        </ConfirmDialog>
      )}
    </>
  );
}
