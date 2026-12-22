import { readSetting } from './settings.ts';

/**
 * Reads `floatingPanelX11` from the configuration file. The switch must be set
 * before Electron starts, so this cannot wait for the daemon. It defaults to true.
 */
export function readX11Setting(): boolean {
  return readSetting('floatingPanelX11');
}

/**
 * The switch that runs the app under XWayland. Electron reads it only from the command
 * line that it starts with: set later with `app.commandLine.appendSwitch`, it reaches
 * the GPU process alone, which then draws into an X11 window that does not exist.
 */
export const X11_SWITCH = '--ozone-platform=x11';

/**
 * On Linux under Wayland, use XWayland when requested by the setting
 * unless the caller has already selected an Ozone platform.
 */
export function needsX11Restart(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  argv: readonly string[],
  wantX11: boolean,
): boolean {
  return (
    platform === 'linux' &&
    Boolean(env.WAYLAND_DISPLAY) &&
    wantX11 &&
    !argv.some((arg) => arg === '--ozone-platform' || arg.startsWith('--ozone-platform='))
  );
}
