import { expect, it } from 'vitest';
import {
  addAgentArguments,
  bashCommands,
  claudeCommand,
  codexCommand,
  isAgyCommand,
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

it('recognizes agy after Fish assignments and skips the name passed to exec', () => {
  expect(isAgyCommand('LABEL="work`copy" exec "/opt/work tools/AGY.exe" --server', 'fish')).toBe(
    true,
  );
  expect(isAgyCommand('exec -a agy codex')).toBe(false);
  expect(isAgyCommand('if test -n "$RUN"; exec agy --server; end', 'fish')).toBe(true);
});

it.each(['noglob', 'nocorrect'])('recognizes %s as a Zsh modifier before agy', (modifier) => {
  const command = modifier + ' agy --server';
  expect(isAgyCommand(command, 'zsh')).toBe(true);
  expect(isAgyCommand('NO_COLOR=1 ' + command, 'zsh')).toBe(true);
  expect(isAgyCommand('echo ' + command, 'zsh')).toBe(false);
  expect(isAgyCommand(modifier + ' codex --profile agy', 'zsh')).toBe(false);
  expect(isAgyCommand(command, 'bash')).toBe(false);
  expect(isAgyCommand(command, 'fish')).toBe(false);
});

it('recognizes combined Zsh modifiers before a wrapped or quoted launch', () => {
  expect(isAgyCommand('nocorrect noglob env NO_COLOR=1 agy --server', 'zsh')).toBe(true);
  expect(isAgyCommand('exec noglob "/opt/tools dir/agy" --server', 'zsh')).toBe(true);
  expect(isAgyCommand('env noglob agy --server', 'zsh')).toBe(false);
  expect(isAgyCommand('exec -a noglob codex agy', 'zsh')).toBe(false);
});

it('recognizes agy after shell setup without matching quoted text or comments', () => {
  expect(isAgyCommand('export NO_COLOR=1 && agy --server')).toBe(true);
  expect(isAgyCommand('cd /work; env FLAG=1 exec-tool || command "/opt/agy" --server')).toBe(true);
  expect(isAgyCommand('set -gx FLAG 1; and exec agy --server', 'fish')).toBe(true);
  expect(isAgyCommand('export FLAG=1 # setup\nexec agy --server')).toBe(true);
  expect(isAgyCommand('echo "ready && agy"; codex # ; agy --server')).toBe(false);
  expect(isAgyCommand('cd /work && exec -a agy codex')).toBe(false);
});

it.each([
  'if true; then agy --server; fi',
  'if false; then echo skip; else env NO_COLOR=1 agy --server; fi',
  'if agy --server; then echo done; fi',
  'case "$MODE" in local) agy --server ;; esac',
  '{ command "/opt/agent tools/agy" --server; }',
  'cd /work && (export FLAG=1; (exec agy --server))',
  'if true; then(agy); fi',
])('recognizes agy in a conditional or group in %s', (command) => {
  expect(isAgyCommand(command)).toBe(true);
});

it.each([
  'if true; then echo agy; fi',
  'echo "(agy --server)"',
  '(exec -a agy codex)',
  '{ codex --profile agy; }',
  'echo ready # (agy --server)',
  'echo "$(printf \'(agy)\')"',
  'if true; then "then" agy; fi',
])('ignores agy outside the program position in %s', (command) => {
  expect(isAgyCommand(command)).toBe(false);
});

it.each([
  'case "$MODE" in local) echo ready ;; agy) echo unavailable ;; esac',
  'case "$MODE" in\n  (local|agy) codex ;;\n  *) claude ;;\nesac',
  'case "$MODE" in local) case "$X" in agy) echo no ;; esac ;; agy) codex ;; esac',
  'agy() { echo unavailable; }; codex',
  'agy ( ) { echo unavailable; }; claude',
])('ignores shell syntax names in %s', (command) => {
  expect(isAgyCommand(command)).toBe(false);
});

it.each([
  'case "$MODE" in local) echo ready ;; other) agy --server ;; esac',
  'case "$MODE" in local) (agy) ;; esac',
  'case "$MODE" in agy) codex ;; esac; agy --server',
  'helper() { echo ready; }; agy --server',
])('recognizes a launch alongside shell syntax in %s', (command) => {
  expect(isAgyCommand(command)).toBe(true);
});

it.each([
  'agy --version',
  'env NO_COLOR=1 /opt/bin/agy --help',
  'command agy models',
  'agy --server models',
  'agy --model abc models',
  'agy --project=work server status',
  'agy usage --json',
  'agy login --status',
  'agy server status',
  'agy conversations list',
  "bash -c 'agy mcp list'",
])('ignores preliminary agy checks before Codex in %s', (check) => {
  expect(isAgyCommand(check + ' >/dev/null 2>&1 && exec codex')).toBe(false);
  expect(isAgyCommand(check + ' && exec agy --server')).toBe(true);
});

it.each([
  'agy --server --model models',
  'agy --model --version',
  'agy --model $OPTIONAL models',
  'agy login --status=false',
  'agy --prompt-interactive "server status"',
  'agy -- models',
  'agy agentview',
  'agy login',
])('keeps protecting interactive commands in %s', (command) => {
  expect(isAgyCommand(command + ' && codex')).toBe(true);
});

it.each(['-v', '-V', '-pv', '-p -V'])('ignores a command %s lookup of agy', (flags) => {
  expect(isAgyCommand('command ' + flags + ' agy >/dev/null && codex')).toBe(false);
  expect(isAgyCommand('command ' + flags + ' agy && command -p agy --server')).toBe(true);
});

it.each(['-q', '-s', '-a', '-v', '-sq', '-vq', '--query', '--quiet', '--search', '--all'])(
  'distinguishes a Fish command %s lookup from a later launch',
  (flag) => {
    const lookup = 'command ' + flag + ' agy; and ';
    expect(isAgyCommand(lookup + 'codex', 'fish')).toBe(false);
    expect(isAgyCommand(lookup + 'command agy --server', 'fish')).toBe(true);
  },
);

it('keeps command -p launches in Bash and plain command launches in Fish', () => {
  expect(isAgyCommand('command -p agy --server', 'bash')).toBe(true);
  expect(isAgyCommand('command agy --server', 'fish')).toBe(true);
});

it.each([
  'launch() { agy --server; }',
  'function launch { echo ready; agy --server; }',
  'function launch() { { echo "}"; agy --server; }; }',
  'launch ()\n{\n  HOME=/work agy --server\n}',
  'launch() (agy --server)',
  'launch() # optional Gemini helper\n{ agy --server; }',
])('only scans the function body when called in %s', (definition) => {
  expect(isAgyCommand(definition + '; codex --profile launch')).toBe(false);
  expect(isAgyCommand(definition + '; launch')).toBe(true);
});

it('keeps nested function braces inside the outer definition', () => {
  const helper = 'outer() { { inner() { agy --server; }; }; inner; }; ';
  expect(isAgyCommand(helper + 'outer')).toBe(true);
  expect(isAgyCommand(helper + 'codex')).toBe(false);
  const unused = 'outer() { { inner() { codex; }; }; agy --server; }; ';
  expect(isAgyCommand(unused + 'codex')).toBe(false);
  expect(isAgyCommand(unused + 'outer')).toBe(true);
  expect(isAgyCommand('outer() { { inner() { codex; }; }; agy() { codex; }; }; agy')).toBe(true);
});

it('checks the script in literal shell wrappers and ignores other arguments', () => {
  expect(isAgyCommand("env FLAG=1 /bin/bash -lc 'exec agy --server'")).toBe(true);
  expect(isAgyCommand("command sh -c 'exec agy --server'")).toBe(true);
  expect(isAgyCommand("bash --norc -c -- 'launch() { agy; }; launch'")).toBe(true);
  expect(isAgyCommand("zsh -fc 'noglob agy'")).toBe(true);
  expect(isAgyCommand("fish --no-config -c 'command -q agy; and codex'")).toBe(false);
  expect(isAgyCommand("fish --no-config -c 'command agy --server'")).toBe(true);
  expect(isAgyCommand("fish -Nc 'agy --server'")).toBe(true);
  expect(isAgyCommand("fish -c 'echo ok' --command='agy'")).toBe(true);
  expect(isAgyCommand("fish -c 'agy' -n; codex")).toBe(false);
  expect(isAgyCommand("bash -c 'exec codex' agy")).toBe(false);
  expect(isAgyCommand("bash -c 'echo agy; codex'")).toBe(false);
  expect(isAgyCommand("bash -n -c 'agy'; codex")).toBe(false);
  expect(isAgyCommand('sh script.sh -c agy')).toBe(false);
  expect(isAgyCommand("echo sh -c 'exec agy'")).toBe(false);
  expect(isAgyCommand("agy() { codex; }; sh -c 'agy'")).toBe(true);
});

it('keeps shell functions in the scope that defined them', () => {
  expect(isAgyCommand('(codex() { agy; }); codex')).toBe(false);
  expect(isAgyCommand('(agy() { codex; }); agy --server')).toBe(true);
  expect(isAgyCommand('(run() { agy; }; run)')).toBe(true);
  expect(isAgyCommand('run() { agy; }; (run() { codex; }); run')).toBe(true);
  expect(isAgyCommand('agy() { codex; }; unset -f agy; agy')).toBe(true);
  expect(isAgyCommand('run() { helper() { agy; }; codex; }; run')).toBe(false);
  expect(isAgyCommand('run() { helper() { agy; }; helper; }; run')).toBe(true);
  expect(
    isAgyCommand('helper() { codex; }; run() { helper; }; (run; helper() { agy; }; run)'),
  ).toBe(true);
  expect(
    isAgyCommand('run() { helper; }; helper() { agy; }; ((helper() { codex; }; run); run)'),
  ).toBe(true);
});

it('follows function calls with assignments, nested helpers and recursion', () => {
  expect(isAgyCommand('launch() { agy; }; HOME=/work launch')).toBe(true);
  expect(isAgyCommand('launch() { agy; }; noglob launch', 'zsh')).toBe(true);
  expect(isAgyCommand('launch() { agy; }; nocorrect launch', 'zsh')).toBe(true);
  expect(isAgyCommand('launch() { agy; }; run() { launch; }; run')).toBe(true);
  expect(isAgyCommand('run() { run; }; run; codex')).toBe(false);
  expect(isAgyCommand('launch() { agy; }; unset -f launch; launch')).toBe(false);
});

it.each([
  'builtin',
  'command',
  'builtin --',
  'command -p --',
  'builtin command',
  'command builtin',
])('tracks function removal through a wrapped unset using %s', (wrapper) => {
  const remove = wrapper + ' unset -f agy';
  const shadow = 'agy() { codex; }; ';
  expect(isAgyCommand(shadow + remove + '; agy --server')).toBe(true);
  expect(isAgyCommand(shadow + '(' + remove + '); agy --server')).toBe(false);
  expect(isAgyCommand(shadow + wrapper + ' unset -v agy; agy')).toBe(false);
});

it('allows for both variable and function removal after a bare Bash unset', () => {
  const shadow = 'agy() { codex; }; ';
  expect(isAgyCommand(shadow + 'unset agy; agy --server')).toBe(true);
  expect(isAgyCommand(shadow + 'builtin unset -- other agy; agy')).toBe(true);
  expect(isAgyCommand(shadow + 'command unset agy; agy', 'sh')).toBe(true);
  expect(isAgyCommand('launch() { agy; }; launch=1; unset launch; launch')).toBe(true);
  expect(isAgyCommand(shadow + '(unset agy); agy')).toBe(false);
  expect(isAgyCommand(shadow + 'unset -n agy; agy')).toBe(false);
  expect(isAgyCommand(shadow + 'unset -f -f agy; agy')).toBe(true);
  expect(isAgyCommand(shadow + 'unset -nf agy; agy')).toBe(true);
  expect(isAgyCommand(shadow + 'unset agy; agy', 'zsh')).toBe(false);
  expect(isAgyCommand('launch() { agy; }; unset -f -- launch; launch')).toBe(false);
});

it('distinguishes a wrapped unset in Zsh from an external command', () => {
  const shadow = 'agy() { codex; }; ';
  expect(isAgyCommand(shadow + 'builtin unset -f agy; agy', 'zsh')).toBe(true);
  expect(isAgyCommand(shadow + 'command unset -f agy; agy', 'zsh')).toBe(false);
});

it('ignores a wrapped unset in a lookup or argument', () => {
  const shadow = 'agy() { codex; }; ';
  expect(isAgyCommand(shadow + 'command -v unset -f agy; agy')).toBe(false);
  expect(isAgyCommand(shadow + 'echo builtin unset -f agy; agy')).toBe(false);
});

it('resolves functions after Bash timing options', () => {
  const launch = 'launch() { agy --server; }; ';
  expect(isAgyCommand(launch + 'time -p launch')).toBe(true);
  expect(isAgyCommand(launch + 'time -p -- NO_COLOR=1 launch')).toBe(true);
  expect(isAgyCommand(launch + 'time -- launch')).toBe(true);
  expect(isAgyCommand(launch + 'time -p codex launch')).toBe(false);
  expect(isAgyCommand(launch + 'time "-p" launch')).toBe(false);
  expect(isAgyCommand(launch + 'time -p launch', 'fish')).toBe(false);
});

it('only scans a Fish function when the profile calls it', () => {
  const definition = 'function launch; if true; echo ready; end; agy --server; end; ';
  expect(isAgyCommand(definition + 'codex', 'fish')).toBe(false);
  expect(isAgyCommand(definition + 'launch', 'fish')).toBe(true);
  expect(isAgyCommand(definition + 'functions -e launch; launch', 'fish')).toBe(false);
  expect(isAgyCommand(definition + 'agy --server', 'fish')).toBe(true);
  expect(isAgyCommand('function --help; agy --server', 'fish')).toBe(true);
});

it.each([
  'if false; then agy() { codex; }; fi; agy --server',
  'false && agy() { codex; }; agy --server',
  'true || { echo skip; agy() { codex; }; }; agy --server',
  'case no in yes) agy() { codex; } ;; esac; agy --server',
  'while false; do agy() { codex; }; done; agy --server',
  'setup() { agy() { codex; }; }; false && setup; agy --server',
  'launch() { agy --server; }; if false; then launch() { codex; }; fi; launch',
  'launch() { agy --server; }; false && unset -f launch; launch',
  'if test -n "$WORK"; then launch() { agy; }; else launch() { codex; }; fi; launch',
])('keeps possible agy launches after a conditional function change in %s', (profile) => {
  expect(isAgyCommand(profile)).toBe(true);
});

it('keeps the external command available after a skipped branch in Fish and Zsh', () => {
  expect(isAgyCommand('if false; function agy; codex; end; end; agy --server', 'fish')).toBe(true);
  expect(isAgyCommand('false; and function agy; codex; end; agy --server', 'fish')).toBe(true);
  expect(isAgyCommand('true; or function agy; codex; end; agy --server', 'fish')).toBe(true);
  expect(isAgyCommand('if false; then agy() { codex; }; fi; agy --server', 'zsh')).toBe(true);
});

it('ignores unused conditional functions and honors definite replacements', () => {
  expect(isAgyCommand('if false; then launch() { agy; }; fi; codex')).toBe(false);
  expect(isAgyCommand('agy() { codex; }; agy --server')).toBe(false);
  expect(isAgyCommand('run() { false && { echo ignored; }; agy() { codex; }; agy; }; run')).toBe(
    false,
  );
  expect(isAgyCommand('if test -n "$X"; then run() { agy; }; fi; run() { codex; }; run')).toBe(
    false,
  );
});

it('skips heredoc text and resumes scanning after the last delimiter', () => {
  expect(isAgyCommand("cat <<'EOF'\nagy --server\nEOF\nclaude")).toBe(false);
  const docs = 'cat <<ONE <<-"END-TWO" | cat\nagy\nONE\n\tagy --server\n\tEND-TWO\n';
  expect(isAgyCommand(docs + 'codex')).toBe(false);
  expect(isAgyCommand(docs + 'agy --server')).toBe(true);
  expect(isAgyCommand("echo '<<EOF'\nagy --server")).toBe(true);
  expect(isAgyCommand('cat <<< example\nagy --server')).toBe(true);
});

it.each([
  "env -S 'agy --server'",
  'env -S"NO_COLOR=1 agy --server"',
  "env --split-string 'agy --server'",
  "env -iS'/opt/agy --server'",
  "env --split-string='-u COLOR /opt/agy --server'",
  'env -S \'"/tools dir/agy" --server\'',
  "env -S 'agy\\_--server'",
  "exec /usr/bin/env -S '-C /work agy' --server",
])('recognizes the Antigravity program inside %s', (command) => {
  expect(isAgyCommand(command)).toBe(true);
});

it.each([
  "env -S 'codex --profile agy'",
  "env --split-string='echo ; agy --server'",
  "env -S 'LABEL=agy codex'",
  "env -S '-a agy codex'",
  "env -S '# agy --server' codex",
  "env -S '-C /opt/agy codex'",
  "echo env -S 'agy --server'",
  "env -S 'codex' -S 'agy --server'",
])('ignores mentions of agy in %s', (command) => {
  expect(isAgyCommand(command)).toBe(false);
});

it('distinguishes Bash builtin command launches from lookups', () => {
  expect(isAgyCommand('builtin command agy --server')).toBe(true);
  expect(isAgyCommand('builtin command -v agy && codex')).toBe(false);
  expect(isAgyCommand('builtin command codex --profile agy')).toBe(false);
  expect(isAgyCommand('builtin command agy --server', 'fish')).toBe(false);
});

it('recognizes Bash builtin exec without mistaking the process name for the executable', () => {
  expect(isAgyCommand('(builtin exec agy --server)')).toBe(true);
  expect(isAgyCommand('builtin -- exec -a helper "/tools dir/agy" --server')).toBe(true);
  expect(isAgyCommand('command builtin exec env NO_COLOR=1 agy')).toBe(true);
  expect(isAgyCommand('builtin builtin exec agy')).toBe(true);
  expect(isAgyCommand('(builtin exec -a agy codex)')).toBe(false);
  expect(isAgyCommand('builtin exec codex --profile agy')).toBe(false);
  expect(isAgyCommand('builtin echo exec agy')).toBe(false);
  expect(isAgyCommand('env builtin exec agy')).toBe(false);
  expect(isAgyCommand('builtin exec agy', 'fish')).toBe(false);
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
