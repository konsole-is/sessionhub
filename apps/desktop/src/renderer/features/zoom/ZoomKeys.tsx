import { DEFAULT_ZOOM, stepZoom, type Config } from '@sessionhub/protocol';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { keys } from '../../api/queries.ts';
import { matchShortcut } from '../../keys/shortcuts-map.ts';
import { useShortcuts } from '../../keys/useShortcuts.ts';
import { isTextField } from '../../shortcuts.ts';
import { useSave } from '../settings/useSave.ts';

/**
 * The keys that change the zoom, in each window of the app. They also work in a dialog, a text
 * field and the terminal, which do not get the key.
 */
export function ZoomKeys() {
  const { map } = useShortcuts();
  const { save } = useSave();
  const client = useQueryClient();
  /** The zoom that the keys ask for, while a save runs. */
  const wanted = useRef<number | null>(null);
  useEffect(() => {
    // A key that is held repeats faster than a save ends, so the next save skips to the last zoom.
    const saveWanted = async () => {
      while (wanted.current !== null) {
        const zoom = wanted.current;
        const outcome = await save('zoom', (current) => ({ ...current, zoom }));
        if (outcome !== 'saved' || wanted.current === zoom) wanted.current = null;
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.target instanceof Element && event.target.closest('[data-key-recorder]')) return;
      // Alt and a key can type a character, as in every other shortcut of the app.
      if (event.altKey && !event.metaKey && isTextField(event.target)) return;
      const action = matchShortcut(map, event);
      if (action !== 'zoomIn' && action !== 'zoomOut' && action !== 'zoomReset') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      // An older daemon sends no zoom, and it drops the setting from a save.
      const saved: number | undefined = client.getQueryData<Config>(keys.config)?.zoom;
      if (saved === undefined) return;
      const from = wanted.current ?? saved;
      const to =
        action === 'zoomReset' ? DEFAULT_ZOOM : stepZoom(from, action === 'zoomIn' ? 1 : -1);
      if (to === from) return;
      const saving = wanted.current !== null;
      wanted.current = to;
      if (!saving) void saveWanted();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [client, map, save]);
  return null;
}
