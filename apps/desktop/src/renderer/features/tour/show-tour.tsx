import type { Bridge } from '../../../shared/bridge.ts';
import type { TourId } from '../../../shared/page-address.ts';
import { setBridge } from '../../api/bridge.ts';
import { loadPage } from '../../load-page.ts';
import { startDemo } from './start-demo.ts';
import { TourPage } from './TourPage.tsx';
import { tours } from './tours.ts';
// After the app, so that its global styles stay the last ones.
import { renderPage } from '../../render-page.tsx';

/**
 * Renders a tour on demo data. Of `live`, the app gets only the window buttons and the sounds of
 * notifications.
 */
export async function showTour(id: TourId, live: Bridge): Promise<void> {
  const tour = await tours[id].load();
  const { bridge } = startDemo(tour);
  setBridge({
    ...bridge,
    platform: live.platform,
    appWindow: live.appWindow,
    alerts: { ...bridge.alerts, onPlaySound: live.alerts.onPlaySound },
  });
  // Without this, the main process holds back the notifications of the session that showed last.
  live.alerts.setShownSession(null);
  live.onShowSession((session) => loadPage({ page: 'main', session }));
  live.onLeaveTour(() => loadPage({ page: 'main' }));
  renderPage(
    <TourPage
      tour={tour}
      onLeave={(action) => loadPage({ page: 'main', ...(action && { settings: action.settings }) })}
    />,
  );
}
