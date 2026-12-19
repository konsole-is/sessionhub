import { codexCommand, type TerminalHistory } from '@sessionhub/protocol';
import { CODEX_INSTRUCTIONS_HEADING, CODEX_TASK_HEADING } from './codex-events.ts';
import { programName } from './launch-instructions.ts';

/**
 * Claude Code and Codex keep their history on the second screen of the terminal. Ctrl+End goes to
 * its bottom, Page Up scrolls back, and one turn of the mouse wheel moves a few rows.
 */
const controls = {
  toEnd: '\x1b[1;5F',
  pageUp: '\x1b[5~',
  up: '\x1b[<64;20;10M',
  down: '\x1b[<65;20;10M',
};

const claude: TerminalHistory = {
  ...controls,
  // The input box has a non-breaking space after the sign, so a draft is not a message.
  messageMark: '❯ ',
};

const codex: TerminalHistory = {
  ...controls,
  messageMark: '› ',
  launchTask: {
    pageDown: '\x1b[6~',
    instructions: CODEX_INSTRUCTIONS_HEADING,
    task: `  ${CODEX_TASK_HEADING}`,
  },
  draftBelowRule: true,
  scrollback: true,
};

/** How to move through the history of the agent that `command` starts, or undefined. */
export function terminalHistoryOf(command: string): TerminalHistory | undefined {
  if (codexCommand(command).matches) return codex;
  return programName(command) === 'claude' ? claude : undefined;
}
