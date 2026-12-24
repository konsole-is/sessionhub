import { themeInUse, themeSettingsSchema, type ThemeSettings } from '@sessionhub/protocol/themes';
import { useEffect, useMemo, useState } from 'react';
import { useConfig } from '../../api/queries.ts';
import { ThemeStyles } from './ThemeStyles.tsx';

const LAST = 'sessionhub.theme';

function lastSettings(): ThemeSettings {
  try {
    return themeSettingsSchema.parse(JSON.parse(localStorage.getItem(LAST) ?? '{}'));
  } catch {
    return themeSettingsSchema.parse({});
  }
}

/**
 * Shows the page in the theme of the configuration. Until the daemon gives the configuration, the
 * page has the theme that it had last, so that it does not start in another look.
 */
export function AppTheme() {
  const { data: config } = useConfig();
  const [last] = useState(lastSettings);
  const settings = config ? (config.theme as ThemeSettings | undefined) : last;
  const theme = useMemo(() => themeInUse(settings), [settings]);
  useEffect(() => {
    if (config) localStorage.setItem(LAST, JSON.stringify(settings ?? {}));
  }, [config, settings]);
  return <ThemeStyles theme={theme} />;
}
