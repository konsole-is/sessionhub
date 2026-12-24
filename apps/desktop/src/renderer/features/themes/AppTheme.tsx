import { themeInUse, type ThemeSettings } from '@sessionhub/protocol/themes';
import { useMemo } from 'react';
import { bridge } from '../../api/bridge.ts';
import { useConfig } from '../../api/queries.ts';
import { ThemeStyles } from './ThemeStyles.tsx';

/**
 * Shows the page in the theme of the configuration. Until the daemon gives the configuration, the
 * page has the theme that the configuration file named at its start.
 */
export function AppTheme() {
  const { data: config } = useConfig();
  const settings = config
    ? (config.theme as ThemeSettings | undefined)
    : (bridge().startTheme ?? undefined);
  const theme = useMemo(() => themeInUse(settings), [settings]);
  return <ThemeStyles theme={theme} />;
}
