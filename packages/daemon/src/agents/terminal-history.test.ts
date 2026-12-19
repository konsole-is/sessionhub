import { expect, it } from 'vitest';
import { terminalHistoryOf } from './terminal-history.ts';

it.each(['codex', 'env -u OPENAI_API_KEY /bin/codex resume abc'])(
  'recognizes the history controls of %s',
  (command) => {
    expect(terminalHistoryOf(command)).toEqual({
      messageMark: '› ',
      draftBelowRule: true,
      scrollback: true,
      launchTask: {
        pageDown: '\x1b[6~',
        instructions: 'SessionHub instructions:',
        task: '  SessionHub task:',
      },
      toEnd: '\x1b[1;5F',
      pageUp: '\x1b[5~',
      up: '\x1b[<64;20;10M',
      down: '\x1b[<65;20;10M',
    });
  },
);
