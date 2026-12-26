import type { MenuItemConstructorOptions, NativeImage } from 'electron';
import type { SessionState } from '@sessionhub/protocol';
import type { TrayView } from '../../shared/tray-view.ts';

export interface TrayActions {
  open(): void;
  openSession(id: string): void;
  openPanel(): void;
  quit(): void;
}

const MAX_TITLE = 60;

/** A title as a menu shows it: a menu reads a single ampersand as the mark of a shortcut letter. */
function menuLabel(title: string): string {
  const short = title.length > MAX_TITLE ? `${title.slice(0, MAX_TITLE - 1)}…` : title;
  return short.replaceAll('&', '&&');
}

/** The menu of the tray icon. `dot` gives the picture of a state. */
export function trayMenu(
  view: TrayView,
  actions: TrayActions,
  dot?: (state: SessionState) => NativeImage,
): MenuItemConstructorOptions[] {
  return [
    { label: view.summary, enabled: false },
    ...view.rows.map(({ id, title, state }) => ({
      label: menuLabel(title),
      ...(dot && { icon: dot(state) }),
      click: () => actions.openSession(id),
    })),
    ...(view.more > 0 ? [{ label: `${view.more} more…`, click: () => actions.open() }] : []),
    { type: 'separator' },
    { label: 'Open sessionhub', click: () => actions.open() },
    { label: 'Show floating panel', click: () => actions.openPanel() },
    { type: 'separator' },
    { label: 'Quit (agents keep working)', click: () => actions.quit() },
  ];
}
