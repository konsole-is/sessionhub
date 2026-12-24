import { waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { connectQueries } from '../../api/queries.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { startDemo } from './start-demo.ts';
import type { Tour } from './tour.ts';
import { TourPage } from './TourPage.tsx';

/** Shows `tour` from the stop with the index `startAt`. `refused` gets each request without an answer. */
export function showTour(tour: Tour, startAt = 0) {
  const refused: string[] = [];
  const fake = startDemo(tour);
  const request = fake.bridge.request;
  fake.bridge.request = async (method, params) => {
    try {
      return await request(method, params);
    } catch (error) {
      refused.push((error as Error).message);
      throw error;
    }
  };
  window.sessionhub = fake.bridge;
  const onLeave = vi.fn();
  const { client } = renderWithQueries(
    <TourPage tour={tour} startAt={startAt} onLeave={onLeave} />,
  );
  connectQueries(client);
  return { onLeave, refused };
}

export const layer = () => document.querySelector<HTMLElement>('[data-tour-layer]')!;
export const found = () => waitFor(() => expect(layer().dataset.tourLayer).toBe('shown'));
/** The shown element of that name. A tab that does not show keeps its elements. */
export const part = (name: string) =>
  [...document.querySelectorAll<HTMLElement>(`[data-tour="${name}"]`)].find(
    (element) => !element.closest('[hidden]'),
  )!;

/** Gives each element of the tests of a file a size, because a part without a size counts as missing. */
export function withTourLayout() {
  beforeEach(() => {
    localStorage.clear();
    // jsdom has no layout.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.hasAttribute('data-title-bar')
        ? new DOMRect(0, 0, 1200, 32)
        : new DOMRect(0, 32, 1200, 700);
    });
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
}
