/**
 * The value of a custom property of tokens.css, as `element` sees it, for a library that takes colors
 * and fonts as strings.
 */
export function token(name: `--${string}`, element: Element = document.documentElement): string {
  return getComputedStyle(element).getPropertyValue(name).trim();
}
