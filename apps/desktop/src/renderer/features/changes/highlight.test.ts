import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { highlightLanguage, useTokens } from './highlight.ts';

describe('highlighting', () => {
  it('highlights a known language', () => {
    expect(highlightLanguage('package main\n', 'retry.go')).toBe('go');
  });

  it('leaves a large one-line file plain', () => {
    expect(highlightLanguage('a'.repeat(600_000), 'bundle.min.js')).toBeNull();
  });

  it('leaves a file with too many lines plain', () => {
    expect(highlightLanguage('x\n'.repeat(9000), 'big.ts')).toBeNull();
  });

  it('keeps a line over 2,000 characters as one plain token', async () => {
    const long = `const data = "${'a'.repeat(2500)}";`;
    const { result } = renderHook(() => useTokens(`${long}\nconst x = 1;\n`, 'bundle.ts'));
    await waitFor(() => expect(result.current).not.toBeNull(), { timeout: 10_000 });
    expect(result.current![0]).toHaveLength(1);
    expect(result.current![1]!.length).toBeGreaterThan(1);
  }, 15_000);
});
