import type { TourId } from '../../../shared/page-address.ts';
import type { Tour } from './tour.ts';

export interface TourInfo {
  /** The subject of the tour, as a sentence names it. */
  subject: string;
  /** One line for the places that offer the tour. */
  summary: string;
  /** Loads the stops and the demo data, which the app itself does not need. */
  load: (defaultAgent: string) => Promise<Tour>;
}

export const tours: Record<TourId, TourInfo> = {
  sessions: {
    subject: 'sessions',
    summary: 'Start an agent, answer it, and follow its work up to the pull request.',
    load: async () => (await import('./sessions-tour.tsx')).sessionsTour,
  },
  reviews: {
    subject: 'reviews',
    summary: 'Review a pull request, send feedback and follow replies through to approval.',
    load: async (defaultAgent) => (await import('./reviews-tour.tsx')).reviewsTour(defaultAgent),
  },
};
