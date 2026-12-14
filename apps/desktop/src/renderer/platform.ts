/** "mac" uses the Command key for the app's shortcuts and for copy and paste. */
export type Platform = 'mac' | 'other';

/** The platform of the running app. Tests, which have no bridge, get "other". */
export const platform: Platform =
  typeof window !== 'undefined' && window.sessionhub?.platform === 'darwin' ? 'mac' : 'other';

/** The labels of the app's shortcuts, as the buttons and hints show them. */
export function shortcutLabels(on: Platform = platform) {
  const mod = on === 'mac' ? '⌘' : 'Ctrl';
  return {
    launcher: on === 'mac' ? '⌘ K' : 'Ctrl Space',
    tab: (digit: 1 | 2 | 3) => `${mod} ${digit}`,
    shell: 'Ctrl `',
  };
}
