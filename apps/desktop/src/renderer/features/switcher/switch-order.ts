/**
 * The order in which Ctrl+Tab visits the active sessions: the order of the sidebar, starting
 * at the open session. So Ctrl+Tab marks the row below the open one, and Shift marks the
 * row above, wrapping at the ends.
 */
export function switchOrder(active: readonly string[], current: string | null): string[] {
  if (!current) return [...active];
  const at = active.indexOf(current);
  // An open session that the sidebar does not list, such as one in a folded project.
  if (at < 0) return [current, ...active];
  return [...active.slice(at), ...active.slice(0, at)];
}
