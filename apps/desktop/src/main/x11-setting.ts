import { readFileSync } from 'node:fs';
import { resolvePaths } from '@sessionhub/protocol/node';

/**
 * Reads `floatingPanelX11` from the configuration file. The switch must be set
 * before Electron starts, so this cannot wait for the daemon. It defaults to true.
 */
export function readX11Setting(): boolean {
  try {
    const config = JSON.parse(readFileSync(resolvePaths().config, 'utf8')) as {
      floatingPanelX11?: unknown;
    };
    return config.floatingPanelX11 !== false;
  } catch {
    return true;
  }
}

/**
 * The switch that runs the app under XWayland. Electron reads it only from the command
 * line that it starts with: set later with `app.commandLine.appendSwitch`, it reaches
 * the GPU process alone, which then draws into an X11 window that does not exist.
 */
export const X11_SWITCH = '--ozone-platform=x11';

/**
 * Whether the app must start again with X11_SWITCH: on Linux under Wayland, when
 * `wantX11` asks for XWayland and `argv` does not have the switch yet.
 */
export function needsX11Restart(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  argv: readonly string[],
  wantX11: boolean,
): boolean {
  return (
    platform === 'linux' && Boolean(env.WAYLAND_DISPLAY) && wantX11 && !argv.includes(X11_SWITCH)
  );
}
