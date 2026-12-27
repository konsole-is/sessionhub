import { expect, it } from 'vitest';
import {
  addAgentArguments,
  bashCommands,
  claudeCommand,
  codexCommand,
  codexHasPrompt,
  startsMoreThanAgent,
} from './agent-command.ts';

it('keeps shell separators in arguments and skips comments between commands', () => {
  expect(
    bashCommands("echo 'a;b' && gh api \\\n  -f 'title=x | y' # ignore; this\ncd app"),
  ).toEqual([
    { words: ['echo', 'a;b'], separator: '&&', redirects: [] },
    { words: ['gh', 'api', '-f', 'title=x | y'], separator: '\n', redirects: [] },
    { words: ['cd', 'app'], separator: '', redirects: [] },
  ]);
});

it('distinguishes a fallback from a quoted operator', () => {
  expect(bashCommands("one || two 'x || y'")).toEqual([
    { words: ['one'], separator: '||', redirects: [] },
    { words: ['two', 'x || y'], separator: '', redirects: [] },
  ]);
});

it('preserves pipelines and redirects separately from the command arguments', () => {
  expect(bashCommands('one >out; two | three <in')).toEqual([
    { words: ['one'], separator: ';', redirects: ['>'] },
    { words: ['two'], separator: '|', redirects: [] },
    { words: ['three'], separator: '', redirects: ['<'] },
  ]);
});

it('keeps process substitutions in Bash arguments and preserves real redirects', () => {
  expect(bashCommands('one --input <(cat file | jq .) >(cat) && two < <(echo ok)')).toEqual([
    { words: ['one', '--input', '<(cat file | jq .)', '>(cat)'], separator: '&&', redirects: [] },
    { words: ['two'], separator: '', redirects: ['<'] },
  ]);
});

