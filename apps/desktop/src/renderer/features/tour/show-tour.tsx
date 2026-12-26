import type { Theme } from '@sessionhub/protocol/themes';
import type { Bridge } from '../../../shared/bridge.ts';
import type { TourAddress } from '../../../shared/page-address.ts';
import { setBridge } from '../../api/bridge.ts';
import { loadPage } from '../../load-page.ts';
import { startDemo } from './start-demo.ts';
import { TourPage } from './TourPage.tsx';
import { tours } from './tours.ts';
// After the app, so that its global styles stay the last ones.
import { renderPage } from '../../render-page.tsx';

/**
 * Renders a tour on demo data. Of `live`, the app gets only the window buttons, the sounds of
 * notifications, the zoom with its keys, and the theme of the user with its drawings. The zoom is
 * the only setting that a tour saves in `live`.
 */
export async function showTour(
  { tour: id, defaultAgent = 'claude' }: TourAddress,
  live: Bridge,
): Promise<void> {
  const tour = await tours[id].load(defaultAgent);
  const { bridge, emit } = startDemo(tour, {
    'theme.drawing': (params) => live.request('theme.drawing', params),
  });
  const { startTheme } = live;
  if (startTheme) {
    const config = await bridge.request('config.get', {});
    await bridge.saveConfig({ ...config, theme: startTheme }, config);
  }
  /** Gives the demo the zoom and the keys of the user. */
  const followLive = async () => {
    const { zoom, shortcuts } = await live.request('config.get', {});
    const config = await bridge.request('config.get', {});
    const next = { ...config, zoom, shortcuts };
    await bridge.saveConfig(next, config);
    return next;
  };
  // Without an answer of the daemon, the tour still starts. The page has the right zoom already.
  await followLive().catch(() => {});
  live.on('changed', ({ topic, sessionId }) => {
    // The daemon reports a changed configuration as a change of all sessions.
    if (topic !== 'sessions' || sessionId) return;
    void followLive()
      .then(() => emit('changed', { topic, sessionId: null }))
      .catch(() => {
        // The next change asks again.
      });
  });
  setBridge({
    ...bridge,
    platform: live.platform,
    startTheme,
    // The configuration of the demo never gets a look that the user kept, so the tour remembers it.
    onThemeTrial: (listener) => {
      let tried: Theme | null = null;
      let keptLook: Theme | null = null;
      return live.onThemeTrial((theme, kept) => {
        if (kept) {
          keptLook = tried;
          return;
        }
        tried = theme;
        listener(theme ?? keptLook, false);
      });
    },
    saveConfig: async (next, base) => {
      if (next.zoom !== base.zoom) {
        const current = await live.request('config.get', {});
        const result = await live.saveConfig(
          { ...current, zoom: next.zoom },
          { ...current, zoom: base.zoom },
        );
        if (!result.saved) return { ...result, config: await followLive() };
      }
      return bridge.saveConfig(next, base);
    },
    appWindow: live.appWindow,
    alerts: { ...bridge.alerts, onPlaySound: live.alerts.onPlaySound },
  });
  // Without this, the main process holds back the notifications of the session that showed last.
  live.alerts.setShownSession(null);
  renderPage(
    <TourPage
      tour={tour}
      onLeave={(action) => loadPage({ page: 'main', ...(action && { settings: action.settings }) })}
    />,
  );
}
