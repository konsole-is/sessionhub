import { Terminal } from '@xterm/xterm';
import { describe, expect, it } from 'vitest';
import { cellText } from './file-links.ts';
import { countCellsAsAgents } from './cell-widths.ts';

/** The first line of a terminal that a program wrote `text` to. */
async function lineOf(text: string) {
  const term = new Terminal({ cols: 40, rows: 2, allowProposedApi: true });
  countCellsAsAgents(term);
  await new Promise<void>((resolve) => term.write(text, resolve));
  return term.buffer.active.getLine(0)!;
}

describe('countCellsAsAgents', () => {
  it.each([
    ['an emoji', '🚀', 2],
    ['a check mark emoji', '✅', 2],
    ['an emoji with a variation selector', '⚠️', 2],
    ['an emoji of several joined ones', '👨‍👩‍👧', 2],
    ['a flag', '🇮🇸', 2],
    ['a CJK character', '日', 2],
    ['a letter', 'a', 1],
    ['a letter with an accent', 'é', 1],
    ['a box drawing character', '─', 1],
  ])('counts %s as the cells that an agent counts for it', async (_, text, width) => {
    expect((await lineOf(text)).getCell(0)!.getWidth()).toBe(width);
  });

  it('keeps the text after an emoji when a program writes the rest of the row again', async () => {
    // Column 4 is the cell after "🚀 " for a program that counts the emoji as two cells.
    const line = await lineOf('🚀 old text\x1b[1;4Hnew');
    expect(line.translateToString(true)).toBe('🚀 new text');
  });

  it.each(['🚀', '⚠️', '👨‍👩‍👧'])('gives a path after %s the cells that it covers', async (emoji) => {
    const { text, cells } = cellText(await lineOf(`${emoji} src/a.ts`));
    expect(cells[text.indexOf('src')]).toBe(3);
  });
});
