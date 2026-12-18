import type { TerminalHistory } from '@sessionhub/protocol';

/**
 * Claude Code keeps its own history on the second screen of the terminal. Ctrl+End goes to
 * its bottom, Page Up goes half a page up, and one turn of the mouse wheel moves a few rows.
 */
const claude: TerminalHistory = {
  toEnd: '\x1b[1;5F',
  pageUp: '\x1b[5~',
  up: '\x1b[<64;20;10M',
  down: '\x1b[<65;20;10M',
  messageMark: '❯ ',
};

const HISTORIES: Record<string, TerminalHistory> = { claude };

/** How to move through the history of an agent, by the name of its program, or undefined. */
export function terminalHistoryOf(program: string): TerminalHistory | undefined {
  return Object.hasOwn(HISTORIES, program) ? HISTORIES[program] : undefined;
}
