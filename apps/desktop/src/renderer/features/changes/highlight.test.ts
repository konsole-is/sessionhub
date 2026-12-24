import { renderHook, waitFor } from '@testing-library/react';
import { midnight, resolveTheme } from '@sessionhub/protocol/themes';
import vitesse from 'shiki/themes/vitesse-dark.mjs';
import { describe, expect, it } from 'vitest';
import { followTheme, highlightLanguage, useTokens } from './highlight.ts';

describe('highlighting', () => {
  it('takes every color of the code from the theme of the app', () => {
    const { values } = resolveTheme(midnight);
    const colors = followTheme(vitesse).tokenColors!.flatMap(
      ({ settings }) => settings.foreground ?? [],
    );
    expect(colors.length).toBeGreaterThan(20);
    for (const color of colors) {
      const name = /^var\(--(code-[a-z]+), #/.exec(color)?.[1];
      expect(name && values.changes[name], color).toBeTruthy();
    }
  });

  it('gives code that no rule colors the plain color of the theme', async () => {
    const { result } = renderHook(() => useTokens('const total = 1;', 'sample.ts'));
    await waitFor(() => expect(result.current).not.toBeNull(), { timeout: 10_000 });
    const colors = result.current!.flat().map(({ color }) => color);
    expect(colors.length).toBeGreaterThan(1);
    for (const color of colors) expect(color).toMatch(/^var\(--code-/);
  }, 15_000);

  it('highlights a known language', () => {
    expect(highlightLanguage('package main\n', 'retry.go')).toBe('go');
  });

  it('leaves a large one-line file plain', () => {
    expect(highlightLanguage('a'.repeat(600_000), 'bundle.min.js')).toBeNull();
  });

  it('leaves a file with too many lines plain', () => {
    expect(highlightLanguage('x\n'.repeat(9000), 'big.ts')).toBeNull();
  });

  it('releases the previous tokens when a file is hidden', async () => {
    const code = 'const x = 1;';
    const { result, rerender } = renderHook((text: string | null) => useTokens(text, 'sample.ts'), {
      initialProps: code as string | null,
    });
    await waitFor(() => expect(result.current).not.toBeNull(), { timeout: 10000 });
    rerender(null);
    rerender(code);
    expect(result.current).toBeNull();
    await waitFor(() => expect(result.current).not.toBeNull());
  }, 15000);

  it('highlights only requested lines while preserving syntax across skipped lines', async () => {
    const code =
      'const before = 1;\n/* start\n' +
      'comment\n'.repeat(1000) +
      'const inside = 2;\n*/\nconst after = 3;';
    const { result, rerender } = renderHook(
      (lines: number[]) => useTokens(code, 'sample.ts', lines),
      { initialProps: [1003, 1005] },
    );
    await waitFor(() => expect(result.current?.[1004]).toBeDefined(), { timeout: 10000 });
    expect(result.current?.[1002]).toHaveLength(1);
    expect(result.current?.[1004]!.length).toBeGreaterThan(1);
    expect(result.current?.[0]).toBeUndefined();
    rerender([1]);
    await waitFor(() => expect(result.current?.[0]).toBeDefined());
    expect(result.current?.[1002]).toBeUndefined();
    rerender([1003]);
    await waitFor(() => expect(result.current?.[1002]).toHaveLength(1));
  }, 15000);

  it('keeps a line over 2,000 characters as one plain token', async () => {
    const long = `const data = "${'a'.repeat(2500)}";`;
    const { result } = renderHook(() => useTokens(`${long}\nconst x = 1;\n`, 'bundle.ts'));
    await waitFor(() => expect(result.current).not.toBeNull(), { timeout: 10_000 });
    expect(result.current![0]).toHaveLength(1);
    expect(result.current![1]!.length).toBeGreaterThan(1);
  }, 15_000);
});
