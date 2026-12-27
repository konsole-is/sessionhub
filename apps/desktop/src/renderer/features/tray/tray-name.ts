/** What the users of a platform call the place of the tray icon. */
export function trayName(platform: string): string {
  if (platform === 'darwin') return 'menu bar';
  return platform === 'win32' ? 'taskbar' : 'system tray';
}
