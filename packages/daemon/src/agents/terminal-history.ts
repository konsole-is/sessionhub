import type { TerminalHistory } from '@sessionhub/protocol';
import { programName } from './launch-instructions.ts';

/**
 * Claude Code keeps its own history on the second screen of the terminal. Ctrl+End goes to
 * its bottom, Page Up goes half a page up, and one turn of the mouse wheel moves a few rows.
 */
const claude: TerminalHistory = {
  toEnd: '\x1b[1;5F',
  pageUp: '\x1b[5~',
  up: '\x1b[<64;20;10M',
  down: '\x1b[<65;20;10M',
  // The input box has a non-breaking space after the sign, so a draft is not a message.
  messageMark: '❯ ',
};

const HISTORIES: Record<string, TerminalHistory> = { claude };

/** How to move through the history of the agent that `command` starts, or undefined. */
export function terminalHistoryOf(command: string): TerminalHistory | undefined {
  const program = programName(command);
  return Object.hasOwn(HISTORIES, program) ? HISTORIES[program] : undefined;
}
