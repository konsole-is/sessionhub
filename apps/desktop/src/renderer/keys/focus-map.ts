import type { Tab } from '../features/session/SessionView.tsx';

/**
 * A part of the window that the focus moves between. `panel` is the open Overview or Changes
 * tab. Shell rows count from 0, top to bottom. `phases` is the phase list right of the agent
 * terminal, shown in place of the shells. `page` is the main column when it shows no session
 * view: Settings, a project, a session that still starts, or the view with no session open.
 */
export type Zone =
  | { kind: 'sessions' }
  | { kind: 'name' }
  | { kind: 'buttons' }
  | { kind: 'tabs' }
  | { kind: 'panel' }
  | { kind: 'agent' }
  | { kind: 'shell'; row: number }
  | { kind: 'phases' }
  | { kind: 'page' };

/** The zone of the main column when it shows a page in place of a session view. */
export const pageZone: Zone = { kind: 'page' };

export type Move = 'left' | 'right' | 'up' | 'down';

/** What a move needs to know of the window. */
export interface Layout {
  /** The number of shell rows on the screen. */
  shellRows: number;
  /** True when the phases show right of the agent terminal. */
  phases: boolean;
  /** True when the main column shows a page in place of a session view. */
  page: boolean;
  tab: Tab;
  /** The shell row that last had the focus, or null when none had it. */
  lastShellRow: number | null;
}

const zone = <K extends Zone['kind']>(kind: K) => ({ kind }) as Extract<Zone, { kind: K }>;

/**
 * The shell row that the keys mean while the focus is outside the shells: the row that last had
 * the focus, else the top row. Null without shell rows.
 */
export function shellZone(
  shellRows: number,
  lastShellRow: number | null,
): Extract<Zone, { kind: 'shell' }> | null {
  if (shellRows === 0) return null;
  return {
    kind: 'shell',
    row: lastShellRow !== null && lastShellRow < shellRows ? lastShellRow : 0,
  };
}

/**
 * The zone that a move goes to, or null when the move goes nowhere. Nothing wraps around. In
 * the sessions list, the header buttons and the tab row, a move along `itemStep` steps through
 * the items first: nextZone gives where it goes past the last item in that direction, such as
 * the session name after the first header button. Shift Left reaches the sessions list from
 * every zone at the left edge of the session view: the name, the tab row, the open tab and
 * the agent terminal. Shift Right from the sessions list goes to the page when one shows, and
 * Shift Left from the page goes back.
 */
export function nextZone(from: Zone, move: Move, layout: Layout): Zone | null {
  switch (from.kind) {
    case 'sessions':
      if (move !== 'right') return null;
      return layout.page ? zone('page') : zone('agent');
    case 'name':
      if (move === 'left') return zone('sessions');
      return move === 'right' ? zone('buttons') : move === 'down' ? zone('tabs') : null;
    case 'buttons':
      return move === 'left' ? zone('name') : move === 'down' ? zone('tabs') : null;
    case 'tabs':
      if (move === 'left') return zone('sessions');
      if (move === 'up') return zone('name');
      if (move === 'down') return layout.tab === 'terminal' ? zone('agent') : zone('panel');
      return null;
    case 'panel':
      return move === 'up' ? zone('tabs') : move === 'left' ? zone('sessions') : null;
    case 'agent':
      if (move === 'left') return zone('sessions');
      if (move === 'up') return zone('tabs');
      if (move === 'right' && layout.phases) return zone('phases');
      return move === 'right' ? shellZone(layout.shellRows, layout.lastShellRow) : null;
    case 'shell':
      if (move === 'left') return zone('agent');
      if (move === 'up')
        return from.row === 0 ? zone('tabs') : { kind: 'shell', row: from.row - 1 };
      if (move === 'down' && from.row + 1 < layout.shellRows)
        return { kind: 'shell', row: from.row + 1 };
      return null;
    case 'phases':
      return move === 'left' ? zone('agent') : move === 'up' ? zone('tabs') : null;
    case 'page':
      return move === 'left' ? zone('sessions') : null;
  }
}

/**
 * The step through the items of a zone that a move makes: Up and Down in the sessions list,
 * Left and Right in the header buttons and the tab row. Null for any other move or zone.
 */
export function itemStep(from: Zone, move: Move): 1 | -1 | null {
  if (from.kind === 'sessions') return move === 'down' ? 1 : move === 'up' ? -1 : null;
  if (from.kind === 'buttons' || from.kind === 'tabs')
    return move === 'right' ? 1 : move === 'left' ? -1 : null;
  return null;
}
