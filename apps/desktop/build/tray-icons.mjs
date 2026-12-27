// Draws the pictures of the tray icon from the logo into src/main/tray/icons. Run it again after
// the logo changes: node build/tray-icons.mjs. It needs Google Chrome.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const desktop = join(import.meta.dirname, '..');
const logo = readFileSync(join(desktop, 'src/renderer/assets/logo.svg'), 'utf8');
const SIZE = 128;
// The logo is wider than it is high. A tray stretches a picture that is not square.
const frame = { x: 8, y: 18, size: 184 };

const inner = (svg) => svg.replace(/<svg[^>]*>/, '').replace('</svg>', '');
const mask = (content) =>
  `<mask id="m" maskUnits="userSpaceOnUse" x="${frame.x}" y="${frame.y}" width="${frame.size}" height="${frame.size}">${content}</mask>`;
const cover = (fill, rest = '') =>
  `<rect x="${frame.x}" y="${frame.y}" width="${frame.size}" height="${frame.size}" fill="${fill}" ${rest}/>`;

/** The octopus without its sunglasses, with an amber dot in a clear ring. */
function needsYou() {
  const eyes = inner(logo.replace(/<g data-shades="">[\s\S]*?<\/g>/, ''));
  const dot = (radius, fill) => `<circle cx="164" cy="50" r="${radius}" fill="${fill}"/>`;
  return `${mask(cover('#fff') + dot(37, '#000'))}<g mask="url(#m)">${eyes}</g>${dot(28, '#f0b45a')}`;
}

/** The outline for the macOS menu bar, where the sunglasses or the eyes are holes. */
function oneColor(waiting) {
  const body = inner(logo.replace(/<g data-face="">[\s\S]*<\/svg>/, ''))
    .replace(/fill-opacity="[^"]*"/g, '')
    .replace(/fill="#[^"]*"/g, 'fill="#fff"');
  const holes = waiting
    ? '<circle cx="76" cy="92" r="19"/><circle cx="124" cy="92" r="19"/>'
    : '<rect x="48" y="72" width="48" height="38" rx="14"/><rect x="104" y="72" width="48" height="38" rx="14"/><rect x="90" y="78" width="20" height="8"/>';
  const pupils = waiting ? '<circle cx="78" cy="94" r="10"/><circle cx="126" cy="94" r="10"/>' : '';
  return `${mask(`${body}<g fill="#000">${holes}</g>`)}${cover('#000', 'mask="url(#m)"')}${pupils}`;
}

const pictures = {
  calm: inner(logo),
  'needs-you': needsYou(),
  'calm-one-color': oneColor(false),
  'needs-you-one-color': oneColor(true),
};

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: SIZE, height: SIZE } });
for (const [name, content] of Object.entries(pictures)) {
  await page.setContent(
    `<style>body { margin: 0 } svg { display: block }</style><svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="${frame.x} ${frame.y} ${frame.size} ${frame.size}">${content}</svg>`,
  );
  await page.screenshot({
    path: join(desktop, `src/main/tray/icons/${name}.png`),
    omitBackground: true,
  });
}
await browser.close();
