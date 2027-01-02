/** What the column to the right of the agent terminal holds. */
export type Side = 'phases' | 'repositories' | 'artifacts' | 'activity' | 'worktrees' | 'shells';

/** What the owner chose, with the request of the agent that the column opened last. */
export interface SideChoice {
  side: Side;
  /** The id of the request, or null when none came yet. */
  request: number | null;
  /** Live prompts that have had their one chance to open Activity. */
  prompts?: ReadonlyMap<string, number>;
}

/** What a session has for the column. */
export interface SideContent {
  phases: boolean;
  repositories?: boolean;
  artifacts: number;
  shells: number;
}

/** Activity and Worktrees are available even before the first report. */
export function sidesOf({ phases, repositories, artifacts, shells }: SideContent): Side[] {
  return [
    ...(phases ? (['phases'] as const) : []),
    ...(repositories ? (['repositories'] as const) : []),
    ...(artifacts > 0 ? (['artifacts'] as const) : []),
    'activity',
    'worktrees',
    ...(shells > 0 ? (['shells'] as const) : []),
  ];
}

/**
 * The side that the column shows, or null when the column does not show. A choice of the owner
 * counts while the column offers it. Otherwise the first available default wins.
 */
export function shownSide(chosen: Side | null, sides: readonly Side[]): Side | null {
  if (chosen && sides.includes(chosen)) return chosen;
  const byDefault: Side[] = ['shells', 'phases', 'repositories', 'artifacts', 'activity'];
  return byDefault.find((side) => sides.includes(side)) ?? null;
}

/** Wraps from the last tab to the first, or from the first to the last when going back. */
export function nextSide<T extends string>(side: T, sides: readonly T[], backwards = false): T {
  const step = backwards ? -1 : 1;
  return sides[(sides.indexOf(side) + step + sides.length) % sides.length] ?? side;
}
