import { useId } from 'react';
import type { Workspace } from '@sessionhub/protocol';
import { plural } from '../../components/format.ts';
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

function Breakdown({ id, kinds }: { id: string; kinds: KindTotal[] }) {
  return (
    <div className={styles.breakdown} role="tooltip" id={id}>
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
    </div>
  );
}

/**
 * A strip with one entry for each folder that has changes: its pull request and the lines that it
 * adds and deletes. The pointer or the focus on an entry shows the lines of each kind. It shows
 * nothing when no folder has changes.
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
  const id = useId();
  const changed = workspaces.filter((workspace) => workspace.diff.length > 0);
  if (changed.length === 0) return null;
  return (
    <ul className={styles.strip} aria-label="Total changes" data-part data-part-header>
      {changed.map((workspace, index) => {
        const { additions, deletions, kinds } = lineTotals(workspace);
        const breakdown = `${id}-${index}`;
        return (
          <li key={workspace.root} className={styles.entry}>
            <button
              type="button"
              className={styles.folder}
              aria-current={changed.length > 1 && workspace.root === current ? 'true' : undefined}
              aria-describedby={breakdown}
              onClick={() => onOpen(workspace)}
            >
              {workspace.pullRequest && <span>#{workspace.pullRequest.number}</span>}{' '}
              <span className={styles.name}>{workspace.name}</span>{' '}
              <DiffStat additions={additions} deletions={deletions} />
              <Mix kinds={kinds} />
            </button>
            <Breakdown id={breakdown} kinds={kinds} />
          </li>
        );
      })}
    </ul>
  );
}
