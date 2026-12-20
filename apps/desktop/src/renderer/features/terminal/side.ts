/** What the column to the right of the agent terminal holds. */
export type Side = 'phases' | 'artifacts' | 'activity' | 'worktrees' | 'shells';

/** What the owner chose, with the request of the agent that the column opened last. */
export interface SideChoice {
  side: Side;
  /** The id of the request, or null when none came yet. */
  request: number | null;
}

/** What a session has for the column. */
export interface SideContent {
  phases: boolean;
  artifacts: number;
  shells: number;
}

/** Activity and Worktrees are available even before the first report. */
export function sidesOf({ phases, artifacts, shells }: SideContent): Side[] {
  return [
    ...(phases ? (['phases'] as const) : []),
    ...(artifacts > 0 ? (['artifacts'] as const) : []),
    'activity',
    'worktrees',
    ...(shells > 0 ? (['shells'] as const) : []),
  ];
}

/**
 * The side that the column shows, or null when the column does not show. A choice of the owner
 * counts while the column offers it. Else it shows the shells, else the phases, else the
 * artifacts, then activity.
 */
export function shownSide(chosen: Side | null, sides: readonly Side[]): Side | null {
  if (chosen && sides.includes(chosen)) return chosen;
  const byDefault: Side[] = ['shells', 'phases', 'artifacts', 'activity'];
  return byDefault.find((side) => sides.includes(side)) ?? null;
}

/** The side of the tab after this one. The first follows the last. */
export function nextSide(side: Side, sides: readonly Side[]): Side {
  return sides[(sides.indexOf(side) + 1) % sides.length] ?? side;
}
