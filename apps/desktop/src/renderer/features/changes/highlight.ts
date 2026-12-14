import { useEffect, useState } from 'react';
import type { HighlighterGeneric, ThemedToken } from 'shiki';

const THEME = 'vitesse-dark';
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
  highlighter ??= Promise.all([import('shiki'), import('shiki/engine/javascript')]).then(
    ([shiki, engine]) =>
      shiki.createHighlighter({
        themes: [THEME],
        langs: [],
        engine: engine.createJavaScriptRegexEngine(),
      }) as Promise<Highlighter>,
  );
  return highlighter;
}

interface Highlighted {
  code: string;
  path: string;
  tokens: ThemedToken[][];
}

/** Tokens with colors for each line of the code, or null while they load or for plain text. */
export function useTokens(code: string | null, path: string): ThemedToken[][] | null {
  const [highlighted, setHighlighted] = useState<Highlighted | null>(null);
  useEffect(() => {
    const lang = code === null ? null : highlightLanguage(code, path);
    if (code === null || !lang) return;
    let cancelled = false;
    void (async () => {
      try {
        const instance = await loadHighlighter();
        if (!instance.getLoadedLanguages().includes(lang))
          await instance.loadLanguage(lang as never);
        const result = instance.codeToTokensBase(code, {
          lang,
          theme: THEME,
          tokenizeMaxLineLength: MAX_LINE_LENGTH,
        });
        if (!cancelled) setHighlighted({ code, path, tokens: result });
      } catch {
        // An unknown language stays plain text.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [code, path]);
  // Tokens of other code are stale while the new code highlights.
  return highlighted && highlighted.code === code && highlighted.path === path
    ? highlighted.tokens
    : null;
}
