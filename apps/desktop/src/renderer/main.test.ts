import { expect, it, vi } from 'vitest';
import { createFakeBridge } from './demo/fake-bridge.ts';

vi.mock('./features/tour/show-tour.tsx', () => ({ showTour: vi.fn() }));

it('hears a click on a notification from the first moment of a tour page', async () => {
  const { bridge } = createFakeBridge();
  const onShowSession = vi.spyOn(bridge, 'onShowSession');
  const onLeaveTour = vi.spyOn(bridge, 'onLeaveTour');
  window.sessionhub = bridge;
  window.location.hash = '#tour=sessions';

  await import('./main.tsx');

  // The main process sends each click once, so a listener that comes after another load is late.
  expect(onShowSession).toHaveBeenCalledOnce();
  expect(onLeaveTour).toHaveBeenCalledOnce();
});
