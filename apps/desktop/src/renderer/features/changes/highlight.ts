import { useEffect, useMemo, useState } from 'react';
import type { GrammarState, HighlighterGeneric, ThemedToken, ThemeRegistration } from 'shiki';

const THEME = 'sessionhub';

/** The custom property that gives each color of vitesse-dark, which the theme of the app sets. */
const codeColors: Record<string, string> = {
  '#758575': 'comment',
  '#666666': 'punctuation',
  '#4d9375': 'keyword',
  '#cb7676': 'storage',
  '#c98a7d': 'string',
  '#c4704f': 'regexp',
  '#e6cc77': 'escape',
  '#4c9a91': 'number',
  '#c99076': 'constant',
  '#80a665': 'function',
  '#5da994': 'type',
  '#6872ab': 'identifier',
  '#db889a': 'namespace',
  '#b8a965': 'property',
  '#bd976a': 'variable',
  '#dbd7ca': 'plain',
  '#d1d5da': 'bracket',
  '#24292e': 'plain',
  '#dedcd5': 'link',
  '#5d99a9': 'quote',
  '#d4976c': 'list',
  '#85e89d': 'inserted',
  '#fdaeb7': 'deleted',
  '#ffab70': 'changed',
  '#2f363d': 'comment',
  '#b392f0': 'range',
  '#79b8ff': 'heading',
};

/** Exported for the test, which makes sure that no color of the highlighter stays fixed. */
export function followTheme(theme: ThemeRegistration): ThemeRegistration {
  const follow = (color: string) => {
    const name = codeColors[color.slice(0, 7).toLowerCase()];
    return name ? `var(--code-${name}, ${color})` : color;
  };
  return {
    ...theme,
    name: THEME,
    colors: {
      ...theme.colors,
      'editor.foreground': follow(theme.colors?.['editor.foreground'] ?? '#dbd7ca'),
    },
    tokenColors: theme.tokenColors?.map((rule) => ({
      ...rule,
      settings: {
        ...rule.settings,
        ...(rule.settings.foreground ? { foreground: follow(rule.settings.foreground) } : {}),
      },
    })),
  };
}
const MAX_LINES = 8000;
const MAX_CHARS = 500_000;
// A longer line, such as minified code, stays plain text instead of blocking the page.
const MAX_LINE_LENGTH = 2000;

const byExtension: Record<string, string> = {
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'jsx',
  go: 'go',
  py: 'python',
  rs: 'rust',
  java: 'java',
  kt: 'kotlin',
  rb: 'ruby',
  sh: 'bash',
  bash: 'bash',
  zsh: 'zsh',
  yaml: 'yaml',
  yml: 'yaml',
  json: 'json',
  md: 'markdown',
  css: 'css',
  scss: 'scss',
  html: 'html',
  sql: 'sql',
  toml: 'toml',
  tf: 'hcl',
  proto: 'proto',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  php: 'php',
  swift: 'swift',
  lua: 'lua',
  xml: 'xml',
  vue: 'vue',
  svelte: 'svelte',
  tpl: 'go-template',
};

const byName: Record<string, string> = { Dockerfile: 'docker', Makefile: 'make', 'go.mod': 'go' };

/** The highlighter language of a file, or null when sessionhub shows it as plain text. */
export function languageOf(path: string): string | null {
  const name = path.split('/').at(-1) ?? path;
  if (byName[name]) return byName[name];
  const extension = name.includes('.') ? name.split('.').at(-1)! : '';
  return byExtension[extension] ?? null;
}

/** The language to highlight the code in, or null when the code is plain text or too large to highlight. */
export function highlightLanguage(code: string, path: string): string | null {
  const lang = languageOf(path);
  if (!lang || code.length > MAX_CHARS || code.split('\n').length > MAX_LINES) return null;
  return lang;
}

type Highlighter = HighlighterGeneric<string, string>;

let highlighter: Promise<Highlighter> | null = null;

// The JavaScript regex engine needs no WebAssembly, which the page's policy does not allow.
function loadHighlighter(): Promise<Highlighter> {
  highlighter ??= Promise.all([
    import('shiki'),
    import('shiki/engine/javascript'),
    import('shiki/themes/vitesse-dark.mjs'),
  ]).then(
    ([shiki, engine, { default: theme }]) =>
      shiki.createHighlighter({
        themes: [followTheme(theme)],
        langs: [],
        engine: engine.createJavaScriptRegexEngine(),
      }) as Promise<Highlighter>,
  );
  return highlighter;
}

const PAGE = 64;

function tokenReader(instance: Highlighter, code: string, lang: string) {
  const options = { lang, theme: THEME, tokenizeMaxLineLength: MAX_LINE_LENGTH };
  const lines = code.split(/\r?\n/);
  // A multiline string or comment can start far above the requested line.
  // Keep the grammar at each page boundary, and only the active pages of tokens.
  const states: Array<GrammarState | undefined> = [];
  let active = new Map<number, ThemedToken[][]>();
  function pageAt(page: number) {
    const cached = active.get(page);
    if (cached) return cached;
    for (let i = Math.min(states.length, page); ; i++) {
      const part = lines.slice(i * PAGE, (i + 1) * PAGE).join('\n');
      const tokens = instance.codeToTokensBase(part, { ...options, grammarState: states[i - 1] });
      states[i] = instance.getLastGrammarState(tokens);
      if (i === page) return tokens;
    }
  }
  return (requested?: readonly number[]) => {
    if (!requested) return instance.codeToTokensBase(code, options);
    const pages = new Map<number, ThemedToken[][]>();
    const result: ThemedToken[][] = [];
    for (const line of requested) {
      if (line < 1 || line > lines.length) continue;
      const page = Math.floor((line - 1) / PAGE);
      const tokens = pages.get(page) ?? pageAt(page);
      pages.set(page, tokens);
      result[line - 1] = tokens[(line - 1) % PAGE]!;
    }
    active = pages;
    return result;
  };
}

interface Highlighted {
  code: string;
  path: string;
  read: ReturnType<typeof tokenReader>;
}

/**
 * Tokens by zero-based index, or null while loading and for plain text.
 * Pass one-based line numbers to get a sparse result for just those lines.
 */
export function useTokens(
  code: string | null,
  path: string,
  requested?: readonly number[],
): ThemedToken[][] | null {
  const [highlighted, setHighlighted] = useState<Highlighted | null>(null);
  if (highlighted && (highlighted.code !== code || highlighted.path !== path)) setHighlighted(null);
  useEffect(() => {
    const lang = code === null ? null : highlightLanguage(code, path);
    if (code === null || !lang) return;
    let cancelled = false;
    void (async () => {
      try {
        const instance = await loadHighlighter();
        if (cancelled) return;
        if (!instance.getLoadedLanguages().includes(lang))
          await instance.loadLanguage(lang as never);
        if (cancelled) return;
        setHighlighted({ code, path, read: tokenReader(instance, code, lang) });
      } catch {
        // An unknown language stays plain text.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [code, path]);
  return useMemo(() => {
    if (!highlighted || highlighted.code !== code || highlighted.path !== path) return null;
    try {
      return highlighted.read(requested);
    } catch {
      return null;
    }
  }, [highlighted, code, path, requested]);
}
