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
 * notifications and the theme of the user with its drawings.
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
  if (startTheme) {
    const config = await bridge.request('config.get', {});
    await bridge.saveConfig({ ...config, theme: startTheme }, config);
  }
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
