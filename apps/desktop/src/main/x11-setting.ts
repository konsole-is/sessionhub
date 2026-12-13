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
