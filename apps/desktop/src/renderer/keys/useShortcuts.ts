import { useMemo } from 'react';
import { useConfig } from '../api/queries.ts';
import { platform } from '../platform.ts';
import { buildShortcutMap, keyLabel, type ShortcutId, type ShortcutMap } from './shortcuts-map.ts';

const noOverrides: Record<string, string | null> = {};

/**
 * The shortcuts of the running app, from `config.shortcuts`, and the label of each. The
 * defaults apply until the configuration loads. The label of a shortcut that is off is empty.
 */
export function useShortcuts(): { map: ShortcutMap; label: (id: ShortcutId) => string } {
  const overrides = useConfig().data?.shortcuts ?? noOverrides;
  return useMemo(() => {
    const map = buildShortcutMap(overrides, platform);
    return { map, label: (id) => keyLabel(map.get(id)?.text ?? '', platform) };
  }, [overrides]);
}
