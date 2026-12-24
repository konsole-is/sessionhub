import { readAddress } from '../shared/page-address.ts';
import { bridge } from './api/bridge.ts';

const address = readAddress(window.location.hash);
// Each page loads on its own, so that no part of the app runs before a tour replaced the live
// bridge and the storage.
if (address.page === 'tour')
  void import('./features/tour/start-tour.ts').then(({ startTour }) =>
    startTour(address.tour, bridge()),
  );
else void import('./start-app.tsx').then(({ startApp }) => startApp(address));
