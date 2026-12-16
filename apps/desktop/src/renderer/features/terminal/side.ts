/** What the column to the right of the agent terminal holds. */
export type Side = 'phases' | 'shells';

/**
 * The side that the column shows, or null when it has nothing to show. A side with nothing in
 * it never shows, whatever the owner chose. With both sides there and no choice yet, the shells
 * show.
 */
export function shownSide(chosen: Side | null, shells: number, hasPhases: boolean): Side | null {
  if (shells === 0) return hasPhases ? 'phases' : null;
  if (!hasPhases) return 'shells';
  return chosen ?? 'shells';
}

export function otherSide(side: Side): Side {
  return side === 'phases' ? 'shells' : 'phases';
}
