import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..');
const files = globSync('**/*.css', { cwd: root }).map((path) => path.replaceAll('\\', '/'));

/** Files that draw a fixed picture, which no theme changes. */
const pictures = [
  'features/session/UsbLaunch.module.css',
  'features/session/Octopus.module.css',
  'features/tray/TrayPreview.module.css',
];

const fixedColor =
  /(?:#|%23)[0-9a-f]{3,8}\b|\b(?:rgb|hsl|hwb|lab|lch|oklab|oklch)a?\(|(?<![\w-])(?:white|black|gray|grey|red|green|blue|yellow|orange|purple)(?![\w-])/gi;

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

  it.each(files)('%s marks the focus with more than a border, which a theme can remove', (path) => {
    const rules =
      readFileSync(join(root, path), 'utf8').match(/[^{}]*:focus[^{}]*\{[^{}]*\}/g) ?? [];
    const hidden = rules.filter(
      (rule) => /border-color:/.test(rule) && !/outline: \d+px solid var\(--focus\)/.test(rule),
    );
    expect(hidden).toEqual([]);
  });

  it.each(files)('%s puts no image in the layer of a fill, which can be a gradient', (path) => {
    const layers = css(path)
      .filter((part) => /^\s*background(?:-image)?:/.test(part))
      .flatMap((part) => part.replace(/^[^:]*:/, '').split(/,(?![^(]*\))/));
    const mixed = layers.filter(
      (layer) =>
        /var\(--(?:ground|(?:surface|panel)-fill)\)/.test(layer) &&
        !/^\s*var\([^)]*\)\s*$/.test(layer),
    );
    expect(mixed).toEqual([]);
  });

  it.each(files)(
    '%s puts no text on a stronger tint of the danger color than the theme checks',
    (path) => {
      const mixed = css(path).filter((part) =>
        /^\s*background[^:]*:.*color-mix\([^)]*--danger/.test(part),
      );
      expect(mixed).toEqual([]);
    },
  );

  it.each(files)('%s keeps an outline on what the keyboard reaches', (path) => {
    const rules =
      readFileSync(join(root, path), 'utf8').match(/[^{}]*:focus-visible[^{}]*\{[^{}]*\}/g) ?? [];
    expect(rules.filter((rule) => /outline: (?:none|0)\b/.test(rule))).toEqual([]);
  });

  it.each(files.filter((path) => !pictures.includes(path)))(
    '%s fades no text with opacity, which lowers its contrast',
    (path) => {
      const rules =
        readFileSync(join(root, path), 'utf8').match(/[^{}]*\{[^{}]*\bopacity: 0?\.\d[^{}]*\}/g) ??
        [];
      const withoutText = /disabled|\d%|\.arrow|\.wave/;
      expect(rules.filter((rule) => !withoutText.test(rule.split('{')[0]!))).toEqual([]);
    },
  );

  it.each(files)('%s also dims the text that takes its color from the part around it', (path) => {
    const rules = readFileSync(join(root, path), 'utf8').match(/[^{}]*\{[^{}]*\}/g) ?? [];
    const dims = rules.filter((rule) => /\s--text:/.test(rule));
    expect(dims.filter((rule) => !/\scolor: var\(--text\)/.test(rule))).toEqual([]);
  });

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
