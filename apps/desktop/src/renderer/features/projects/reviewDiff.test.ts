import { describe, expect, it } from 'vitest';
import { diffLines } from './reviewDiff.ts';

describe('Reviewed text', () => {
  it('pairs changed rows by unique field, keeping context and new keys in order', () => {
    const head = '| Key | Count |\n| --- | --- |\n';
    const rows = diffLines(
      head + '| A | 1 |\n| B | 2 |',
      head + '| A | 11 |\n| C | 3 |\n| B | 20 |',
    );
    expect(rows).toEqual([
      '  | Key | Count |',
      '  | --- | --- |',
      '- | A | 1 |',
      '+ | A | 11 |',
      '+ | C | 3 |',
      '- | B | 2 |',
      '+ | B | 20 |',
    ]);
  });
  it('keeps code indentation, list order and duplicate keys in plain Markdown', () => {
    const lines = diffLines(
      '- a\n- b\n    if true\n| a | 1 |\n| a | 2 |',
      '- b\n    if false\n| a | 2 |',
    );
    expect(lines).toEqual([
      '- - a',
      '  - b',
      '-     if true',
      '- | a | 1 |',
      '+     if false',
      '  | a | 2 |',
    ]);
  });
});
