import { addressHash, type PageAddress } from '../shared/page-address.ts';

/**
 * Changes the address of this page, which loads nothing. It adds no step to the history, because the
 * back button of a mouse would then change the address under a page that stays.
 */
export function setAddress(address: PageAddress): void {
  window.location.replace(`#${addressHash(address)}`);
}

/** Ends this page and loads the page of `address` in its window. Text that is not sent is lost. */
export function loadPage(address: PageAddress): void {
  setAddress(address);
  window.location.reload();
}
