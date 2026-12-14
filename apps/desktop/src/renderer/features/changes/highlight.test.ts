import { describe, expect, it } from 'vitest';
import { highlightLanguage } from './highlight.ts';

describe('highlightLanguage', () => {
  it('highlights a known language', () => {
    expect(highlightLanguage('package main\n', 'retry.go')).toBe('go');
  });

  it('leaves a large one-line file plain', () => {
    expect(highlightLanguage('a'.repeat(600_000), 'bundle.min.js')).toBeNull();
  });

  it('leaves a file with too many lines plain', () => {
    expect(highlightLanguage('x\n'.repeat(9000), 'big.ts')).toBeNull();
  });
});
