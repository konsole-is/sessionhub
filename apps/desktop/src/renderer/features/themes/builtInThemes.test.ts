import { describe, expect, it } from 'vitest';
import { builtInThemes } from './builtInThemes.ts';
import { resolveTheme } from './resolve.ts';

describe('builtInThemes', () => {
  it.each(builtInThemes.map((theme) => [theme.name, theme] as const))(
    '%s has a readable text color in each section',
    (_name, theme) => {
      expect(resolveTheme(theme).clashes).toEqual([]);
    },
  );

  it('gives each theme an id of its own', () => {
    expect(new Set(builtInThemes.map((theme) => theme.id)).size).toBe(builtInThemes.length);
  });
});
