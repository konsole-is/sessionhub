import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { TourId } from '../../../shared/page-address.ts';
import { found, part, showTour, withTourLayout } from './tour-test.tsx';
import { tours } from './tours.ts';

// jsdom has no canvas, so xterm.js cannot draw.
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    buffer = { active: { type: 'normal' }, onBufferChange() {} };
    loadAddon() {}
    open() {}
    attachCustomKeyEventHandler() {}
    registerLinkProvider() {
      return { dispose() {} };
    }
    onData() {}
    onResize() {}
    focus() {}
    hasSelection() {
      return false;
    }
    write() {}
    dispose() {}
  },
}));
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit() {}
  },
}));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));

withTourLayout();

describe.each(Object.keys(tours) as TourId[])('the %s tour', (id) => {
  it.each(['claude', 'codex'])(
    'keeps to seven stops and two sentences in each when %s is the default agent',
    async (agent) => {
      const { stops } = await tours[id].load(agent);
      expect(stops.length).toBeLessThanOrEqual(7);
      for (const { text } of stops)
        expect(text.match(/[.!?](\s|$)/g)!.length).toBeLessThanOrEqual(2);
    },
  );

  it('finds the element of each stop, and gets an answer to each request', async () => {
    const user = userEvent.setup();
    const errors = vi.spyOn(console, 'error');
    const tour = await tours[id].load('claude');
    const { onLeave, refused } = showTour(tour);
    for (const stop of tour.stops) {
      expect(screen.getByRole('heading', { name: stop.title })).toBeInTheDocument();
      await found();
      if (stop.live) await waitFor(() => expect(part(stop.live!)).toBeDefined());
      await user.keyboard('{ArrowRight}');
    }
    expect(onLeave).toHaveBeenCalledExactlyOnceWith(null);
    expect(refused).toEqual([]);
    expect(errors).not.toHaveBeenCalled();
  });

  it('goes back to the first stop through each place', async () => {
    const user = userEvent.setup();
    const tour = await tours[id].load('claude');
    showTour(tour, tour.stops.length - 1);
    for (const stop of tour.stops.toReversed()) {
      expect(screen.getByRole('heading', { name: stop.title })).toBeInTheDocument();
      await found();
      await user.keyboard('{ArrowLeft}');
    }
    expect(screen.getByRole('heading', { name: tour.stops[0]!.title })).toBeInTheDocument();
  });
});
