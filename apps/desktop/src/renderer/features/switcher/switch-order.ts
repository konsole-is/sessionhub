/**
 * The order in which Ctrl+Tab visits the active sessions: the open session first, then the
 * others from the most recently opened, then the ones never opened, in the order of the
 * sidebar. So one Ctrl+Tab goes back to the session that was open before.
 */
export function switchOrder(
  recent: readonly string[],
  active: readonly string[],
  current: string | null,
): string[] {
  const live = new Set(active);
  const order: string[] = [];
  for (const id of [current, ...recent, ...active])
    if (id && live.has(id) && !order.includes(id)) order.push(id);
  return order;
}

/** `recent` with `id` moved to the front. */
export function markOpened(recent: readonly string[], id: string): string[] {
  return [id, ...recent.filter((other) => other !== id)];
}
