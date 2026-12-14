/** The value of a custom property of tokens.css, for a library that takes colors and fonts as strings. */
export function token(name: `--${string}`): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}
