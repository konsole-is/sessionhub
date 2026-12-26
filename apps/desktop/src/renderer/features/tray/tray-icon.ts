import logo from '../../assets/logo.svg?raw';

export type TrayLook = 'eyes' | 'dot' | 'count';

const SHADES = /<g data-shades="">[\s\S]*?<\/g>/;
const amber = '#f0b45a';

/** Where the badge sits, in the units of the logo, and the clear ring that sets it apart. */
const badge = { dot: { x: 164, y: 50, r: 28 }, count: { x: 142, y: 72, r: 50 } };

function badgeOf(look: TrayLook, waiting: number): string {
  const { x, y, r } = badge[look === 'count' ? 'count' : 'dot'];
  const digit =
    look === 'count'
      ? `<text x="${x}" y="${y + 27}" text-anchor="middle" font-family="sans-serif" font-size="78" font-weight="800" fill="#1b1d2b">${Math.min(waiting, 9)}</text>`
      : '';
  return `<circle cx="${x}" cy="${y}" r="${r}" fill="${amber}"/>${digit}`;
}

/** The colored tray icon as an SVG. `waiting` is the number of sessions that need the owner. */
export function trayIcon(look: TrayLook, waiting: number): string {
  if (waiting === 0) return logo;
  const { x, y, r } = badge[look === 'count' ? 'count' : 'dot'];
  const body = (look === 'eyes' ? logo.replace(SHADES, '') : logo)
    .replace(/<svg[^>]*>/, '')
    .replace('</svg>', '');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="8 22 184 176"><mask id="m" maskUnits="userSpaceOnUse" x="8" y="22" width="184" height="176"><rect x="8" y="22" width="184" height="176" fill="#fff"/><circle cx="${x}" cy="${y}" r="${r + 9}" fill="#000"/></mask><g mask="url(#m)">${body}</g>${badgeOf(look, waiting)}</svg>`;
}

/**
 * The one-color icon of the macOS menu bar, which macOS paints black or white itself. The
 * sunglasses, or the eyes when a session needs the owner, are holes.
 */
export function menuBarIcon(waiting: number, color: string): string {
  const body = logo
    .replace(/<g data-face="">[\s\S]*<\/svg>/, '')
    .replace(/<svg[^>]*>/, '')
    .replace(/fill-opacity="[^"]*"/g, '')
    .replace(/fill="#[^"]*"/g, 'fill="#fff"');
  const holes =
    waiting > 0
      ? '<circle cx="76" cy="92" r="19"/><circle cx="124" cy="92" r="19"/>'
      : '<rect x="48" y="72" width="48" height="38" rx="14"/><rect x="104" y="72" width="48" height="38" rx="14"/><rect x="90" y="78" width="20" height="8"/>';
  const pupils =
    waiting > 0
      ? `<circle cx="78" cy="94" r="10" fill="${color}"/><circle cx="126" cy="94" r="10" fill="${color}"/>`
      : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="8 22 184 176"><mask id="m" maskUnits="userSpaceOnUse" x="8" y="22" width="184" height="176">${body}<g fill="#000">${holes}</g></mask><rect x="8" y="22" width="184" height="176" fill="${color}" mask="url(#m)"/>${pupils}</svg>`;
}

export const svgUrl = (svg: string) => `data:image/svg+xml,${encodeURIComponent(svg)}`;
