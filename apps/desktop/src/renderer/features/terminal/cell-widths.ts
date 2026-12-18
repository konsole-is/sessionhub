import { UnicodeGraphemesAddon } from '@xterm/addon-unicode-graphemes';
import type { Terminal } from '@xterm/xterm';

/**
 * Counts the cells of a character as Claude Code does: two for an emoji, also for one of
 * several code points such as ⚠️ or 👨‍👩‍👧. With another count, a program that redraws a part of a
 * row writes it at the wrong place. The terminal must have the option `allowProposedApi`.
 */
export function countCellsAsAgents(term: Terminal): void {
  // The Unicode 11 add-on of xterm.js counts ⚠️ as one cell.
  term.loadAddon(new UnicodeGraphemesAddon());
}
