import { useMemo, useState } from 'react';
import type { Change, ChangeFile, DiffFile, Thread, Workspace } from '@sessionhub/protocol';
import { bridge } from '../../api/bridge.ts';
import { Badge } from '../../components/Badge.tsx';
import { Icon } from '../../components/Icon.tsx';
import { basename } from '../../components/format.ts';
import { DiffStat } from './DiffStat.tsx';
import { fileKey } from './threads.ts';
import styles from './Changes.module.css';

const prStateLabel: Record<NonNullable<Workspace['pullRequest']>['state'], string> = {
  open: 'open',
  draft: 'draft',
  merged: 'merged',
  closed: 'closed',
};

export interface FileRef {
  root: string;
  path: string;
}

interface FileNavProps {
  workspaces: Workspace[];
  threads: Thread[];
  selected: FileRef | null;
  onSelect: (file: FileRef) => void;
}

const folded = (file: ChangeFile) => file.role === 'generated' || file.role === 'mechanical';

function FileRow({
  file,
  diff,
  open,
  selected,
  onSelect,
}: {
  file: ChangeFile;
  diff: DiffFile | undefined;
  /** How many unresolved threads the file has. */
  open: number;
  selected: boolean;
  onSelect: () => void;
}) {
  const dir = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/') + 1) : '';
  return (
    <li>
      <button
        type="button"
        className={styles.navFile}
        aria-current={selected ? 'true' : undefined}
        onClick={onSelect}
        title={file.path}
      >
        <span className={styles.navCheck}>{file.reviewed && <Icon name="check" size={12} />}</span>
        <span className={styles.navPath}>
          <span className={styles.navDir}>{dir}</span>
          {basename(file.path)}
        </span>
        {open > 0 && <Badge tone="attention">{open}</Badge>}
        {diff && <DiffStat additions={diff.additions} deletions={diff.deletions} />}
      </button>
    </li>
  );
}

function ChangeGroup(props: {
  workspace: Workspace;
  change: Change;
  diffs: Map<string, DiffFile>;
  openThreads: Map<string, number>;
  selected: FileRef | null;
  onSelect: (file: FileRef) => void;
}) {
  const { workspace, change, diffs, openThreads, selected, onSelect } = props;
  const [showFolded, setShowFolded] = useState(false);
  // Files that the base branch already has are not this session's work: they start folded.
  const [open, setOpen] = useState(change.kind !== 'landed');
  const main = change.files.filter((file) => !folded(file));
  const rest = change.files.filter(folded);
  const row = (file: ChangeFile) => (
    <FileRow
      key={file.path}
      file={file}
      diff={diffs.get(file.path)}
      open={openThreads.get(fileKey(workspace.root, file.path)) ?? 0}
      selected={selected?.root === workspace.root && selected.path === file.path}
      onSelect={() => onSelect({ root: workspace.root, path: file.path })}
    />
  );
  return (
    <li className={styles.navChange} data-kind={change.kind}>
      {change.kind === 'landed' ? (
        <button
          type="button"
          className={styles.navChangeTitle}
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          title={change.summary}
        >
          {change.title}
          <Badge>{change.files.length}</Badge>
        </button>
      ) : (
        <div className={styles.navChangeTitle}>
          {change.title}
          {change.tooBig && <Badge tone="attention">too big to review well</Badge>}
        </div>
      )}
      {open && change.kind === 'landed' && <p className={styles.navNote}>{change.summary}</p>}
      {open && <ul>{main.map(row)}</ul>}
      {open && rest.length > 0 && (
        <>
          <button
            type="button"
            className={styles.navFolded}
            onClick={() => setShowFolded(!showFolded)}
            aria-expanded={showFolded}
          >
            {rest.length} generated or mechanical {rest.length === 1 ? 'file' : 'files'}
          </button>
          {showFolded && <ul>{rest.map(row)}</ul>}
        </>
      )}
    </li>
  );
}

/** The changes of each folder of the session, each with its files. */
export function FileNav({ workspaces, threads, selected, onSelect }: FileNavProps) {
  const openThreads = useMemo(() => {
    const counts = new Map<string, number>();
    for (const thread of threads) {
      if (thread.resolved) continue;
      const key = fileKey(thread.root, thread.path);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }, [threads]);
  const diffsByRoot = useMemo(
    () =>
      new Map(
        workspaces.map((workspace) => [
          workspace.root,
          new Map(workspace.diff.map((diff) => [diff.path, diff])),
        ]),
      ),
    [workspaces],
  );
  return (
    <nav className={styles.nav} aria-label="Changed files" tabIndex={-1}>
      {workspaces.map((workspace) => (
        <section key={workspace.root}>
          {workspaces.length > 1 && <h3 className={styles.navWorkspace}>{workspace.name}</h3>}
          {(workspace.baseRef || workspace.pullRequest) && (
            <p className={styles.navBase}>
              {workspace.baseRef && (
                <span title={workspace.base ?? undefined}>
                  against {workspace.baseRef.replace(/^origin\//, '')}
                </span>
              )}
              {workspace.pullRequest && (
                <>
                  {workspace.baseRef && ' · '}
                  <a
                    href={workspace.pullRequest.url}
                    onClick={(event) => {
                      event.preventDefault();
                      void bridge().openUrl(workspace.pullRequest!.url);
                    }}
                  >
                    #{workspace.pullRequest.number}
                  </a>{' '}
                  {prStateLabel[workspace.pullRequest.state]}
                </>
              )}
            </p>
          )}
          {workspace.changes.length === 0 ? (
            <p className={styles.muted}>
              {workspace.isGit ? 'No changes against the base branch.' : 'Not a git repository.'}
            </p>
          ) : (
            <ul>
              {workspace.changes.map((change) => (
                <ChangeGroup
                  key={change.id}
                  workspace={workspace}
                  change={change}
                  diffs={diffsByRoot.get(workspace.root)!}
                  openThreads={openThreads}
                  selected={selected}
                  onSelect={onSelect}
                />
              ))}
            </ul>
          )}
        </section>
      ))}
    </nav>
  );
}
