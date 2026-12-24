import {
  themeInUse,
  themeSettingsSchema,
  type Theme,
  type ThemeSettings,
} from '@sessionhub/protocol/themes';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { bridge } from '../../api/bridge.ts';
import { configQuery, useConfig } from '../../api/queries.ts';
import { useDrawings } from './drawings.ts';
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
 * page has the theme that it had last, so that it does not start in another look. A look that the
 * owner tries goes first.
 */
export function AppTheme() {
  const { data: config } = useConfig();
  const [last] = useState(lastSettings);
  const settings = config ? (config.theme as ThemeSettings | undefined) : last;
  const [trial, setTrial] = useState<Theme | null>(null);
  const client = useQueryClient();
  useEffect(() => {
    let latest = 0;
    return bridge().onThemeTrial((theme, kept) => {
      const event = ++latest;
      if (!kept) return setTrial(theme);
      // The page reads the kept look first, so that the old one does not show in between.
      void client.refetchQueries({ queryKey: configQuery.queryKey }).finally(() => {
        if (event === latest) setTrial(null);
      });
    });
  }, [client]);
  const theme = useMemo(() => {
    if (!trial) return themeInUse(settings);
    return settings?.animations === false ? { ...trial, scenes: [] } : trial;
  }, [settings, trial]);
  useEffect(() => {
    if (config) localStorage.setItem(LAST, JSON.stringify(settings ?? {}));
  }, [config, settings]);
  return <ThemeStyles theme={theme} drawings={useDrawings(theme)} />;
}
