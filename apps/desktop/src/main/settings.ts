import { readFileSync } from 'node:fs';
import { resolvePaths } from '@sessionhub/protocol/node';
import { resolveTheme, themeInUse, themeSettingsSchema } from '@sessionhub/protocol/themes';

/** The configuration file, without the daemon, or no values when it is missing or broken. */
function readConfigFile(): Record<string, unknown> {
  try {
    const config: unknown = JSON.parse(readFileSync(resolvePaths().config, 'utf8'));
    return config && typeof config === 'object' ? (config as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Reads a setting of the desktop app from the configuration file, without the daemon:
 * the app needs some before the daemon answers. A setting that the file does not set
 * to false is true, also when the file is missing or broken.
 */
export function readSetting(name: 'floatingPanelX11' | 'panelOnMinimize'): boolean {
  return readConfigFile()[name] !== false;
}

/** The color behind the page in the theme of the configuration file, which a window opens in. */
export function windowBackground(): string {
  const theme = themeInUse(themeSettingsSchema.parse(readConfigFile().theme));
  return resolveTheme(theme).values.base.bg!;
}
