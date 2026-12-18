/** What the column to the right of the agent terminal holds. */
export type Side = 'phases' | 'artifacts' | 'activity' | 'shells';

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

/**
 * The sides that the column offers, in the order of its tabs. Empty when the column does not
 * show: every session has activity, so the activity alone does not open the column.
 */
export function sidesOf({ phases, artifacts, shells }: SideContent): Side[] {
  if (!phases && artifacts === 0 && shells === 0) return [];
  return [
    ...(phases ? (['phases'] as const) : []),
    ...(artifacts > 0 ? (['artifacts'] as const) : []),
    'activity',
    ...(shells > 0 ? (['shells'] as const) : []),
  ];
}

/**
 * The side that the column shows, or null when the column does not show. A choice of the owner
 * counts while the column offers it. Else it shows the shells, else the phases, else the
 * artifacts.
 */
export function shownSide(chosen: Side | null, sides: readonly Side[]): Side | null {
  if (chosen && sides.includes(chosen)) return chosen;
  const byDefault: Side[] = ['shells', 'phases', 'artifacts'];
  return byDefault.find((side) => sides.includes(side)) ?? null;
}

/** The side of the tab after this one. The first follows the last. */
export function nextSide(side: Side, sides: readonly Side[]): Side {
  return sides[(sides.indexOf(side) + 1) % sides.length] ?? side;
}
