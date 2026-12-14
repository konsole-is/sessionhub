import { Menu } from 'electron';

/**
 * macOS needs an application menu: without its Edit menu, Command+C and Command+V
 * do nothing in text fields and in the terminal. Linux keeps no menu bar.
 */
export function installMenu(): void {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
    return;
  }
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]),
  );
}
