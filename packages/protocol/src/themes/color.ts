/** Red, green and blue from 0 to 255. */
export type Rgb = [number, number, number];

export const WHITE: Rgb = [255, 255, 255];
export const BLACK: Rgb = [0, 0, 0];

/** The lowest contrast that text has on every theme, from WCAG 2 level AA. */
export const TEXT_CONTRAST = 4.5;

/** A browser rounds each see-through layer by itself, which can cost this much contrast. */
const LAYER_ROUNDING = 0.03;

/** Reads `#rrggbb`. Any other text throws. */
export function rgb(hex: string): Rgb {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error(`${hex} is not a color`);
  return [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)) as Rgb;
}

export function hex(color: Rgb): string {
  return `#${color.map((part) => Math.round(part).toString(16).padStart(2, '0')).join('')}`;
}

export const rgba = (color: Rgb, alpha: number) =>
  `rgba(${color.map((part) => Math.round(part)).join(', ')}, ${alpha})`;

/**
 * `amount` of the color over, and the rest of the color under. It is rounded to a color that the
 * screen can show, so that a contrast measured on it is the one that people see.
 */
export const blend = (over: Rgb, under: Rgb, amount: number): Rgb =>
  over.map((part, index) => Math.round(part * amount + under[index]! * (1 - amount))) as Rgb;

export function luminance(color: Rgb): number {
  const [r, g, b] = color.map((part) => {
    const value = part / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The WCAG 2 contrast ratio, from 1 to 21. */
export function contrast(one: Rgb, other: Rgb): number {
  const [light, dark] = [luminance(one), luminance(other)].sort((a, b) => b - a) as [
    number,
    number,
  ];
  return (light + 0.05) / (dark + 0.05);
}

/** The contrast on the background where the color is hardest to read. */
export const worstContrast = (color: Rgb, backgrounds: Rgb[]): number =>
  Math.min(...backgrounds.map((background) => contrast(color, background)));

/**
 * The color closest to `color`, on the way to `toward`, that has the contrast `minimum` on every
 * background. It is `toward` itself when nothing before it does.
 */
export function readable(
  color: Rgb,
  backgrounds: Rgb[],
  toward: Rgb,
  minimum = TEXT_CONTRAST,
): Rgb {
  const wanted = minimum + LAYER_ROUNDING;
  const at = (amount: number) => blend(toward, color, amount);
  if (worstContrast(at(0), backgrounds) >= wanted) return color;
  let low = 0;
  let high = 1;
  for (let step = 0; step < 16; step++) {
    const middle = (low + high) / 2;
    if (worstContrast(at(middle), backgrounds) >= wanted) high = middle;
    else low = middle;
  }
  return at(high);
}
