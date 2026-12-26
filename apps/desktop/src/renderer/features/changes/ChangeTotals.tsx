import { useEffect, useId, useMemo, useState } from 'react';
import type { Workspace } from '@sessionhub/protocol';
import { plural } from '../../components/format.ts';
import { dialogOrInboxOpen } from '../../components/Dialog.tsx';
import { isInOpenPopup, isTerminal, isTextField } from '../../shortcuts.ts';
import { DiffStat } from './DiffStat.tsx';
import { lineTotals, type KindTotal, type LineKind } from './totals.ts';
import styles from './ChangeTotals.module.css';

const labels: Record<LineKind, string> = {
  production: 'Production code',
  tests: 'Tests',
  other: 'Other',
};

/** A line whose parts show how the added lines split into kinds. */
function Mix({ kinds }: { kinds: KindTotal[] }) {
  return (
    <span className={styles.mix} aria-hidden="true">
      {kinds
        .filter(({ additions }) => additions > 0)
        .map(({ kind, additions }) => (
          <span key={kind} data-kind={kind} style={{ flexGrow: additions }} />
        ))}
    </span>
  );
}

/** How long the pointer rests on an entry before its table opens, so crossing the strip opens none. */
const REST_MS = 300;

/**
 * One folder of the strip. Its table opens when the pointer stops on the entry or the keyboard
 * focuses it, and stays open while the pointer is on the table.
 */
function Entry({
  workspace,
  current,
  onOpen,
}: {
  workspace: Workspace;
  current: boolean;
  onOpen: () => void;
}) {
  const id = useId();
  const [pointer, setPointer] = useState<'waits' | 'rests' | null>(null);
  const [focused, setFocused] = useState(false);
  const open = focused || pointer === 'rests';
  const close = () => {
    setPointer(null);
    setFocused(false);
  };
  useEffect(() => {
    if (pointer !== 'waits') return;
    const timer = setTimeout(() => setPointer('rests'), REST_MS);
    return () => clearTimeout(timer);
  }, [pointer]);
  useEffect(() => {
    if (!open) return;
    // In the capture phase, so that Escape closes the table and does nothing else.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      if (isTerminal(event.target) || isTextField(event.target)) return;
      if (isInOpenPopup(event.target) || dialogOrInboxOpen()) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open]);
  const { additions, deletions, kinds, uncounted } = useMemo(
    () => lineTotals(workspace),
    [workspace],
  );
  return (
    <li
      className={styles.entry}
      onPointerEnter={() => setPointer('waits')}
      onPointerLeave={() => setPointer(null)}
    >
      <button
        type="button"
        className={styles.folder}
        aria-current={current ? 'true' : undefined}
        aria-describedby={id}
        onFocus={(event) => {
          if (event.target.matches(':focus-visible')) setFocused(true);
        }}
        onBlur={() => setFocused(false)}
        onClick={() => {
          close();
          onOpen();
        }}
      >
        {workspace.pullRequest && <span>#{workspace.pullRequest.number}</span>}{' '}
        <span className={styles.name}>{workspace.name}</span>{' '}
        <DiffStat additions={additions} deletions={deletions} />{' '}
        {uncounted > 0 && <span>incomplete</span>}
        <Mix kinds={kinds} />
      </button>
      <div className={styles.breakdown} role="tooltip" id={id} hidden={!open}>
        <table>
          <tbody>
            {kinds.map(({ kind, files, additions, deletions }) => (
              <tr key={kind}>
                <th scope="row">
                  <span className={styles.key} data-kind={kind} />
                  {labels[kind]}
                </th>
                <td>
                  <DiffStat additions={additions} deletions={deletions} />
                </td>
                <td>{plural(files, 'file')}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {uncounted > 0 && <p>{plural(uncounted, 'file is', 'files are')} too large to count</p>}
      </div>
    </li>
  );
}

/**
 * A strip with one entry for each folder that has changes: its pull request and the lines that it
 * adds and deletes, with the lines of each kind in a table. It shows nothing when no folder has
 * changes.
 */
export function ChangeTotals({
  workspaces,
  current,
  onOpen,
}: {
  workspaces: Workspace[];
  /** The root of the folder that holds the open file. */
  current: string | null;
  onOpen: (workspace: Workspace) => void;
}) {
  const changed = workspaces.filter((workspace) => workspace.diff.length > 0);
  if (changed.length === 0) return null;
  return (
    <ul className={styles.strip} aria-label="Total changes" data-part data-part-header>
      {changed.map((workspace) => (
        <Entry
          key={workspace.root}
          workspace={workspace}
          current={changed.length > 1 && workspace.root === current}
          onOpen={() => onOpen(workspace)}
        />
      ))}
    </ul>
  );
}
