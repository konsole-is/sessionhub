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
 * notifications, the zoom, and the theme of the user with its drawings. A change of the zoom is
 * the only setting that reaches `live`.
 */
export async function showTour(
  { tour: id, defaultAgent = 'claude' }: TourAddress,
  live: Bridge,
): Promise<void> {
  const tour = await tours[id].load(defaultAgent);
  const { bridge } = startDemo(tour, {
    'theme.drawing': (params) => live.request('theme.drawing', params),
  });
  const { startTheme } = live;
  const config = await bridge.request('config.get', {});
  // Without an answer of the daemon, the tour still starts. The page has the right zoom already.
  const { zoom } = await live.request('config.get', {}).catch(() => config);
  await bridge.saveConfig({ ...config, zoom, ...(startTheme && { theme: startTheme }) }, config);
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
        const result = await live.saveConfig({ ...current, zoom: next.zoom }, current);
        if (!result.saved) return { ...result, config: null };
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
