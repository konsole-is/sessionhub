/**
 * Where the open shells of a session show: columns from left to right, each with its shells
 * as tabs, in tab order. `active` is the shell of the open tab. `id` names the column for as
 * long as it stays: it is the shell that opened it, also after that shell closes.
 */
export type Placement = Array<{ id: string; shells: string[]; active: string }>;

// The column that takes the next shell: the one with the fewest tabs, the leftmost on a tie.
// So new shells go to the columns in turn.
function nextColumn(placement: Placement): Placement[number] {
  return placement.reduce((best, column) =>
    column.shells.length < best.shells.length ? column : best,
  );
}

// A shell that closed and opened again keeps its id, and the column it once opened can still
// be there.
function columnId(columns: Placement, shellId: string): string {
  let id = shellId;
  for (let count = 2; columns.some((column) => column.id === id); count++)
    id = `${shellId}#${count}`;
  return id;
}

/**
 * The placement of the shells given, open in this order, in at most maxColumns columns. It
 * starts from the previous placement, so no shell moves under the owner's eyes:
 *
 * - A new shell opens a column while there are fewer than maxColumns, else it becomes a tab of
 *   the columns in turn. It is the open tab of its column.
 * - A closed shell leaves its tab. When it was the open tab, the next tab opens, or the
 *   previous one when it was the last. A column without shells goes away.
 * - With more columns than maxColumns, the shells of the columns past it become tabs of the
 *   remaining columns in turn. The open tabs of the remaining columns stay.
 *
 * Returns the previous placement itself when nothing changed.
 */
export function placeShells(
  previous: Placement,
  openShellIds: string[],
  maxColumns: number,
): Placement {
  const open = new Set(openShellIds);
  const placed = new Set(previous.flatMap((column) => column.shells));
  let changed = false;
  const kept: Placement = [];
  for (const column of previous) {
    const shells = column.shells.filter((id) => open.has(id));
    if (shells.length === column.shells.length) {
      kept.push(column);
      continue;
    }
    changed = true;
    if (shells.length === 0) continue;
    let active = column.active;
    if (!open.has(active)) {
      const index = column.shells.indexOf(active);
      active =
        column.shells.slice(index + 1).find((id) => open.has(id)) ??
        column.shells
          .slice(0, index)
          .reverse()
          .find((id) => open.has(id))!;
    }
    kept.push({ id: column.id, shells, active });
  }

  const max = Math.max(1, maxColumns);
  const columns = kept.slice(0, max).map((column) => ({ ...column, shells: [...column.shells] }));
  if (kept.length > max) changed = true;
  for (const id of kept.slice(max).flatMap((column) => column.shells))
    nextColumn(columns).shells.push(id);

  for (const id of openShellIds) {
    if (placed.has(id)) continue;
    changed = true;
    if (columns.length < max) columns.push({ id: columnId(columns, id), shells: [id], active: id });
    else {
      const column = nextColumn(columns);
      column.shells.push(id);
      column.active = id;
    }
  }
  return changed ? columns : previous;
}

/**
 * The placement with the tab of the shell given open in its column. Returns the placement
 * itself when no column holds that shell, or its tab is open already.
 */
export function selectShell(placement: Placement, shellId: string): Placement {
  const index = placement.findIndex((column) => column.shells.includes(shellId));
  if (index === -1 || placement[index]!.active === shellId) return placement;
  return placement.map((column, at) => (at === index ? { ...column, active: shellId } : column));
}
