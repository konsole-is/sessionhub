import type { Bridge } from '../../../shared/bridge.ts';
import type { TourAddress } from '../../../shared/page-address.ts';
import { loadPage } from '../../load-page.ts';
import { markTour } from './taken.ts';

/** A `localStorage` that ends with the page. */
class MemoryStorage implements Storage {
  private readonly items = new Map<string, string>();
  get length(): number {
    return this.items.size;
  }
  key(index: number): string | null {
    return [...this.items.keys()][index] ?? null;
  }
  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.items.set(key, String(value));
  }
  removeItem(key: string): void {
    this.items.delete(key);
  }
  clear(): void {
    this.items.clear();
  }
}

/**
 * Shows a tour in this window, and marks it as taken. Call it before any other part of the app
 * loads: the page then never reads or changes anything else in the storage of the user.
 */
export async function startTour(address: TourAddress, live: Bridge): Promise<void> {
  markTour(address.tour, 'taken');
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: new MemoryStorage(),
  });
  // The main process sends each of these once, also while the tour still loads.
  live.onShowSession((session) => loadPage({ page: 'main', session }));
  live.onLeaveTour(() => loadPage({ page: 'main' }));
  const { showTour } = await import('./show-tour.tsx');
  await showTour(address, live);
}
