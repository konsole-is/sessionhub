import { fileURLToPath } from 'node:url';
import { readAddress } from '../shared/page-address.ts';

/**
 * Whether `url` shows the page at `pagePath`, or, when `devUrl` is set, any page of the
 * dev server at `devUrl`. A URL that does not parse, or a file URL of another file, is
 * not the page.
 */
export function isPageUrl(url: string, pagePath: string, devUrl?: string): boolean {
  try {
    const parsed = new URL(url);
    if (devUrl) return parsed.origin === new URL(devUrl).origin;
    if (parsed.protocol !== 'file:') return false;
    parsed.hash = '';
    return fileURLToPath(parsed) === pagePath;
  } catch {
    return false;
  }
}

/** Whether the window at `url` runs a tour, which shows no session of the user. */
export function isTourUrl(url: string): boolean {
  return URL.canParse(url) && readAddress(new URL(url).hash).page === 'tour';
}
