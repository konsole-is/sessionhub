import { readFileSync } from 'node:fs';
import { DEFAULT_ZOOM, zoomSchema } from '@sessionhub/protocol';
import { resolvePaths } from '@sessionhub/protocol/node';
import {
  resolveTheme,
  themeInUse,
  themeSettingsSchema,
  type ThemeSettings,
} from '@sessionhub/protocol/themes';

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
export function readSetting(name: 'floatingPanelX11' | 'panelOnMinimize' | 'closeToTray'): boolean {
  return readConfigFile()[name] !== false;
}

/** The theme settings of the configuration file. Each value that cannot be read has its default. */
export function readThemeSettings(): ThemeSettings {
  return themeSettingsSchema.parse(readConfigFile().theme);
}

/** The zoom of the configuration file, in percent. A value that the app cannot use counts as 100. */
export function readZoom(): number {
  return zoomSchema.catch(DEFAULT_ZOOM).parse(readConfigFile().zoom);
}

let background = { settings: '', color: '' };

/** The color behind the page in the theme that the settings name. */
export function windowBackground(theme: ThemeSettings): string {
  const settings = JSON.stringify(theme);
  // The colors of a theme take about 20 ms, and each notice of the daemon asks for this one.
  if (settings !== background.settings)
    background = { settings, color: resolveTheme(themeInUse(theme)).values.base.bg! };
  return background.color;
}
