/**
 * Where the open shells of a session show: rows from top to bottom, each with its shells
 * as tabs, in tab order. `active` is the shell of the open tab. `id` names the row for as
 * long as it stays: it is the shell that opened it, also after that shell closes.
 */
export type Placement = Array<{ id: string; shells: string[]; active: string }>;

// The row that takes the next shell: the one with the fewest tabs, the top one on a tie.
// So new shells go to the rows in turn.
function nextRow(placement: Placement): Placement[number] {
  return placement.reduce((best, row) => (row.shells.length < best.shells.length ? row : best));
}

// A shell that closed and opened again keeps its id, and the row it once opened can still
// be there.
function rowId(rows: Placement, shellId: string): string {
  let id = shellId;
  for (let count = 2; rows.some((row) => row.id === id); count++) id = `${shellId}#${count}`;
  return id;
}

/**
 * The placement of the shells given, open in this order, in at most maxRows rows. It
 * starts from the previous placement, so no shell moves under the owner's eyes:
 *
 * - A new shell opens a row while there are fewer than maxRows, else it becomes a tab of
 *   the rows in turn. It is the open tab of its row.
 * - A closed shell leaves its tab. When it was the open tab, the next tab opens, or the
 *   previous one when it was the last. A row without shells goes away.
 * - With more rows than maxRows, the shells of the rows past it become tabs of the
 *   remaining rows in turn. The open tabs of the remaining rows stay.
 *
 * Returns the previous placement itself when nothing changed.
 */
export function placeShells(
  previous: Placement,
  openShellIds: string[],
  maxRows: number,
): Placement {
  const open = new Set(openShellIds);
  const placed = new Set(previous.flatMap((row) => row.shells));
  let changed = false;
  const kept: Placement = [];
  for (const row of previous) {
    const shells = row.shells.filter((id) => open.has(id));
    if (shells.length === row.shells.length) {
      kept.push(row);
      continue;
    }
    changed = true;
    if (shells.length === 0) continue;
    let active = row.active;
    if (!open.has(active)) {
      const index = row.shells.indexOf(active);
      active =
        row.shells.slice(index + 1).find((id) => open.has(id)) ??
        row.shells
          .slice(0, index)
          .reverse()
          .find((id) => open.has(id))!;
    }
    kept.push({ id: row.id, shells, active });
  }

  const max = Math.max(1, maxRows);
  const rows = kept.slice(0, max).map((row) => ({ ...row, shells: [...row.shells] }));
  if (kept.length > max) changed = true;
  for (const id of kept.slice(max).flatMap((row) => row.shells)) nextRow(rows).shells.push(id);

  for (const id of openShellIds) {
    if (placed.has(id)) continue;
    changed = true;
    if (rows.length < max) rows.push({ id: rowId(rows, id), shells: [id], active: id });
    else {
      const row = nextRow(rows);
      row.shells.push(id);
      row.active = id;
    }
  }
  return changed ? rows : previous;
}

/**
 * The placement with the tab of the shell given open in its row. Returns the placement
 * itself when no row holds that shell, or its tab is open already.
 */
export function selectShell(placement: Placement, shellId: string): Placement {
  const index = placement.findIndex((row) => row.shells.includes(shellId));
  if (index === -1 || placement[index]!.active === shellId) return placement;
  return placement.map((row, at) => (at === index ? { ...row, active: shellId } : row));
}
