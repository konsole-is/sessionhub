import { useLayoutEffect, useMemo } from 'react';
import { themeCss } from './resolve.ts';
import type { Theme } from './theme.ts';

const CHANGED = 'sessionhub:theme-changed';

/** Calls `listener` after the page took another theme, for a part that draws outside CSS. */
export function onThemeChange(listener: () => void): () => void {
  window.addEventListener(CHANGED, listener);
  return () => window.removeEventListener(CHANGED, listener);
}

/** Shows the whole page in a theme. */
export function ThemeStyles({ theme }: { theme: Theme }) {
  const css = useMemo(() => themeCss(theme), [theme]);
  useLayoutEffect(() => void window.dispatchEvent(new Event(CHANGED)), [css]);
  return <style>{css}</style>;
}
