import type { Tab } from '../features/session/SessionView.tsx';

/**
 * A part of the window that the focus moves between. `panel` is the open Overview or Changes
 * tab. Shell columns count from 0, left to right.
 */
export type Zone =
  | { kind: 'sessions' }
  | { kind: 'name' }
  | { kind: 'buttons' }
  | { kind: 'tabs' }
  | { kind: 'panel' }
  | { kind: 'agent' }
  | { kind: 'shell'; column: number };

export type Move = 'left' | 'right' | 'up' | 'down';

/** What a move needs to know of the window: the open shell columns and the open tab. */
export interface Layout {
  shellColumns: number;
  tab: Tab;
}

const zone = <K extends Zone['kind']>(kind: K) => ({ kind }) as Extract<Zone, { kind: K }>;

/**
 * The zone that a move goes to, or null when the move goes nowhere. Nothing wraps around. In
 * the sessions list, the header buttons and the tab row, a move along `itemStep` steps through
 * the items first: nextZone gives where it goes past the last item in that direction, such as
 * the session name after the first header button.
 */
export function nextZone(from: Zone, move: Move, layout: Layout): Zone | null {
  switch (from.kind) {
    case 'sessions':
      return move === 'right' ? zone('agent') : null;
    case 'name':
      return move === 'right' ? zone('buttons') : move === 'down' ? zone('tabs') : null;
    case 'buttons':
      return move === 'left' ? zone('name') : move === 'down' ? zone('tabs') : null;
    case 'tabs':
      if (move === 'up') return zone('name');
      if (move === 'down') return layout.tab === 'terminal' ? zone('agent') : zone('panel');
      return null;
    case 'panel':
      return move === 'up' ? zone('tabs') : null;
    case 'agent':
      if (move === 'left') return zone('sessions');
      if (move === 'up') return zone('tabs');
      if (move === 'right' && layout.shellColumns > 0) return { kind: 'shell', column: 0 };
      return null;
    case 'shell':
      if (move === 'up') return zone('tabs');
      if (move === 'left')
        return from.column === 0 ? zone('agent') : { kind: 'shell', column: from.column - 1 };
      if (move === 'right' && from.column + 1 < layout.shellColumns)
        return { kind: 'shell', column: from.column + 1 };
      return null;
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
