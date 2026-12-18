import { expect, it } from 'vitest';
import { claudeCommand, codexCommand } from './agent-command.ts';

it('reads an escaped space in an assigned Codex home', () => {
  expect(codexCommand('CODEX_HOME=/tmp/work\\ profile codex')).toEqual({
    program: 'codex',
    matches: true,
    exec: false,
    home: '/tmp/work profile',
  });
});

it('stops at the program that env runs', () => {
  expect(codexCommand('env FLAG=1 claude --add-dir /work/codex').matches).toBe(false);
  expect(codexCommand('env -C /work -u KEY /bin/codex --profile work').matches).toBe(true);
});

it('skips the shell name supplied to exec', () => {
  expect(codexCommand('exec -a work /usr/local/bin/codex').exec).toBe(true);
  expect(codexCommand('exec -a codex claude').matches).toBe(false);
});

it('removes only the exec keyword for fish after quoted assignments', () => {
  const prefix = 'CODEX_HOME="$HOME/exec work" FLAG="do exec now" ';
  const launch = 'codex --profile "$profile"';
  expect(codexCommand(prefix + 'exec ' + launch).foreground).toBe(prefix + launch);
});

it('ignores agent names in option values before the executable', () => {
  const command = 'env --chdir=/tmp/codex claude';
  expect(codexCommand(command).matches).toBe(false);
  expect(claudeCommand(command).matches).toBe(true);
  expect(codexCommand('env -C/tmp/claude codex').matches).toBe(true);
});
