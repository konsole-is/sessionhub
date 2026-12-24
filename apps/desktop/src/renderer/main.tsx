import { readAddress } from '../shared/page-address.ts';
import { bridge } from './api/bridge.ts';
import { startTour } from './features/tour/start-tour.ts';

const address = readAddress(window.location.hash);
// The app loads on its own, so that no part of it runs before a tour replaced the live bridge and
// the storage.
if (address.page === 'tour') void startTour(address.tour, bridge());
else void import('./start-app.tsx').then(({ startApp }) => startApp(address));