it('reads an escaped space in an assigned Codex home', () => {
  expect(codexCommand('CODEX_HOME=/tmp/work\\ profile codex')).toEqual({
    program: 'codex',
    programAt: 30,
    argumentsAt: 35,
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

it.each([
  ['codex', 'codex --new'],
  ['codex hello\u00a0#world', 'codex hello\u00a0#world --new'],
  ["codex $'\\x2d\\055' --remote", "codex --new $'\\x2d\\055' --remote"],
  ['codex $(echo hi # )\n); echo', 'codex $(echo hi # )\n) --new ; echo'],
  ['codex $(echo hi\\ #word); echo', 'codex $(echo hi\\ #word) --new ; echo'],
  ['codex $(echo $(echo hi)#tag); echo next', 'codex $(echo $(echo hi)#tag) --new ; echo next'],
  ['codex $(echo $(echo hi) # )\n); echo', 'codex $(echo $(echo hi) # )\n) --new ; echo'],
  ['codex $(case x in x) echo ok;; esac)', 'codex $(case x in x) echo ok;; esac) --new'],
  ['\n  \n codex --profile work; echo', '\n  \n codex --profile work --new ; echo'],
  ['codex word\\ ; echo', 'codex word\\  --new ; echo'],
  ['codex word\\  # note', 'codex word\\  --new # note'],
  ['codex 2>log\\ ; echo', 'codex 2>log\\  --new ; echo'],
  ['codex 2>log\\  -- prompt', 'codex 2>log\\  --new -- prompt'],
  ['exec codex --profile "a # b" # work', 'exec codex --profile "a # b" --new # work'],
  ['codex "--" --remote', 'codex --new "--" --remote'],
  ["codex '--'; echo", "codex --new '--'; echo"],
  ['codex -->out', 'codex --new -->out'],
  ['codex \\\n# note', 'codex --new \\\n# note'],
  ['codex \\\n  \\\n  -- prompt', 'codex --new \\\n  \\\n  -- prompt'],
  ['codex > \\\n --no-alt-screen # note', 'codex > \\\n --no-alt-screen --new # note'],
  ['>log env -- codex; echo', '>log env -- codex --new ; echo'],
  ['codex>codex.log; echo', 'codex>codex.log --new ; echo'],
  ['codex prompt\\>& echo', 'codex prompt\\> --new & echo'],
  ['codex "Explain $(printf "a;b")"; echo', 'codex "Explain $(printf "a;b")" --new ; echo'],
  ['codex "${x:-$(printf "a;b")}" | cat', 'codex "${x:-$(printf "a;b")}" --new | cat'],
  ['codex -- fix', 'codex --new -- fix'],
  ['codex --profile a#b 2>&1 | tee log', 'codex --profile a#b 2>&1 --new | tee log'],
  ['claude --model $(cat m | head -1); echo', 'claude --model $(cat m | head -1) --new ; echo'],
  ["claude --name 'it; is' \\; && x", "claude --name 'it; is' \\; --new && x"],
  ['codex\necho ready', 'codex --new \necho ready'],
  ['codex; echo ready', 'codex --new ; echo ready'],
  ['custom # note', 'custom # note --new'],
])('adds words to the arguments of the agent in %s', (command, expected) => {
  expect(addAgentArguments(command, ' --new')).toBe(expected);
  expect(addAgentArguments(command, '')).toBe(command);
});

it('recognizes an agent by its full path on Windows', () => {
  expect(claudeCommand('C:/Users/jon/.local/bin/claude.exe --model opus').matches).toBe(true);
  expect(codexCommand('"C:\\Program Files\\codex.cmd"').matches).toBe(true);
});

it('keeps redirects when removing exec for the foreground command', () => {
  expect(codexCommand('exec >log codex').foreground).toBe('>log codex');
});

it('keeps the following command separate after an escaped Fish apostrophe', () => {
  const command = "codex 'it\\'s a prompt' --remote=unix:///x";
  expect(addAgentArguments(command + '; echo', ' --new', 'fish')).toBe(command + ' --new ; echo');
});

it('recognizes Fish options after a literal backtick', () => {
  expect(addAgentArguments('codex test`word -- prompt', ' --new', 'fish')).toBe(
    'codex test`word --new -- prompt',
  );
});

it.each(['|', '&|', '>|', '1>|', '2>|'])('inserts options before the Fish pipe %s', (pipe) => {
  const command = `codex word\\  ${pipe} sink --no-alt-screen`;
  expect(addAgentArguments(command, ' --new', 'fish')).toBe(
    `codex word\\  --new ${pipe} sink --no-alt-screen`,
  );
});

it('keeps a Bash overwrite redirect attached to its target', () => {
  expect(addAgentArguments('codex 2>| log; echo', ' --new', 'bash')).toBe(
    'codex 2>| log --new ; echo',
  );
});

it.each([
  ['claude', false],
  ['', false],
  ['FOO=1 claude --model opus;', false],
  ["claude 'a | b && c' >log 2>&1", false],
  ['& "C:\\Tools\\claude.exe" --verbose', false],
  ['claude --resume {id}', false],
  ['claude | less', true],
  ['claude |& tee log', true],
  ['claude &', true],
  ['cd app && claude', true],
  ['claude || codex', true],
  ['claude; echo done', true],
  ['cd app\nclaude', true],
])('tells if the command %j starts more than the agent: %s', (command, more) => {
  expect(startsMoreThanAgent(command)).toBe(more);
});

it.each([
  ["codex -- 'Review the changes'", true],
  ['codex -- review', true],
  ["codex 'Review the changes'", true],
  ["codex --model=x 'Review the changes' > log", true],
  ["codex --no-alt-screen 'Review the changes'", true],
  ["codex --add-dir '/work/my project'", false],
  ['codex', false],
  ['codex --', false],
  ['codex resume 0199', false],
  ['codex resume -- 0199', false],
  ['codex resume --last', false],
  ["codex resume 0199 'Go on'", true],
  ['codex resume -m x 0199 -- continue', true],
  ['codex --no-daemon resume --last continue', true],
  ['codex fork 0199 continue', true],
  ["codex -c 'model = x'", false],
  ["codex && echo 'all done'", false],
  ["claude -- 'Review the changes'", false],
])('finds a prompt in the Codex command %s: %s', (command, expected) => {
  expect(codexHasPrompt(command)).toBe(expected);
});
