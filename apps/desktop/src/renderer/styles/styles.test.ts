import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..');
const files = globSync('**/*.css', { cwd: root }).map((path) => path.replaceAll('\\', '/'));

/** Files that draw a fixed picture, which no theme changes. */
const pictures = ['features/session/UsbLaunch.module.css', 'features/session/Octopus.module.css'];

const fixedColor =
  /#[0-9a-f]{3,8}\b|\b(?:rgb|hsl|hwb|lab|lch|oklab|oklch)a?\(|(?<![\w-])(?:white|black|gray|grey|red|green|blue|yellow|orange|purple)(?![\w-])/gi;

/** The declarations that can show a color. A mask shows none: its black is only "opaque". */
const declarations = (css: string) =>
  css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(/[;{}]/)
    .filter((part) => /:/.test(part) && !/^\s*(?:-webkit-)?mask/.test(part));

const css = (path: string) => declarations(readFileSync(join(root, path), 'utf8'));

describe('the style files', () => {
  it('exist', () => expect(files.length).toBeGreaterThan(40));

  it.each(files.filter((path) => !pictures.includes(path)))(
    '%s takes its colors from the theme',
    (path) => {
      const fixed = css(path).filter((part) => part.match(fixedColor));
      expect(fixed.map((part) => part.trim())).toEqual([]);
    },
  );

  it.each(files)('%s shows text only in shades that stay readable', (path) => {
    // xterm.js raises the contrast of the terminal colors itself.
    const readable =
      /^(?:text(?:-(?:soft|muted|dim|faint))?|[a-z-]+-text|on-[a-z-]+|accent-hover|code-[a-z]+|terminal-\d+)$/;
    const shades = css(path).flatMap(
      (part) => part.match(/^\s*color:\s*var\(--([a-z\d-]+)/)?.[1] ?? [],
    );
    expect(shades.filter((name) => !readable.test(name))).toEqual([]);
  });
});
