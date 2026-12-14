import { useState } from 'react';
import type { Change, ChangeFile, Thread, Workspace } from '@sessionhub/protocol';
import { Badge } from '../../components/Badge.tsx';
import { Icon } from '../../components/Icon.tsx';
import { basename } from '../../components/format.ts';
import styles from './Changes.module.css';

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
  workspace,
  file,
  threads,
  selected,
  onSelect,
}: {
  workspace: Workspace;
  file: ChangeFile;
  threads: Thread[];
  selected: boolean;
  onSelect: () => void;
}) {
  const diff = workspace.diff.find((candidate) => candidate.path === file.path);
  const open = threads.filter(
    (thread) => thread.root === workspace.root && thread.path === file.path && !thread.resolved,
  ).length;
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
        {diff && (
          <span className={styles.navStat}>
            <span className={styles.plus}>+{diff.additions}</span>{' '}
            <span className={styles.minus}>-{diff.deletions}</span>
          </span>
        )}
      </button>
    </li>
  );
}

function ChangeGroup(props: {
  workspace: Workspace;
  change: Change;
  threads: Thread[];
  selected: FileRef | null;
  onSelect: (file: FileRef) => void;
}) {
  const { workspace, change, threads, selected, onSelect } = props;
  const [showFolded, setShowFolded] = useState(false);
  // Files that the base branch already has are not this session's work: they start folded.
  const [open, setOpen] = useState(change.kind !== 'landed');
  const main = change.files.filter((file) => !folded(file));
  const rest = change.files.filter(folded);
  const row = (file: ChangeFile) => (
    <FileRow
      key={file.path}
      workspace={workspace}
      file={file}
      threads={threads}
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
  return (
    <nav className={styles.nav} aria-label="Changed files">
      {workspaces.map((workspace) => (
        <section key={workspace.root}>
          {workspaces.length > 1 && <h3 className={styles.navWorkspace}>{workspace.name}</h3>}
          {workspace.baseRef && (
            <p className={styles.navBase} title={workspace.base ?? undefined}>
              against {workspace.baseRef.replace(/^origin\//, '')}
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
                  threads={threads}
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
