import type { TourId } from '../../../shared/page-address.ts';

const key = (tour: TourId) => `walkthrough.tour.${tour}`;

/** Whether the user has not started `tour` and not dismissed its offer. */
export const isNewTour = (tour: TourId): boolean => localStorage.getItem(key(tour)) === null;

export const markTour = (tour: TourId, state: 'taken' | 'dismissed') =>
  localStorage.setItem(key(tour), state);
