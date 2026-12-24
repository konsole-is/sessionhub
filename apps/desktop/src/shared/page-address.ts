/** The tours that ship. */
const tourIds = ['sessions'] as const;
export type TourId = (typeof tourIds)[number];

/** What a window shows, as the fragment of its URL names it. */
export type PageAddress =
  /** The main window. `session` is an id, and `settings` a tab of Settings to open. */
  | { page: 'main'; session?: string; settings?: string }
  /** The floating panel. */
  | { page: 'panel' }
  /** The main window with demo data, under the cards of a tour. */
  | { page: 'tour'; tour: TourId };

/** The fragment of `address`, without the #. */
export function addressHash(address: PageAddress): string {
  if (address.page === 'panel') return 'panel';
  if (address.page === 'tour') return new URLSearchParams({ tour: address.tour }).toString();
  const { session, settings } = address;
  const params = new URLSearchParams({
    ...(session !== undefined && { session }),
    ...(settings !== undefined && { settings }),
  });
  return params.toString() || 'main';
}

/** Reads a fragment, with or without its #. Text that names no page is the main page. */
export function readAddress(hash: string): PageAddress {
  const text = hash.replace(/^#/, '');
  if (text === 'panel') return { page: 'panel' };
  const params = new URLSearchParams(text);
  const tour = tourIds.find((id) => id === params.get('tour'));
  if (tour) return { page: 'tour', tour };
  const session = params.get('session');
  const settings = params.get('settings');
  return {
    page: 'main',
    ...(session !== null && { session }),
    ...(settings !== null && { settings }),
  };
}
