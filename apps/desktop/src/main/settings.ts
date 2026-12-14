import { readFileSync } from 'node:fs';
import { resolvePaths } from '@sessionhub/protocol/node';

/**
 * Reads a setting of the desktop app from the configuration file, without the daemon:
 * the app needs some before the daemon answers. A setting that the file does not set
 * to false is true, also when the file is missing or broken.
 */
export function readSetting(name: 'floatingPanelX11' | 'panelOnMinimize'): boolean {
  try {
    const config = JSON.parse(readFileSync(resolvePaths().config, 'utf8')) as Record<
      string,
      unknown
    >;
    return config[name] !== false;
  } catch {
    return true;
  }
}
