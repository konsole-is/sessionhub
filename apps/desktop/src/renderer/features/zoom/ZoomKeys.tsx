import { DEFAULT_ZOOM, stepZoom, type Config } from '@sessionhub/protocol';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { keys } from '../../api/queries.ts';
import { ignoreFocusKey } from '../../keys/FocusZones.tsx';
import { matchShortcut } from '../../keys/shortcuts-map.ts';
import { useShortcuts } from '../../keys/useShortcuts.ts';
import { isTextField } from '../../shortcuts.ts';
import { useSave } from '../settings/useSave.ts';
import { changeZoom, usePendingZoom } from './pending-zoom.ts';

/**
 * The keys that change the zoom, in each window of the app. They also work in a dialog, a text
 * field and the terminal, which do not get the key.
 */
export function ZoomKeys() {
  const { map } = useShortcuts();
  const { save } = useSave();
  const client = useQueryClient();
  const pending = usePendingZoom();
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.target instanceof Element && event.target.closest('[data-key-recorder]')) return;
      // Alt and a key can type a character, as in every other shortcut of the app.
      if (event.altKey && !event.metaKey && isTextField(event.target)) return;
      const action = matchShortcut(map, event);
      if (action !== 'zoomIn' && action !== 'zoomOut' && action !== 'zoomReset') return;
      // An older daemon sends no zoom, and it drops the setting from a save.
      const saved: number | undefined = client.getQueryData<Config>(keys.config)?.zoom;
      if (saved === undefined) return;
      ignoreFocusKey(event);
      event.preventDefault();
      event.stopImmediatePropagation();
      const from = pending.get() ?? saved;
      const to =
        action === 'zoomReset' ? DEFAULT_ZOOM : stepZoom(from, action === 'zoomIn' ? 1 : -1);
      if (to !== from) pending.ask(to, (zoom, start) => save('zoom', changeZoom(zoom, start)));
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [client, map, pending, save]);
  return null;
}
