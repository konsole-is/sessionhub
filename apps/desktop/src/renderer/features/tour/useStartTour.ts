import type { TourId } from '../../../shared/page-address.ts';
import { useConfig } from '../../api/queries.ts';
import { loadPage } from '../../load-page.ts';

/** Starts a tour in place of this page. Text that is not sent is lost, so ask first where it can exist. */
export function useStartTour(): (tour: TourId) => void {
  const defaultAgent = useConfig().data?.defaultAgent;
  return (tour) => loadPage({ page: 'tour', tour, ...(defaultAgent && { defaultAgent }) });
}
