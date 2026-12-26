/** "mac" uses the Command key for the app's shortcuts and for copy and paste. */
export type Platform = 'mac' | 'other';

/** The platform of the running app. Tests, which have no bridge, get "other". */
export const platform: Platform =
  typeof window !== 'undefined' && window.sessionhub?.platform === 'darwin' ? 'mac' : 'other';

/** The key that, with a click on a link to a file, asks where to open the file. */
export const LINK_KEY = platform === 'mac' ? 'Cmd' : 'Ctrl';
export const hasLinkKey = (event: { ctrlKey: boolean; metaKey: boolean }) =>
  platform === 'mac' ? event.metaKey : event.ctrlKey;

/** Whether the app runs on Windows, where paths have a drive and `\\`. */
export const isWindows = typeof window !== 'undefined' && window.sessionhub?.platform === 'win32';
