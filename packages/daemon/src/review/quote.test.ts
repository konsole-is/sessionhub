import { describe, expect, it } from 'vitest';
import { quoteStart } from './review-service.ts';

describe('quoteStart', () => {
  it('quotes the author and the first line of the answered comment before the reply', () => {
    expect(quoteStart('erin', 'Why this name?\nIt hides the unit.', 'It is in seconds.')).toBe(
      '> @erin: Why this name?\n\nIt is in seconds.',
    );
  });

  it('cuts a long first line at 80 characters', () => {
    const quoted = quoteStart('erin', 'x'.repeat(120), 'Ok.');
    expect(quoted).toBe(`> @erin: ${'x'.repeat(80)}…\n\nOk.`);
  });
});
