import { agentInstructionsText } from '@sessionhub/protocol';
import { expect, it } from 'vitest';
import { codexLaunchPrompt, codexTask } from './codex-events.ts';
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
      toStart: '\x1b[1;5H',
      toEnd: '\x1b[1;5F',
      pageUp: '\x1b[5~',
      up: '\x1b[<64;2;2M',
      down: '\x1b[<65;2;2M',
    });
  },
);

it('keeps task examples in launch instructions out of the Codex activity prompt', () => {
  const example = 'Example:\n\nSessionHub task:\nExample only';
  const prompt = 'Fix it\n\nSessionHub task:\nKeep this quote';
  expect(codexTask(codexLaunchPrompt(example, prompt))).toBe(prompt);
});

it.each(['SessionHub task: PlaceholderExample', 'SessionHub\ntask:'])(
  'distinguishes an example in agentInstructions that can wrap as a heading: %s',
  (example) => {
    const context = agentInstructionsText(
      {
        agentInstructions: 'Use this format:\n\n' + example,
        reviews: { autoFix: false, autoFixRule: '', ciResults: false, ciRule: '' },
        hosts: { github: { enabled: false } },
      },
      { tracksTurns: false },
    );
    const task = 'Fix the restore';
    const prompt = codexLaunchPrompt(context, task);
    expect(prompt).toContain('Use this format:\n\n ' + example);
    expect(codexTask(prompt)).toBe(task);
  },
);
