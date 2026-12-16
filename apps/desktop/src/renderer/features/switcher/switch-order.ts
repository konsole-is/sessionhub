/**
 * The order in which Ctrl+Tab visits the active sessions: the order of the sidebar, starting
 * at the open session. So Ctrl+Tab marks the row below the open one, and Shift marks the
 * row above, wrapping at the ends.
 */
export function switchOrder(active: readonly string[], current: string | null): string[] {
  const at = current ? active.indexOf(current) : -1;
  if (at < 0) return [...active];
  return [...active.slice(at), ...active.slice(0, at)];
}
