import { expect, it } from 'vitest';
import {
  addAgentArguments,
  agentPrompt,
  agyCommand,
  bashCommands,
  claudeCommand,
  codexCommand,
  codexHasPrompt,
  codexPrompt,
  isAgyCommand,
  profileCommands,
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

it('lists profile programs in execution order through prefixes and nested shells', () => {
  expect(
    profileCommands(
      'builtin -- cd repo && command -v sh && command -p env -i sh -c "sh -c \'claude; exec cat\'" && echo done',
    ),
  ).toEqual([
    { program: 'cd', args: ['repo'] },
    { program: 'claude', args: [] },
    { program: 'cat', args: [] },
    { program: 'echo', args: ['done'] },
  ]);
});

it('keeps pipeline stages together across shells and separates later commands', () => {
  const commands = profileCommands("claude |& tee log; sh -c 'codex | cat; bash'")!;
  const groups = commands.map(({ pipeline }) => pipeline);
  expect(groups[0]).toBeDefined();
  expect(groups[1]).toBe(groups[0]);
  expect(groups[2]).toBeDefined();
  expect(groups[2]).not.toBe(groups[0]);
  expect(groups[3]).toBe(groups[2]);
  expect(groups[4]).toBeUndefined();
});

it('keeps profile commands inside groups and quoted shell scripts in order', () => {
  expect(profileCommands("if true; then (cd repo && sh -c 'claude; exec cat'); fi")).toEqual([
    { program: 'true', args: [] },
    { program: 'cd', args: ['repo'] },
    { program: 'claude', args: [] },
    { program: 'cat', args: [] },
  ]);
});

it.each([
  ['later() { claude; }; codex; later', ['codex', 'claude']],
  ['unused() { claude; }; codex', ['codex']],
  ['later() { claude; }; first() { codex; }; VAR=1 first; later', ['codex', 'claude']],
  ['run() { helper; }; helper() { codex; }; run; run', ['codex', 'codex']],
  ['run() { claude; }; (run() { codex; }; run); run', ['codex', 'claude']],
  ['codex() { claude; }; command codex; codex', ['codex', 'claude']],
  ['codex() { claude; }; sh -c "codex"; codex', ['codex', 'claude']],
  ['codex() { claude; }; unset -f codex; codex', ['unset', 'codex']],
  ['run() { claude; }; run() { codex; }; run', ['codex']],
  ['codex() { claude; }; builtin unset -f codex; codex', ['unset', 'codex']],
] as const)('lists profile functions in call order for %s', (command, programs) => {
  expect(profileCommands(command)?.map(({ program }) => program)).toEqual(programs);
});

it.each(['run() { run; }; run; codex', 'test -f flag && run() { claude; }; run; codex'])(
  'leaves the recipient unknown for an uncertain profile function in %s',
  (profile) => {
    expect(profileCommands(profile)).toBeUndefined();
  },
);

it.each([
  "eval 'claude; exec cat'",
  'builtin eval "$profile"',
  'sh -c \'eval "$profile"\'',
  'run() { eval "$1"; }; run claude',
])('leaves the recipient unknown when a profile executes eval in %s', (profile) => {
  expect(profileCommands(profile)).toBeUndefined();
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

it('bypasses the profile PATH for repeated command -p flags', () => {
  expect(agyCommand('PATH=/custom/bin command -pp agy')?.searchPath).toBeNull();
  expect(agyCommand('PATH=/custom/bin command -ppp -p -- agy')?.searchPath).toBeNull();
  expect(agyCommand('PATH=/custom/bin command -ppv agy')).toBeUndefined();
});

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

it('resolves shell-specific Gemini launches and home changes', () => {
  expect(agyCommand('launch() { agy; }; HOME=/work noglob launch', 'zsh')).toEqual({
    home: '/work',
  });
  expect(agyCommand('builtin export HOME=/work; agy', 'zsh')).toEqual({ home: null });
  expect(agyCommand('launch() { agy; }; time -p launch')).toEqual({ home: undefined });
  for (const shell of ['csh', 'tcsh']) {
    expect(agyCommand('setenv HOME "/work home"; agy', shell)).toEqual({ home: '/work home' });
    expect(agyCommand('setenv HOME "~/work"; agy', shell)).toEqual({ home: null });
    expect(agyCommand('unsetenv HOME; agy', shell)).toEqual({ home: null });
  }
});

it('uses the home visible to agy inside a literal shell wrapper', () => {
  expect(agyCommand("env HOME=/outer sh -c 'exec agy'")).toEqual({ home: '/outer' });
  expect(agyCommand("HOME=/outer bash -lc 'HOME=/inner agy'")).toEqual({ home: '/inner' });
  expect(agyCommand("HOME=/outer sh -c 'HOME=~/relative agy'")).toEqual({ home: null });
  expect(agyCommand("bash -c 'unset HOME; agy'")).toEqual({ home: null });
  expect(agyCommand("bash -c 'exec codex' agy")).toBeUndefined();
  expect(agyCommand("bash -n -c 'agy'; codex")).toBeUndefined();
  expect(agyCommand("fish -c 'command -q agy; and codex'")).toBeUndefined();
  expect(agyCommand("fish -Nc 'command agy'")).toEqual({ home: undefined });
  expect(agyCommand("sh -c 'USERPROFILE=/work agy'", 'bash', 'USERPROFILE')).toEqual({
    home: '/work',
  });
});

it('checks possible function bindings before choosing the Gemini home', () => {
  expect(agyCommand('if false; then agy() { codex; }; fi; agy')).toEqual({ home: undefined });
  expect(agyCommand('agy() { codex; }; unset agy; agy')).toEqual({ home: undefined });
  expect(agyCommand('agy() { codex; }; unset -v agy; agy')).toBeUndefined();
  expect(agyCommand('run() { HOME=/a agy; }; test -z "$X" && run() { HOME=/b agy; }; run')).toEqual(
    { home: null },
  );
  expect(agyCommand('run() { HOME=/a agy; }; false && unset -f run; run')).toEqual({ home: '/a' });
  expect(agyCommand('if false; then run() { agy; }; fi; run() { codex; }; run')).toBeUndefined();
  expect(
    agyCommand(
      'change() { declare -gx HOME=/work; }; test -z "$X" && change() { echo hi; }; change; agy',
    ),
  ).toEqual({ home: null });
});

it('keeps Bash array values out of the command list', () => {
  expect(isAgyCommand('agents=(agy --server); codex')).toBe(false);
  expect(isAgyCommand('declare -a agents; agents+=(\nagy "a )"\n); claude')).toBe(false);
  expect(agyCommand('names=(agy); HOME=/work agy')).toEqual({ home: '/work' });
  expect(agyCommand('declare -a HOME=(/work); agy')).toEqual({ home: null });
  expect(agyCommand('HOME+=(/alt); agy')).toEqual({ home: null });
  expect(agyCommand('HOME[0]=/alt; agy')).toEqual({ home: null });
  expect(agyCommand('HOME+=/alt agy')).toEqual({ home: null });
  expect(agyCommand('echo HOME[0]=/alt; agy')).toEqual({ home: undefined });
});

it('distinguishes Bash arithmetic from a subshell launch', () => {
  expect(isAgyCommand('(( agy + 1 )); codex')).toBe(false);
  expect(isAgyCommand('for (( agy = 0; agy < 1; agy++ )); do codex; done')).toBe(false);
  expect(agyCommand('(( agy | (1 << 2) )); HOME=/work agy')).toEqual({ home: '/work' });
  expect(agyCommand('(( HOME = 3 )); agy')).toEqual({ home: null });
  expect(agyCommand('(( HOME <<= 1 )); agy')).toEqual({ home: null });
  expect(agyCommand('echo "$(( HOME++ ))"; agy')).toEqual({ home: null });
  expect(agyCommand('echo "(( HOME = 3 ))"; agy')).toEqual({ home: undefined });
  expect(isAgyCommand('((agy); (echo example))')).toBe(true);
  expect(agyCommand('( (HOME=/work agy) )')).toEqual({ home: '/work' });
});

it.each(['((HOME=42))', 'echo "$((HOME=42))"', '[[ HOME=42 -eq 42 ]]', ': "${items[HOME=42]}"'])(
  'keeps the final arithmetic write in a Bash subshell local to that shell in %s',
  (write) => {
    expect(agyCommand('( ' + write + ' ); agy')).toEqual({ home: undefined });
    expect(agyCommand('( ' + write + '; agy )')).toEqual({ home: null });
    expect(agyCommand('{ ' + write + '; }; agy')).toEqual({ home: null });
  },
);

it('preserves the caller’s launcher path after a subshell evaluates an arithmetic expression', () => {
  expect(agyCommand('PATH=/bin; ( ((PATH=42)) ); agy')?.searchPath).toBe('/bin');
});

it('tracks writes inside embedded arithmetic expansions', () => {
  expect(agyCommand('echo "prefix $(( HOME = 42 ))"; agy')).toEqual({ home: null });
  expect(agyCommand('v=prefix$((HOME=1))suffix; agy')).toEqual({ home: null });
  expect(agyCommand('v=(prefix$((HOME=42))); agy')).toEqual({ home: null });
  expect(agyCommand('echo "a$((3))b$((HOME=(4+2)))"; agy', 'zsh')).toEqual({ home: null });
  expect(agyCommand('echo "prefix $((PATH=1))"; agy')?.searchPath).toBeNull();
  expect(
    agyCommand('echo "prefix $((USERPROFILE=1))"; agy', 'bash', 'USERPROFILE')?.home,
  ).toBeNull();
  expect(agyCommand('echo "prefix $((HOME=1))" | cat; agy')).toEqual({ home: undefined });
  expect(agyCommand('echo "prefix $((HOME=1))"; HOME=/work agy')).toEqual({ home: '/work' });
});

it('ignores literal text and subshell writes around embedded arithmetic', () => {
  for (const word of [
    "'prefix $((HOME=1))'",
    '"prefix \\$((HOME=1))"',
    '"$((3)) HOME=4"',
    '"$(echo $((HOME=3)))"',
    '"prefix $((HOME == 1))"',
  ])
    expect(agyCommand('echo ' + word + '; agy')).toEqual({ home: undefined });
});

it.each([
  'let HOME=42',
  "builtin let 'HOME = 42'",
  "command let n=1 'HOME=n+1'",
  '(( HOME[0] = 4 ))',
  ': "$[HOME=42]"',
  '[[ HOME=42 -eq 42 ]]',
  '[[ 1 -lt "HOME=42" ]]',
  "[[ 'HOME=42 && 2' -eq 1 ]]",
  'x[ HOME=42 ]=v',
  'x[HOME=42]=a',
  'echo "${x[HOME=42]}"',
  'x=test; echo "${x:HOME=1}"',
])('leaves the Gemini folder unknown after Bash arithmetic in %s', (setup) => {
  expect(agyCommand(setup + '; agy')).toEqual({ home: null });
});

it('limits Bash arithmetic writes to the affected scope and variable', () => {
  expect(agyCommand("bash -c 'let USERPROFILE=1; agy'", 'sh', 'USERPROFILE')?.home).toBeNull();
  expect(agyCommand('let PATH=1; agy')?.searchPath).toBeNull();
  expect(agyCommand('let HOME=42; HOME=/fixed agy')?.home).toBe('/fixed');
  for (const setup of [
    'let HOME=42 | cat',
    '(let HOME=42)',
    'let "OTHER=HOME==42"',
    'echo "let HOME=42"',
    "echo '$[HOME=42]'",
    'echo "${x:-HOME=42}"',
    'echo "x[HOME=42]=a"',
    "[[ -n 'HOME=42 -eq 1' ]]",
    '[[ HOME=42 == HOME=42 && 1 -eq 1 ]]',
  ])
    expect(agyCommand(setup + '; agy')).toEqual({ home: undefined });
});

it.each([
  'items=([HOME=42]=v)',
  "declare -a items='([HOME=42]=v)'",
  'declare -a items=([0]=x [HOME=42]=v)',
  'declare -a items; declare "items[HOME=42]=v"',
  'items=(x); unset "items[HOME=42]"',
  'printf -v "items[HOME=42]" hi',
  'read "items[HOME=42]" <<< hi',
  '[[ -v "items[HOME=42]" ]]',
  'test -v "items[HOME=42]"',
  'items=(x); echo "${#items[HOME=42]}"',
  'items=(x); echo "${items[0]:HOME=42}"',
])('leaves the Gemini folder unknown when Bash evaluates an array index in %s', (setup) => {
  expect(agyCommand(setup + '; agy')).toEqual({ home: null });
});

it('keeps literal Bash array keys and isolated index writes out of the Gemini home', () => {
  for (const setup of [
    'declare -A items; items[HOME=42]=v',
    'declare -A items=([HOME=42]=v)',
    'declare -A items; echo "${items[HOME=42]}"',
    'items=("literal [HOME=42]=v")',
    "text='([HOME=42]=v)'",
    'echo "items[HOME=42]=v"',
    '[[ -n "items[HOME=42]" ]]',
    'printf "%s" "items[HOME=42]"',
    'items=([HOME=42]=v) | cat',
    '(printf -v "items[HOME=42]" hi)',
  ])
    expect(agyCommand(setup + '; agy')?.home, setup).toBeUndefined();
  expect(agyCommand('items=([HOME=42]=v); HOME=/fixed agy')?.home).toBe('/fixed');
});

it.each([
  'while true; do HOME=/work; break; done',
  'until false; do HOME=/work; break; done',
  'print /work | while read HOME; do break; done',
  'while true && true; do HOME=/work; break; done',
  'while true; do while true; do HOME=/work; break; done; break; done',
  'repeat 1 do HOME=/work; done',
  'repeat 1 { HOME=/work; }',
  'for HOME (/work) do :; done',
  'while (( 1 )) { HOME=/work; break; }',
  'repeat 1; do HOME=/work; done',
  'repeat 1 ; do HOME=/work; done',
  'for HOME (/work) ; do :; done',
  'foreach HOME (/work)\n :\nend',
  'for HOME (/work); do :; done',
  'for HOME (/work) { :; }',
  'for HOME in /work; { :; }',
])('scopes the Zsh pipeline loop %s to its stage', (loop) => {
  expect(agyCommand(loop + ' | cat; agy', 'zsh')).toEqual({ home: undefined });
  expect(agyCommand(loop + '; agy', 'zsh')).toEqual({ home: null });
});

it('keeps the Zsh loop home inside a piped launch', () => {
  expect(agyCommand('while (( 1 )) { break; }; for x in x; do :; done; agy', 'zsh')).toEqual({
    home: undefined,
  });
  expect(agyCommand('for HOME (/work) : | cat; agy', 'zsh')).toEqual({ home: null });
  expect(agyCommand('while read HOME; do agy; done | cat', 'zsh')).toEqual({ home: null });
  expect(agyCommand('print /work | while read HOME; do :; done |& cat; agy', 'zsh')).toEqual({
    home: undefined,
  });
  expect(agyCommand("zsh -c 'while true; do HOME=/work; break; done | cat; agy'")).toEqual({
    home: undefined,
  });
});

it('keeps Bash pipeline changes in the stage that made them', () => {
  const inherited = { home: undefined };
  expect(agyCommand('declare -gx HOME=/work | cat; agy')).toEqual(inherited);
  expect(agyCommand('true | declare -gx HOME=/work; agy')).toEqual(inherited);
  expect(agyCommand('declare -gx HOME=/work |& agy')).toEqual(inherited);
  expect(agyCommand('true |\n { declare -gx HOME=/work; }; agy')).toEqual(inherited);
  expect(agyCommand('{ declare -gx HOME=/work; } | cat; agy')).toEqual(inherited);
  expect(agyCommand('setup() { declare -gx HOME=/work; }; setup | cat; agy')).toEqual(inherited);
  expect(isAgyCommand('agy() { codex; }; unset -f agy | cat; agy')).toBe(false);
  expect(agyCommand('true | { declare -gx HOME=/work; agy; }')).toEqual({ home: '/work' });
  expect(agyCommand('HOME=/work agy | cat')).toEqual({ home: '/work' });
  expect(agyCommand('{ declare -gx HOME=/work; }; agy')).toEqual({ home: '/work' });
});

it('uses the final Bash pipeline stage for lastpipe with job control off', () => {
  const script = 'true | declare -gx HOME=/work; agy --server';
  expect(agyCommand("bash -O lastpipe -c '" + script + "'")).toEqual({ home: '/work' });
  expect(agyCommand("bash -Oc lastpipe 'true | { declare -gx HOME=/work; }; agy'")).toEqual({
    home: '/work',
  });
  expect(agyCommand('set +m; shopt -s lastpipe; ' + script)).toEqual({ home: '/work' });
  expect(agyCommand("bash -O lastpipe -c 'echo /work | read HOME; agy'")).toEqual({ home: null });
  expect(agyCommand("bash -O lastpipe -c 'true | export PATH=/tools; agy'")?.searchPath).toBe(
    '/tools',
  );
});

it('keeps earlier and background stages isolated with lastpipe and avoids guessing when job control is uncertain', () => {
  const scan = (script: string) => agyCommand("bash -O lastpipe -c '" + script + "'");
  const script = 'true | declare -gx HOME=/work; agy';
  expect(scan('true | declare -gx HOME=/work | cat; agy')).toEqual({ home: undefined });
  expect(scan('true | declare -gx HOME=/work & agy')).toEqual({ home: undefined });
  expect(scan('shopt -u lastpipe; ' + script)).toEqual({ home: undefined });
  expect(agyCommand("bash -O lastpipe +O lastpipe -c '" + script + "'")).toEqual({
    home: undefined,
  });
  expect(agyCommand("bash -mO lastpipe -c '" + script + "'")).toEqual({ home: null });
  expect(scan('set -o monitor; ' + script)).toEqual({ home: null });
  expect(scan('test -n "$RUN" && ' + script)).toEqual({ home: null });
  expect(scan('test -n "$RUN" && true | cat | { declare -gx HOME=/work; }; agy')).toEqual({
    home: null,
  });
  expect(scan('false && ' + script)).toEqual({ home: undefined });
  expect(scan('false && true | cat | { declare -gx HOME=/work; }; agy')).toEqual({
    home: undefined,
  });
  expect(scan('true | (declare -gx HOME=/work); agy')).toEqual({ home: undefined });
  expect(scan('test -n "$RUN" && shopt -u lastpipe; ' + script)).toEqual({ home: null });
});

it('distinguishes Bash conditional operands from agent launches', () => {
  expect(isAgyCommand('[[ -n "$HOME" && agy == "$MODE" ]]; codex')).toBe(false);
  expect(isAgyCommand('if [[ "$MODE" == local || agy ]]; then claude; fi')).toBe(false);
  expect(isAgyCommand('[[ " ]] " && ( agy == "$MODE" ) ]]; codex')).toBe(false);
  expect(agyCommand('[[ ( agy == "$MODE" ) ]] && HOME=/bar agy')).toEqual({ home: '/bar' });
  expect(agyCommand('if [[ "$MODE" == agy ]]; then agy; fi')).toEqual({ home: undefined });
  expect(isAgyCommand('echo [[ && agy')).toBe(true);
});

it('keeps Bash loop conditions, branches and bodies in the same pipeline stage', () => {
  const inherited = { home: undefined };
  expect(agyCommand('true | while true; do export HOME=/work; break; done; agy')).toEqual(
    inherited,
  );
  expect(agyCommand('until false; do HOME=/work; break; done | cat; agy')).toEqual(inherited);
  expect(agyCommand('true | if true; then export HOME=/work; fi; agy')).toEqual(inherited);
  expect(agyCommand('echo /work | while read HOME; do agy; done')).toEqual({ home: null });
  expect(agyCommand('while read HOME; do agy; done | cat')).toEqual({ home: null });
  expect(
    agyCommand('true | while true; do if true; then { HOME=/fixed agy; }; fi; break; done'),
  ).toEqual({ home: '/fixed' });
  expect(agyCommand('true | for HOME in /work; do while false; do :; done; done; agy')).toEqual(
    inherited,
  );
});

it('keeps a complete case command in its pipeline stage', () => {
  const branch = 'case local in local) declare -gx HOME=/work ;; esac';
  expect(agyCommand(branch + ' | cat; agy --server')).toEqual({ home: undefined });
  expect(agyCommand('declare -gx HOME=/start; true | ' + branch + '; agy')).toEqual({
    home: '/start',
  });
  expect(agyCommand('case x in x|y) ' + branch + ' ;; esac | agy')).toEqual({ home: undefined });
  expect(agyCommand('case x in x) HOME=/fixed agy ;; esac | cat')).toEqual({ home: '/fixed' });
  expect(agyCommand('echo /work | case x in x) read HOME; agy ;; esac')).toEqual({ home: null });
  expect(agyCommand('case x in x|y) export HOME=/work ;; esac; agy')).toEqual({ home: null });
  expect(agyCommand(branch + '; agy')).toEqual({ home: null });
  expect(agyCommand(branch + ' | cat; agy', 'zsh')).toEqual({ home: undefined });
  expect(agyCommand('true | ' + branch + '; agy', 'zsh')).toEqual({ home: null });
});

it('keeps complete Bash loops in their pipeline stage', () => {
  const inherited = { home: undefined };
  expect(agyCommand('true | for HOME in /work; do :; done; agy')).toEqual(inherited);
  expect(agyCommand('for HOME in /work; do :; done | agy')).toEqual(inherited);
  expect(agyCommand('true | select HOME in /work; do break; done; agy')).toEqual(inherited);
  expect(agyCommand('true | for dir in /work; do export HOME=$dir; done; agy')).toEqual(inherited);
  expect(agyCommand('true | for HOME in /work; do while false; do :; done; agy; done')).toEqual({
    home: null,
  });
  expect(agyCommand('true | for HOME in /work; do { HOME=/fixed agy; }; done')).toEqual({
    home: '/fixed',
  });
  expect(
    agyCommand(
      'declare -gx HOME=/start; true |\nfor a in x; do for HOME in /work; do :; done; done; agy',
    ),
  ).toEqual({ home: '/start' });
  expect(agyCommand('true | for HOME in /work; do :; done; agy', 'zsh')).toEqual({ home: null });
  expect(agyCommand('for HOME in /work; do :; done | cat; agy', 'zsh')).toEqual(inherited);
});

it('keeps Zsh array elements and conditional operands out of Gemini setup', () => {
  const zsh = (command: string) => agyCommand(command, 'zsh');
  expect(zsh('agents=(agy --server); codex')).toBeUndefined();
  expect(zsh('typeset -a checklist; checklist+=(agy "value )"); claude')).toBeUndefined();
  expect(zsh('[[ -n "$HOME" && agy == "$MODE" ]]; codex')).toBeUndefined();
  expect(zsh('if [[ -n foo || agy == "$MODE" ]]; then claude; fi')).toBeUndefined();
  expect(zsh('(( agy + 1 )); codex')).toBeUndefined();
  expect(zsh('typeset -a agents=(agy); HOME=/explicit agy')).toEqual({ home: '/explicit' });
  expect(zsh('if [[ ( agy == "$MODE" ) ]]; then HOME=/work agy; fi')).toEqual({ home: '/work' });
  expect(zsh('if [[ -n foo ]]; then typeset -gx HOME=/work; fi | cat; agy')).toEqual({
    home: undefined,
  });
  expect(zsh('if [[ -n x ]] { echo ready; }; agy')).toEqual({ home: undefined });
  expect(zsh('HOME+=/other; agy')).toEqual({ home: null });
  expect(zsh('HOME[1]=x; agy')).toEqual({ home: null });
  expect(zsh('(( HOME = 3 )); agy')).toEqual({ home: null });
});

it.each(['bash', 'zsh'])('checks the home visible after eval in %s', (shell) => {
  const scan = (command: string) => agyCommand(command, shell);
  expect(scan("eval 'export HOME=/work'; agy")).toEqual({ home: null });
  expect(scan('eval "$SETUP"; agy')).toEqual({ home: null });
  expect(scan('eval "$SETUP"; HOME=/fixed agy')).toEqual({ home: '/fixed', searchPath: null });
  expect(scan("eval 'typeset -gx HOME=/work'; agy")).toEqual({ home: '/work' });
  expect(scan("eval 'HOME=/work agy --server'")).toEqual({ home: '/work' });
  expect(scan('HOME=/work eval "agy"')).toEqual({ home: '/work' });
  expect(scan("eval 'HOME=$WORK agy --server'")).toEqual({ home: '$WORK', searchPath: null });
  expect(scan('test -n "$RUN" && eval \'typeset -x HOME=/other\'; agy')).toEqual({ home: null });
  expect(scan("false && eval 'typeset -x HOME=/other'; agy")).toEqual({
    home: shell === 'bash' ? undefined : null,
  });
  expect(scan("eval 'echo agy'; codex")).toBeUndefined();
  expect(scan("(eval 'export HOME=/work'); agy")).toEqual({ home: undefined });
  expect(scan("eval 'export HOME=/work' | cat; agy")).toEqual({ home: undefined });
});

it.each(['bash', 'sh', 'dash', 'zsh'])('scopes read after a piped subshell in %s', (shell) => {
  const expected = { home: shell === 'zsh' ? null : undefined };
  for (const command of [
    '(echo /work) | read HOME; agy',
    '(echo /work) 2>/dev/null | { read -r HOME; }; agy',
    '(echo /work) |\nread HOME; agy',
  ])
    expect(agyCommand(command, shell)).toEqual(expected);
  if (shell === 'bash' || shell === 'zsh')
    expect(agyCommand('(echo /work) |& read HOME; agy', shell)).toEqual(expected);
  expect(agyCommand('(echo /work); read HOME; agy', shell)).toEqual({ home: null });
});

it('keeps only the final Zsh pipeline stage in the calling shell', () => {
  const zsh = (command: string) => agyCommand(command, 'zsh');
  const inherited = { home: undefined };
  expect(zsh('typeset -gx HOME=/work | cat; agy')).toEqual(inherited);
  expect(zsh('typeset -gx HOME=/start; typeset -gx HOME=/work | agy')).toEqual({ home: '/start' });
  expect(zsh('true | typeset -gx HOME=/work |& cat; agy')).toEqual(inherited);
  expect(zsh('{ typeset -gx HOME=/work; } | cat; agy')).toEqual(inherited);
  expect(zsh('setup() { typeset -gx HOME=/work; }; setup | cat; agy')).toEqual(inherited);
  expect(zsh('true | typeset -gx HOME=/work; agy')).toEqual({ home: '/work' });
  expect(zsh('true | { typeset -gx HOME=/work; }; agy')).toEqual({ home: '/work' });
  expect(zsh('read HOME < file | cat; agy')).toEqual(inherited);
  expect(zsh('print /work | read -r HOME; agy')).toEqual({ home: null });
  expect(agyCommand('echo /work | read HOME; agy', 'bash')).toEqual(inherited);
});

it('does not inherit a home bound by a shell loop', () => {
  const unknown = { home: null };
  for (const shell of ['bash', 'sh', 'dash', 'zsh', 'ksh']) {
    expect(agyCommand('for HOME in /one /two; do agy --server; done', shell)).toEqual(unknown);
    expect(agyCommand('for HOME; do :; done; agy', shell)).toEqual(unknown);
    expect(agyCommand('for HOME in /work; do HOME=/fixed agy; done', shell)).toEqual({
      home: '/fixed',
    });
  }
  expect(agyCommand('for USERPROFILE in /one; do agy; done', 'bash', 'USERPROFILE')).toEqual(
    unknown,
  );
  expect(agyCommand('select HOME in /one /two; do agy; done')).toEqual(unknown);
  expect(agyCommand('for HOME in /one /two; agy; end', 'fish')).toEqual(unknown);
  expect(agyCommand('for label HOME in work /dir; do agy; done', 'zsh')).toEqual(unknown);
  expect(agyCommand('foreach HOME (/dir); agy; end', 'zsh')).toEqual(unknown);
  expect(agyCommand('true | for HOME in /dir; do agy; done')).toEqual(unknown);
});

it('keeps loop data and isolated bindings out of the launch home', () => {
  const inherited = { home: undefined };
  expect(agyCommand('for label in HOME; do agy; done', 'zsh')).toEqual(inherited);
  expect(agyCommand('echo for HOME in /work; agy')).toEqual(inherited);
  expect(agyCommand('(for HOME in /work; do :; done); agy')).toEqual(inherited);
  expect(agyCommand('unused() { for HOME in /work; do :; done; }; agy')).toEqual(inherited);
  expect(agyCommand('for HOME in /work; do agy; done', 'bash', 'USERPROFILE')).toEqual(inherited);
});

it('does not guess a home assigned by read', () => {
  for (const shell of ['bash', 'zsh', 'sh']) {
    expect(agyCommand('IFS= read -r HOME < file; agy', shell)).toEqual({ home: null });
    expect(agyCommand('read first HOME && agy', shell)).toEqual({ home: null });
    expect(agyCommand('dest=HOME; read -r "$dest"; agy', shell)).toEqual({ home: null });
    expect(agyCommand('read HOME; HOME=/fixed agy', shell)).toEqual({ home: '/fixed' });
    expect(agyCommand('(read HOME); agy', shell)).toEqual({ home: undefined });
  }
  expect(agyCommand('builtin read -r "HOME?Folder" <<< /work; agy', 'zsh')).toEqual({ home: null });
  expect(agyCommand('command read -r USERPROFILE; agy', 'bash', 'USERPROFILE')).toEqual({
    home: null,
  });
  expect(agyCommand('read -aHOME; agy')).toEqual({ home: null });
  expect(agyCommand('read "HOME[0]"; agy')).toEqual({ home: null });
});

it.each(['bash', 'zsh'])('checks the destination of printf -v in %s', (shell) => {
  const scan = (command: string) => agyCommand(command + '; agy --server', shell);
  const unknown = { home: null };
  const inherited = { home: undefined };
  expect(scan('printf -v HOME "%s" /work')).toEqual(unknown);
  expect(scan('builtin printf -v "HOME" "%s/%s" /work account')).toEqual(unknown);
  expect(scan('printf -v OTHER -v HOME -- "%s" /work')).toEqual(unknown);
  expect(scan('printf -v HOME -v OTHER "%s" /work')).toEqual(inherited);
  expect(scan('printf -v "$dest" "%s" /work')).toEqual(unknown);
  expect(scan('printf -v "HOME[0]" "%s" /work')).toEqual(unknown);
  expect(scan('printf -v OTHER "%s" HOME')).toEqual(inherited);
  expect(scan('printf "%s" -v HOME')).toEqual(inherited);
  expect(scan('printf -- -v HOME')).toEqual(inherited);
  expect(scan('(printf -v HOME /work)')).toEqual(inherited);
  expect(scan('printf -v HOME /work | cat')).toEqual(inherited);
  expect(agyCommand('printf -v HOME /work; HOME=/fixed agy', shell)).toEqual({ home: '/fixed' });
});

it('recognizes the attached Bash printf destination and the Windows profile variable', () => {
  expect(agyCommand('command printf -vHOME /work; agy')).toEqual({ home: null });
  expect(agyCommand('printf -vHOME /work; agy', 'zsh')).toEqual({ home: undefined });
  expect(agyCommand('printf -v USERPROFILE /work; agy', 'bash', 'USERPROFILE')).toEqual({
    home: null,
  });
});

it('distinguishes read targets from prompts, input and ordinary arguments', () => {
  const inherited = { home: undefined };
  expect(agyCommand('read -rp HOME response; agy')).toEqual(inherited);
  expect(agyCommand('read -d HOME other; agy', 'zsh')).toEqual(inherited);
  expect(agyCommand('read -dend HOME <<< /worke; agy', 'zsh')).toEqual({ home: null });
  expect(agyCommand('read answer <<< HOME; agy')).toEqual(inherited);
  expect(agyCommand('echo read HOME; agy')).toEqual(inherited);
  expect(agyCommand('read OTHER; agy')).toEqual(inherited);
});

it('keeps a background list in its own shell scope', () => {
  const inherited = { home: undefined };
  expect(agyCommand('declare -gx HOME=/work & wait; agy')).toEqual(inherited);
  expect(agyCommand('declare -gx HOME=/work && echo ok & wait; agy')).toEqual(inherited);
  expect(agyCommand('{ declare -gx HOME=/work; } & agy')).toEqual(inherited);
  expect(agyCommand('setup() { declare -gx HOME=/work; }; setup & agy')).toEqual(inherited);
  expect(agyCommand('run() { declare -gx HOME=/work & agy; }; run')).toEqual(inherited);
  expect(agyCommand('declare -gx HOME=/work && agy & wait')).toEqual({ home: '/work' });
  expect(agyCommand('agy() { codex; }; unset -f agy & agy')).toBeUndefined();
  expect(agyCommand('declare -gx HOME=/work &>/dev/null; agy')).toEqual({ home: '/work' });
});

it.each([
  '{ declare -gx HOME=/work; } </missing',
  '{ declare -x HOME=/work; } 2>/missing/log',
  'setup() { declare -gx HOME=/work; }; setup </missing',
  'setup() { declare -gx HOME=/work; } </missing; setup',
  'setup() { declare -gx HOME=/work; }; HOME=/temp setup </missing',
  'setup() { declare -gx HOME=/work; }; { setup; } </missing',
  'setup() { local HOME=/temp; declare -gx HOME=/work; }; setup </missing',
  'declare -gx HOME=/work </missing',
])('leaves the home unknown when a redirect may fail in %s', (step) => {
  expect(agyCommand(step + '; agy')?.home).toBeNull();
  expect(agyCommand(step + '; HOME=/right agy')?.home).toBe('/right');
});

it('keeps redirected changes local to the command and its shell', () => {
  const setup = 'setup() { declare -gx HOME=/work; }; ';
  expect(agyCommand(setup + 'setup </dev/null; agy')?.home).toBe('/work');
  expect(agyCommand(setup + 'setup </missing; setup; agy')?.home).toBe('/work');
  expect(agyCommand(setup + 'setup </missing | cat; agy')).toEqual({ home: undefined });
  expect(agyCommand('setup() { local HOME=/work; }; setup </missing; agy')).toEqual({
    home: undefined,
  });
  expect(agyCommand('{ exit; } </missing; HOME=/right agy')?.home).toBe('/right');
  expect(agyCommand('setup() { exit; }; setup </missing; HOME=/right agy')?.home).toBe('/right');
  expect(
    agyCommand('setup() { { return; } </missing; declare -gx HOME=/work; }; setup; agy')?.home,
  ).toBeNull();
  expect(agyCommand('{ declare -gx PATH=/bin; } </missing; agy')?.searchPath).toBeNull();
});

it('checks declaration attributes and the last assignment before choosing a home', () => {
  expect(agyCommand('declare -gx HOME=/a HOME=/b; agy')).toEqual({ home: '/b' });
  expect(agyCommand('readonly HOME=/work; agy')).toEqual({ home: '/work' });
  expect(agyCommand('readonly HOME=/first; HOME=/second agy')).toEqual({ home: null });
  expect(agyCommand('declare -r HOME=/first HOME=/second; agy')).toEqual({ home: null });
  expect(agyCommand('declare -r HOME=/first; declare -x HOME=/second; agy')).toEqual({
    home: null,
  });
  expect(agyCommand('declare +x HOME=/first; declare HOME=/second; agy')).toEqual({ home: null });
  expect(agyCommand('declare -a HOME=/work; agy')).toEqual({ home: null });
  expect(agyCommand('declare -ux HOME=/work; agy')).toEqual({ home: null });
  expect(agyCommand('declare +x HOME=/work; agy')).toEqual({ home: null });
  expect(agyCommand('declare -gx HOME=/work; declare -gx HOME=/other; agy')).toEqual({
    home: '/other',
  });
});

it('distinguishes explicit, inherited and uncertain Antigravity homes', () => {
  expect(agyCommand('env HOME="/work home" agy --server')).toEqual({ home: '/work home' });
  expect(agyCommand('agy --server')).toEqual({ home: undefined });
  expect(agyCommand('env -i agy --server')).toEqual({ home: null });
  expect(agyCommand('HOME=/a agy || HOME=/b agy')).toEqual({ home: null });
  expect(agyCommand('USERPROFILE=C:/work agy', 'bash', 'USERPROFILE')).toEqual({ home: 'C:/work' });
});

it('uses the home at a shell function call and ignores unused assignments', () => {
  const helper = 'launch() { agy --server; }; ';
  expect(agyCommand(helper + 'HOME=/work launch')).toEqual({ home: '/work' });
  expect(agyCommand(helper + 'HOME=/a launch; HOME=/b launch')).toEqual({ home: null });
  expect(agyCommand('setup() { HOME=/work; }; agy')).toEqual({ home: undefined });
  expect(agyCommand('run() { HOME=/other; agy; }; HOME=/work run')).toEqual({ home: null });
  expect(agyCommand('run() { HOME=/inner agy; }; HOME=/work run')).toEqual({ home: '/inner' });
  expect(agyCommand('run() { echo ok; }; HOME=/work run; agy')).toEqual({ home: undefined });
  expect(isAgyCommand('run() { run; }; run; codex')).toBe(false);
  expect(isAgyCommand('launch() { agy; }; run() { launch; }; run')).toBe(true);
});

it.each(['return', 'return 1', 'builtin return', 'command return', '{ return; }'])(
  'ignores declarations and launches after a function exits with %s',
  (exit) => {
    const setup = `setup() { ${exit}; declare -gx HOME=/wrong; agy; }; setup; `;
    expect(agyCommand(setup + 'agy --server')).toEqual({ home: undefined });
    expect(isAgyCommand(setup + 'codex')).toBe(false);
  },
);

it.each([
  'exit',
  'exit 1',
  'builtin exit',
  'command exit 0',
  '{ exit; }',
  'stop() { exit; }; stop',
])('ignores Gemini launches after an unconditional shell exit in %s', (step) => {
  expect(agyCommand(step + '; HOME=/wrong agy')).toBeUndefined();
  expect(agyCommand('HOME=/work agy; ' + step + '; HOME=/wrong agy')?.home).toBe('/work');
});

it.each([
  '(exit; HOME=/wrong agy)',
  'exit | cat',
  'true | exit',
  'exit & wait',
  'if false; then exit; fi',
  'false && exit',
  'exit 0 1',
  'exit() { :; }; exit',
  "bash -c 'exit; HOME=/wrong agy'",
])('keeps the reachable Gemini launch after %s', (step) => {
  expect(agyCommand(step + '; HOME=/right agy')?.home).toBe('/right');
});

it('follows alias exits only when the alias runs in the current shell', () => {
  const quit = 'alias quit=exit\n';
  for (const step of [
    'quit',
    'quit 1',
    'quit 2>/dev/null',
    'alias stop=quit\nstop',
    'run() { quit; }; run',
  ]) {
    expect(agyCommand(quit + step + '; agy'), step).toBeUndefined();
  }
  for (const step of ['false && quit', '(quit)', 'quit | cat', 'quit & wait', 'quit </missing']) {
    expect(agyCommand(quit + step + '; HOME=/right agy')?.home, step).toBe('/right');
  }
  expect(agyCommand('alias stop=:\nfalse && alias stop=exit\nstop; agy')).toBeDefined();
  expect(agyCommand('alias stop=exit\ntest -n "$RUN" && alias stop=:\nstop; agy')).toBeDefined();
  expect(agyCommand('alias stop=exit\nfalse && alias stop=:\nstop; agy')).toBeUndefined();
});

it('limits setup to launches reachable before or after shell replacement', () => {
  const scan = (script: string) =>
    agyCommand(script, 'bash', 'HOME', (file) => file !== '/missing');
  for (const step of [
    'alias jump=exec\njump other',
    "alias jump='exec other'\njump",
    'true && exec other',
    'false || exec other',
    'exec other 2>/dev/null',
    'exec other 2>&1',
    'alias jump=exec\njump other 2>/dev/null',
  ]) {
    expect(scan(step + '; agy'), step).toBeUndefined();
  }
  for (const shell of ['sh', 'dash']) {
    expect(scan(shell + " -c 'exec other; agy'")).toBeUndefined();
    expect(scan(shell + " -c 'exec other; agy'; HOME=/right agy")?.home).toBe('/right');
  }
  expect(scan("alias start='HOME=/work exec agy'\nstart; HOME=/wrong agy")?.home).toBe('/work');
  expect(scan('alias jump=exec\njump /missing && agy || HOME=/right agy')?.home).toBe('/right');
  expect(scan('exec other </missing; HOME=/right agy')?.home).toBe('/right');
  expect(scan('exec other </missing 2>/dev/null; HOME=/right agy')?.home).toBe('/right');
  expect(scan('alias jump=exec\njump other </missing; HOME=/right agy')?.home).toBe('/right');
  expect(scan('false && exec other; HOME=/right agy')?.home).toBe('/right');
  expect(isAgyCommand('alias jump=exec\njump other; agy')).toBe(true);
  expect(scan('exec 1>&-; exit 2>&1; HOME=/right agy')?.home).toBe('/right');
  expect(isAgyCommand('exit 2>&1; agy')).toBe(true);
});

it('skips unreachable commands after unconditional loop control', () => {
  for (const step of ['break', 'continue', 'builtin break', 'command continue 1', '{ break; }']) {
    const loop = `for x in a b; do ${step}; HOME=/wrong agy; done; `;
    expect(agyCommand(loop + 'codex')).toBeUndefined();
    expect(isAgyCommand(loop + 'codex')).toBe(false);
    expect(agyCommand(loop + 'HOME=/right agy')?.home).toBe('/right');
  }
  expect(agyCommand('while true; do break; agy; done; codex')).toBeUndefined();
  expect(
    agyCommand('for x in a; do for y in b; do break; agy; done; HOME=/outer agy; done')?.home,
  ).toBe('/outer');
});

it('counts the nested loops left by break and continue', () => {
  for (const step of ['break 2', 'continue 2', 'builtin break 2', '{ command continue 2; }']) {
    const loop = `for x in a; do for y in b; do ${step}; done; HOME=/wrong agy; done; `;
    expect(agyCommand(loop + 'codex')).toBeUndefined();
    expect(isAgyCommand(loop + 'codex')).toBe(false);
    expect(agyCommand(loop + 'HOME=/right agy')?.home).toBe('/right');
  }
  const inner = 'for y in b; do for z in c; do break 2; done; HOME=/wrong agy; done';
  expect(agyCommand(`for x in a; do ${inner}; HOME=/outer agy; done`)?.home).toBe('/outer');
  expect(agyCommand('for x in a; do while true; do break 2; done; agy; done')).toBeUndefined();
});

it('counts quoted loop items even when they contain spaces or are empty', () => {
  for (const item of [
    "'two words'",
    '""',
    '"*"',
    "'$@'",
    '"$HOME"',
    '"$missing"',
    '""$missing',
    'a\\ b',
    '"$@" "x y"',
  ]) {
    for (const step of ['break 2', 'continue 2']) {
      const loop = `for x in a; do for y in ${item}; do ${step}; done; HOME=/wrong agy; done; `;
      expect(agyCommand(loop + 'codex')).toBeUndefined();
      expect(agyCommand(loop + 'HOME=/right agy')?.home).toBe('/right');
    }
  }
  expect(
    agyCommand(
      "shopt -s nullglob; for a in x; do for b in '/missing/'*; do break 2; done; HOME=/right agy; done",
    )?.home,
  ).toBe('/right');
  for (const item of ['"$@"', '"${@}"', '"${items[@]}"', '$missing', '*.txt']) {
    expect(isAgyCommand(`for x in a; do for y in ${item}; do break 2; done; agy; done`)).toBe(true);
  }
});

it('keeps outer launches when nested loops or their exits may be skipped', () => {
  for (const inner of [
    'for y in "$@"; do break 2; done',
    'for y in b; do false && break 2; done',
    'false && for y in b; do continue 2; done',
    'while false; do break 2; done',
    'for y in b; do break 2; done | cat',
  ])
    expect(isAgyCommand(`for x in a; do ${inner}; agy; done`)).toBe(true);
});

it('keeps launches after a conditional or isolated loop exit', () => {
  for (const step of [
    'false && break',
    'false && { break; }',
    'if false; then continue; fi',
    '(break)',
    'break | cat',
    'continue & wait',
  ])
    expect(isAgyCommand(`for x in a; do ${step}; agy; done`)).toBe(true);
  expect(isAgyCommand('break() { :; }; for x in a; do break; agy; done')).toBe(true);
});

it('uses the PATH at each bare exec to decide whether Bash reaches a fallback', () => {
  const scan = (command: string) =>
    agyCommand(
      command,
      'bash',
      'HOME',
      (target, path) => path === '/tools' && (target === 'other' || target === 'agy'),
    );
  expect(scan('PATH=/tools exec other; agy')).toBeUndefined();
  expect(scan('export PATH=/tools; exec other; agy')).toBeUndefined();
  expect(scan('run() { local PATH=/tools; exec other; }; run; agy')).toBeUndefined();
  expect(scan('PATH=/empty exec agy; PATH=/tools HOME=/work agy')).toEqual({
    home: '/work',
    searchPath: '/tools',
  });
  expect(scan("PATH=/tools bash -O execfail -c 'exec other; agy'")).toBeUndefined();
  expect(scan('PATH=/empty exec agy; HOME=/work agy')).toEqual({ home: '/work' });
  expect(scan('PATH=/empty exec other; PATH=/tools exec other; agy')).toBeUndefined();
  expect(scan('PATH=/tools exec agy; HOME=/wrong agy')).toEqual({
    home: undefined,
    searchPath: '/tools',
  });
});

it('distinguishes Bash exec arguments from environment assignments', () => {
  expect(agyCommand('exec HOME=/wrong agy; codex')).toBeUndefined();
  expect(agyCommand('command HOME=/wrong agy; codex')).toBeUndefined();
  expect(agyCommand('exec HOME=/wrong agy; HOME=/right agy')?.home).toBe('/right');
  expect(agyCommand('HOME=/work exec agy')?.home).toBe('/work');
  expect(agyCommand('exec env HOME=/work agy')?.home).toBe('/work');
  expect(agyCommand('exec -aname agy; HOME=/wrong agy')).toEqual({ home: undefined });
  expect(agyCommand('exec -caname agy; HOME=/wrong agy')).toEqual({ home: null });
  expect(agyCommand('exec -acustom agy')).toEqual({ home: undefined });
});

it('does not probe an expanded path as a literal Bash exec target', () => {
  const scan = (script: string) => agyCommand(script, 'bash', 'HOME', () => false);
  for (const dir of ['[ab]', 'a*', 'a?', '{a,b}']) {
    const file = '/tools/' + dir + '/agy';
    expect(scan(`exec ${file}; HOME=/fallback agy`)?.home).toBeNull();
    expect(scan(`exec "${file}"; HOME=/fallback agy`)?.home).toBe('/fallback');
    expect(scan(`${file} --server`)?.executable).toBeNull();
    expect(scan(`"${file}" --server`)?.executable).toBe(file);
    expect(scan(`env HOME=/work/${dir} agy`)?.home).toBeNull();
    expect(scan(`env HOME="/work/${dir}" agy`)?.home).toBe('/work/' + dir);
    expect(scan(`HOME=/work/${dir} agy`)?.home).toBe('/work/' + dir);
  }
  expect(scan('exec /tools/\\[ab\\]/agy; HOME=/fallback agy')?.home).toBe('/fallback');
});

it('tracks Bash array input that replaces an exported home', () => {
  for (const name of ['mapfile', 'readarray']) {
    expect(agyCommand(`${name} -t -n 1 HOME <<< /work; agy`)?.home).toBeNull();
    expect(agyCommand(`declare -n dest=HOME; ${name} -t dest; agy`)?.home).toBeNull();
    expect(agyCommand(`${name} -t USERPROFILE; agy`, 'bash', 'USERPROFILE')?.home).toBeNull();
    expect(agyCommand(`${name} -d HOME values; agy`)?.home).toBeUndefined();
    expect(agyCommand(`echo /work | ${name} -t HOME; agy`)?.home).toBeUndefined();
    expect(agyCommand(`${name} HOME; HOME=/fixed agy`)?.home).toBe('/fixed');
  }
});

it('respects errexit on an unguarded Bash failure', () => {
  expect(agyCommand("bash -c 'set -e; false; agy'")).toBeUndefined();
  expect(agyCommand("bash -ec 'false; agy'")).toBeUndefined();
  expect(agyCommand("bash -o errexit -c 'false; agy'")).toBeUndefined();
  for (const step of [
    'false || agy',
    'false && :; agy',
    '! false; agy',
    '(false || :); agy',
    'false | true; agy',
    'set +e; false; agy',
    'false() { :; }; false; agy',
    'if false; then :; fi; agy',
  ])
    expect(agyCommand(`bash -ec '${step}'`)).toBeDefined();
});

it('applies errexit inside Bash functions unless the caller tests their status', () => {
  const script = 'run() { false; HOME=/wrong agy; }; ';
  for (const call of [
    'run',
    'outer() { run; }; outer',
    'run | cat',
    'run & wait',
    'true && run',
    'false || run',
    'if true; then run; fi',
    'for x in a; do run; done',
  ]) {
    expect(agyCommand('set -e; ' + script + call), call).toBeUndefined();
  }
  expect(agyCommand('run() { set -e; false; agy; }; run; agy')).toBeUndefined();
  expect(agyCommand("bash -ec 'run() { false; }; run; agy'")).toBeUndefined();
  expect(agyCommand("bash -ec 'run() { false; }; true && run; agy'")).toBeUndefined();
  expect(agyCommand("bash -ec 'run() { false; }; (run); agy'")).toBeUndefined();
  expect(agyCommand("bash -ec 'run() { false; }; (run) | cat; agy'")).toBeDefined();
  expect(agyCommand("bash -ec 'run() { return 1; }; run; agy'")).toBeUndefined();
  expect(agyCommand("bash -ec 'run() { return 1; }; run || agy'")).toBeDefined();
  expect(
    agyCommand("bash -ec 'run() { false; }; outer() { run || :; run; }; outer; agy'"),
  ).toBeUndefined();
  expect(agyCommand('set -e; run() { set +e; false; agy; }; run')).toBeDefined();
  for (const call of [
    '! run',
    'run || :',
    'run && :',
    'if :; run; then :; fi',
    'if : && run; then :; fi',
    'if (run); then :; fi',
    '! (run)',
    '! { :; run; }',
    'run | cat || :',
    'if run; then :; fi',
    'while run; do break; done',
    '{ run; } || :',
    '(run) || :',
    'outer() { run; }; outer || :',
  ]) {
    expect(agyCommand('set -e; ' + script + call)?.home, call).toBe('/wrong');
    expect(agyCommand('run() { set -e; false; agy; }; ' + call), call).toBeDefined();
  }
  expect(agyCommand('set -e; run() { false; }; run || HOME=/right agy')?.home).toBe('/right');
});

it('checks each operand reached in chained conditions', () => {
  for (const chain of [
    'true && false &&',
    'false || true ||',
    ': && ! true &&',
    'false && skip || false &&',
    'test -n "$RUN" && false &&',
  ]) {
    expect(agyCommand(chain + ' agy --server; codex'), chain).toBeUndefined();
    expect(agyCommand(chain + ' HOME=/wrong agy; HOME=/right agy')?.home, chain).toBe('/right');
  }
  for (const chain of [
    'true && false ||',
    'test -n "$RUN" && true ||',
    'test -n "$RUN" || false &&',
    'true && false | cat &&',
    'false() { :; }; true && false &&',
  ]) {
    expect(agyCommand(chain + ' agy --server'), chain).toBeDefined();
  }
});

it('skips unreachable loop bodies but checks the condition and later launches', () => {
  for (const header of [
    'while false',
    'until true',
    'until :',
    'while ! true',
    'for item in',
    'for HOME in',
    'while true && false',
  ]) {
    const loop = header + '; do\nHOME=/wrong agy --server; done; ';
    expect(agyCommand(loop + 'codex'), header).toBeUndefined();
    expect(agyCommand(loop + 'agy'), header).toEqual({ home: undefined });
  }
  expect(agyCommand('while HOME=/check agy; false; do HOME=/wrong agy; done')?.home).toBe('/check');
  expect(agyCommand('while false; do declare -gx HOME=/wrong; done; agy')).toEqual({
    home: undefined,
  });
  for (const header of [
    'while false || true',
    'while false | cat',
    'while test -n "$RUN"',
    'false() { :; }; while false',
    "for item in ''",
    'for item in "$@"',
  ]) {
    expect(agyCommand(header + '; do agy; break; done'), header).toBeDefined();
  }
});

it.each(['sh', 'dash', 'ash'])('skips unreachable Gemini launches in %s chains', (shell) => {
  for (const command of ['false && agy --server; codex', 'true || agy --server; codex']) {
    expect(isAgyCommand(command, shell)).toBe(false);
    expect(agyCommand(command, shell)).toBeUndefined();
    expect(isAgyCommand(`${shell} -c '${command}'`)).toBe(false);
  }
  expect(agyCommand('true && false && HOME=/wrong agy || HOME=/right agy', shell)?.home).toBe(
    '/right',
  );
  expect(isAgyCommand('false() { :; }; false && agy', shell)).toBe(true);
  expect(isAgyCommand('alias false=true\nfalse && agy', shell)).toBe(true);
  expect(isAgyCommand('test -n "$RUN" && agy', shell)).toBe(true);
});

it('skips the branch that a literal Bash condition rules out', () => {
  expect(agyCommand('false && agy; codex')).toBeUndefined();
  expect(agyCommand('true || agy; codex')).toBeUndefined();
  expect(agyCommand('true || HOME=/wrong agy && HOME=/right agy')?.home).toBe('/right');
  expect(agyCommand('false && HOME=/wrong agy || HOME=/right agy')?.home).toBe('/right');
  expect(agyCommand('true() { false; }; true || agy')).toBeDefined();
  expect(agyCommand('true </missing || agy')).toBeDefined();
});

it('checks each reachable elif before scanning its body or the fallback', () => {
  for (const command of [
    'if false; then :; elif true; then codex; else HOME=/unused agy; fi',
    'if false; then :; elif false; then agy; else codex; fi',
    'if false; then :; elif false; then agy; elif :; then codex; elif agy; then :; fi',
    'if test -n "$RUN"; then codex; elif true; then codex; else agy; fi',
    'if false; then :; elif true && false; then agy; else codex; fi',
    'if false; then :; elif true; then exit; fi; agy',
  ]) {
    expect(agyCommand(command), command).toBeUndefined();
  }
  expect(
    agyCommand('if false; then :; elif ! false; then HOME=/work agy; else agy; fi')?.home,
  ).toBe('/work');
  expect(agyCommand('if false; then :; elif HOME=/check agy; then :; fi')?.home).toBe('/check');
  expect(
    agyCommand('if false; then :; elif test -n "$RUN"; then codex; else agy; fi'),
  ).toBeDefined();
  expect(agyCommand('if test -n "$RUN"; then :; elif true; then exit; fi; agy')).toBeDefined();
  expect(
    agyCommand('true() { false; }; if false; then :; elif true; then codex; else agy; fi'),
  ).toBeDefined();
});

it('ignores launches in the rest of a terminated branch', () => {
  expect(agyCommand('if test -n "$MODE"; then exit; agy; fi; codex')).toBeUndefined();
  expect(agyCommand('if true; then exit; fi; agy')).toBeUndefined();
  expect(agyCommand('if test -n "$MODE"; then exit; else exit 1; fi; agy')).toBeUndefined();
  expect(
    agyCommand('run() { if test -n "$MODE"; then return; else return; fi; agy; }; run'),
  ).toBeUndefined();
  expect(
    agyCommand('run() { if test -n "$MODE"; then return; agy; fi; }; run; HOME=/right agy')?.home,
  ).toBe('/right');
  expect(agyCommand('if test -n "$MODE"; then exit; agy; else\nHOME=/right agy; fi')?.home).toBe(
    '/right',
  );
  expect(agyCommand('case "$MODE" in a) exit; agy ;; b) HOME=/right agy ;; esac')?.home).toBe(
    '/right',
  );
  expect(agyCommand('for x in a; do if true; then break; agy; fi; done; codex')).toBeUndefined();
  expect(
    agyCommand(
      'if test -n "$MODE"; then exit; elif other; then HOME=/right agy; else exit; agy; fi',
    )?.home,
  ).toBe('/right');
  expect(agyCommand('if true; then false && exit; agy; fi')).toBeDefined();
  expect(agyCommand('if true; then exit | cat; agy; fi')).toBeDefined();
  expect(agyCommand('if true; then exit </missing; agy; fi')).toBeDefined();
  expect(agyCommand('if false; then exit; fi; agy')).toBeDefined();
  expect(agyCommand('if false; then agy; else exit; fi; agy')).toBeUndefined();
  expect(agyCommand('false() { :; }; if false; then agy; fi')).toBeDefined();
  expect(agyCommand('if false; then HOME=/wrong agy; else HOME=/right agy; fi')?.home).toBe(
    '/right',
  );
});

it('leaves the home unknown when Bash callbacks can change it', () => {
  const change = 'change() { declare -gx HOME=/work; }; ';
  for (const step of [
    change + 'mapfile -C change -c 1 items <<< line',
    change + 'readarray -tCchange -c1 items <<< line',
    "trap 'HOME=/work' ERR; false",
    "run() { trap 'HOME=/work' RETURN; }; run",
    "trap 'HOME=/work' ERR; declare -gx HOME=/other; false",
    "run() { trap 'HOME=/work' RETURN; declare -gx HOME=/other; }; run",
  ]) {
    expect(agyCommand(step + '; agy')?.home, step).toBeNull();
    expect(agyCommand(step + '; HOME=/right agy')?.home, step).toBe('/right');
  }
  expect(agyCommand(change + '(mapfile -C change -c 1 items <<< line); agy')).toEqual({
    home: undefined,
  });
  expect(agyCommand('mapfile -d C items <<< line; agy')).toEqual({ home: undefined });
  expect(agyCommand('trap -p ERR; agy')).toEqual({ home: undefined });
});

it('keeps launches after set -n in an interactive pipeline', () => {
  const script = '{ set -n; HOME=/work agy; } | cat';
  expect(agyCommand(script)?.home).toBe('/work');
  expect(agyCommand("bash -ic '" + script + "'")?.home).toBe('/work');
  expect(agyCommand("bash -inc 'agy'")).toBeUndefined();
  expect(agyCommand("bash -c '" + script + "'")).toBeUndefined();
  expect(agyCommand('{ set -n; agy; } & wait')).toBeUndefined();
});

it('stops scanning when a noninteractive Bash script enables noexec mode', () => {
  expect(agyCommand("bash -c 'set -n; agy'")).toBeUndefined();
  expect(agyCommand("bash -c 'set -o noexec; agy'")).toBeUndefined();
  expect(agyCommand("bash -c 'false && set -n; agy'")).toBeDefined();
  expect(agyCommand("bash -c '(set -n); agy'")).toBeDefined();
  expect(agyCommand('set -n; agy')).toBeDefined();
  expect(isAgyCommand('set -n; agy')).toBe(true);
});

it('skips the success branch after a failed exec in a command chain', () => {
  const scan = (script: string) => agyCommand(script, 'bash', 'HOME', () => false);
  expect(scan('exec /missing && agy; codex')).toBeUndefined();
  expect(scan('exec /missing && HOME=/wrong agy; HOME=/right agy')?.home).toBe('/right');
  expect(scan('exec /missing && agy || HOME=/right agy')?.home).toBe('/right');
  expect(scan('exec /missing && echo text | agy && agy || HOME=/right agy')?.home).toBe('/right');
  expect(scan('exec /missing/agy && HOME=/wrong agy || HOME=/right agy')?.home).toBe('/right');
  expect(scan("bash -O execfail -c 'exec /missing && agy; codex'")).toBeUndefined();
  expect(scan('! exec /missing && HOME=/right agy')?.home).toBe('/right');
  expect(scan('! exec /missing || agy; codex')).toBeUndefined();
  expect(scan('exec >/dev/null && HOME=/right agy')?.home).toBe('/right');
  expect(scan('exec() { :; }; exec /missing && HOME=/right agy')?.home).toBe('/right');
});

it('finds the fallback after a failed interactive Bash exec', () => {
  const script = 'exec /missing; HOME=/work agy --server';
  expect(agyCommand(script)?.home).toBe('/work');
  expect(agyCommand('shopt -u execfail; ' + script)?.home).toBe('/work');
  expect(agyCommand('run() { builtin exec /missing; }; run; PATH=/bin agy')?.searchPath).toBe(
    '/bin',
  );
  expect(agyCommand('exec /missing; USERPROFILE=/work agy', 'bash', 'USERPROFILE')?.home).toBe(
    '/work',
  );
  expect(agyCommand("bash -c '" + script + "'")).toBeUndefined();
  expect(agyCommand('(' + script + ')')).toBeUndefined();
});

it('only follows a failed exec when interactive Bash or execfail allows it', () => {
  const scan = (command: string) =>
    agyCommand(command, 'bash', 'HOME', (target) => target === '/bin/true');
  for (const script of ['exec /bin/true; agy', 'exec /bin/true || agy']) {
    expect(scan(script)).toBeUndefined();
    expect(scan('shopt -s execfail; ' + script)).toBeUndefined();
    expect(scan(`bash -O execfail -c '${script}'`)).toBeUndefined();
    expect(scan(`bash -ic '${script}'`)).toBeUndefined();
  }
  const fallback = 'HOME=/old exec /missing/agy; HOME=/work agy';
  expect(scan(fallback)).toEqual({ home: '/work' });
  expect(scan(`bash -O execfail -c '${fallback}'`)).toEqual({ home: '/work' });
  expect(scan(`bash -ic 'shopt -u execfail; ${fallback}'`)).toEqual({ home: '/work' });
  expect(scan('exec /missing/agy')?.executable).toBe('/missing/agy');
  expect(scan("bash -c 'exec /missing || agy'")).toBeUndefined();
  expect(scan('shopt -s execfail; (exec /missing; HOME=/wrong agy); HOME=/right agy')?.home).toBe(
    '/right',
  );
  expect(isAgyCommand('exec /bin/true; agy')).toBe(true);
});

it('uses the Gemini launch reached before Bash replaces the shell', () => {
  expect(agyCommand('HOME=/work exec agy; HOME=/wrong agy')?.home).toBe('/work');
  const scan = (command: string) =>
    agyCommand(command, 'bash', 'HOME', (target) => target === '/bin/true');
  expect(scan('exec /bin/true; agy')).toBeUndefined();
  expect(scan('stop() { builtin exec /bin/true; }; stop; agy')).toBeUndefined();
  expect(agyCommand('(exec /bin/true; HOME=/wrong agy); HOME=/right agy')?.home).toBe('/right');
  expect(agyCommand('exec >/dev/null; agy')).toBeDefined();
  expect(agyCommand('false && exec /bin/true; agy')).toBeDefined();
  expect(agyCommand('exec missing || agy')).toBeDefined();
  expect(agyCommand('shopt -s execfail; exec missing; agy')).toBeDefined();
  expect(agyCommand("bash -O execfail -c 'exec missing; agy'")).toBeDefined();
  expect(agyCommand("bash -ic 'exec missing; agy'")).toBeDefined();
  expect(scan('exec -a helper /bin/true; agy')).toBeUndefined();
  expect(agyCommand('exec -a helper; agy')).toBeDefined();
  expect(isAgyCommand('exec missing; agy')).toBe(true);
  expect(isAgyCommand("bash -ic 'exec missing; agy'")).toBe(true);
});

it('accounts for Bash DEBUG traps before launch and exit', () => {
  expect(agyCommand("setup() { trap 'HOME=/other' DEBUG; }; setup; agy")?.home).toBeNull();
  expect(agyCommand("trap 'HOME=/other' DEBUG; agy")?.home).toBeNull();
  expect(agyCommand("trap 'HOME=/other' DEBUG; declare -gx HOME=/work; agy")?.home).toBeNull();
  expect(agyCommand("trap 'HOME=/other' DEBUG; HOME=/fixed agy")?.home).toBe('/fixed');
  expect(
    agyCommand("trap 'HOME=/other' DEBUG; trap - DEBUG; declare -gx HOME=/work; agy")?.home,
  ).toBe('/work');
  expect(agyCommand("trap 'HOME=/other' EXIT; agy")?.home).toBeUndefined();
  expect(agyCommand('trap -p DEBUG; agy')?.home).toBeUndefined();
  expect(agyCommand("(trap 'HOME=/other' DEBUG); agy")?.home).toBeUndefined();
  expect(
    isAgyCommand("shopt -s extdebug; trap '[[ $BASH_COMMAND != exit ]]' DEBUG; exit; agy"),
  ).toBe(true);
});

it('stops at a return inside a function even when the caller might skip the call', () => {
  const helper = 'run() { return 0; declare -gx HOME=/wrong; agy; }; ';
  for (const call of ['true && run', 'if run; then :; fi', 'if true; then run; fi']) {
    expect(agyCommand(helper + call + '; codex')).toBeUndefined();
    expect(agyCommand(helper + call + '; agy')).toEqual({ home: undefined });
  }
  expect(agyCommand('run() { test -n "$MODE" && return; return; agy; }; run')).toBeUndefined();
});

it('keeps a possible launch after a return in a conditional expression', () => {
  for (const step of ['false && return', 'false && eval return', 'if false; then return; fi'])
    expect(isAgyCommand(`run() { ${step}; agy; }; true && run`)).toBe(true);
});

it('accounts for getopts writes to the Gemini environment', () => {
  expect(agyCommand('getopts a HOME -a; agy')?.home).toBeNull();
  expect(agyCommand('builtin getopts -- a HOME -a; agy')?.home).toBeNull();
  expect(agyCommand('declare -n ref=HOME; getopts a ref -a; agy')?.home).toBeNull();
  expect(agyCommand('declare -n OPTARG=HOME; getopts a: opt -a /work; agy')?.home).toBeNull();
  expect(agyCommand('declare -n OPTIND=HOME; getopts a opt -a; agy')?.home).toBeNull();
  expect(agyCommand('getopts a "$destination" -a; agy')?.home).toBeNull();
  expect(agyCommand('getopts a HOME -a; agy', 'dash')?.home).toBeNull();
  expect(agyCommand('getopts a PATH -a; agy')?.searchPath).toBeNull();
  expect(agyCommand('getopts a HOME -a; HOME=/work agy')?.home).toBe('/work');
  expect(agyCommand('getopts a opt -a HOME; agy')).toEqual({ home: undefined });
  expect(agyCommand('run() { local HOME; getopts a HOME -a; }; run; agy')).toEqual({
    home: undefined,
  });
  expect(agyCommand('(getopts a HOME -a); agy')).toEqual({ home: undefined });
});

it('keeps changes made before a function returns and resumes its caller', () => {
  const helper = 'setup() { declare -gx HOME=/work; return; declare -gx HOME=/wrong; }; ';
  expect(agyCommand(helper + 'run() { setup; agy; }; run')?.home).toBe('/work');
  expect(agyCommand(helper + 'setup; HOME=/fixed agy')?.home).toBe('/fixed');
});

it.each(['(return)', 'return | cat', 'true | return', 'return & wait', 'echo return'])(
  'keeps scanning the function after %s',
  (step) => {
    expect(agyCommand(`setup() { ${step}; declare -gx HOME=/work; }; setup; agy`)?.home).toBe(
      '/work',
    );
  },
);

it.each(['test -n "$MODE" && return', 'if test -n "$MODE"; then return; fi'])(
  'leaves the Gemini folder unknown when a function might return early with %s',
  (step) => {
    const setup = `setup() { ${step}; declare -gx HOME=/work; }; setup; `;
    expect(agyCommand(setup + 'agy')?.home).toBeNull();
    expect(agyCommand(setup + 'HOME=/fixed agy')?.home).toBe('/fixed');
  },
);

it.each(['unset HOME', 'export -n HOME'])(
  'checks which Bash declarations reach agy after %s',
  (setup) => {
    const home = (script: string) => agyCommand(setup + '; ' + script)?.home;
    expect(home('declare HOME=/work; agy')).toBeNull();
    expect(home('run() { local HOME=/work; agy; }; run')).toBeNull();
    expect(home('declare -x HOME=/work; agy')).toBe('/work');
    expect(home('HOME=/work agy')).toBe('/work');
  },
);

it('tracks whether nested shells inherit an exported home', () => {
  for (const prefix of ['export -n HOME;', 'unset HOME;', 'env -u HOME', 'env -i', 'exec -c']) {
    const scan = (script: string) => agyCommand(prefix + " bash -c '" + script + "; agy'");
    expect(scan('declare HOME=/work')).toEqual({ home: null });
    expect(scan('declare -x HOME=/work')?.home).toBe('/work');
  }
  expect(agyCommand("env -u HOME dash -c 'readonly HOME=/work; agy'")?.home).toBeNull();
  expect(agyCommand("env -u HOME sh -c 'HOME=/work :; agy'")?.home).toBeNull();
  expect(agyCommand("unset HOME; HOME=/outer bash -c 'declare HOME=/work; agy'")?.home).toBe(
    '/work',
  );
  expect(agyCommand("env -u HOME bash -c 'HOME=/fixed agy'")?.home).toBe('/fixed');
});

it.each(['ksh', 'ksh93'])('leaves homes chosen by %s selection loops unresolved', (shell) => {
  const script = 'select HOME in /one /two; do agy --server; break; done';
  expect(agyCommand(script, shell)).toEqual({ home: null });
  expect(agyCommand(shell + " -c '" + script + "'")).toEqual({ home: null });
  expect(agyCommand(script.replace('select HOME', 'select label'), shell)).toEqual({
    home: undefined,
  });
});

it('checks the export state of the global Bash home behind a local declaration', () => {
  const setup = 'export -n HOME; run() { local -x HOME=/inner; ';
  expect(agyCommand(setup + 'declare -g HOME=/work; }; run; agy')?.home).toBeNull();
  expect(agyCommand(setup + 'declare -gx HOME=/work; }; run; agy')?.home).toBe('/work');
  expect(agyCommand(setup + 'declare -g HOME=/work; agy; }; run')?.home).toBe('/inner');
});

it('restores the parent home after a subshell or a local declaration', () => {
  expect(agyCommand('(export HOME=/tmp); agy')).toEqual({ home: undefined });
  expect(agyCommand('(agy; HOME=/work codex)')).toEqual({ home: undefined });
  expect(agyCommand('run() { local HOME=/work; builtin exec agy; }; run')).toEqual({
    home: '/work',
  });
  expect(agyCommand('setup() (HOME=/work); setup; agy')).toEqual({ home: undefined });
  expect(agyCommand('setup() { HOME=/work; }; (setup); agy')).toEqual({ home: undefined });
  expect(agyCommand('run() { local HOME="/work home"; agy; }; run')).toEqual({
    home: '/work home',
  });
  expect(agyCommand('run() { local HOME=/inner; agy; }; HOME=/outer run')).toEqual({
    home: '/inner',
  });
  expect(agyCommand('run() { local HOME=/work; }; run; agy')).toEqual({ home: undefined });
  expect(agyCommand('run() { declare HOME=/work; }; run; agy')).toEqual({ home: undefined });
  expect(agyCommand('HOME=/other; HOME=~/nested agy')).toEqual({ home: null });
  expect(agyCommand('run() { HOME=~/nested agy; }; HOME=/other run')).toEqual({ home: null });
});

it.each(['declare -gx', 'declare -xg', 'declare -g -x', 'typeset -xg'])(
  'keeps the global home after a function uses %s',
  (declaration) => {
    const setup = 'setup() { ' + declaration + ' HOME=/work; }; ';
    expect(agyCommand(setup + 'setup; agy --server')).toEqual({ home: '/work' });
    expect(agyCommand(setup + '(setup); agy --server')).toEqual({ home: undefined });
  },
);

it('keeps global declarations separate from a temporary home', () => {
  expect(agyCommand('setup() { declare -x HOME=/work; }; setup; agy')).toEqual({ home: undefined });
  const setup = 'setup() { declare -gx HOME=/work; }; ';
  expect(agyCommand(setup + 'HOME=/temp setup; agy')).toEqual({ home: '/work' });
  expect(agyCommand(setup + 'run() { local HOME=/inner; setup; agy; }; run')).toEqual({
    home: '/inner',
  });
  expect(agyCommand(setup + 'run() { local HOME=/inner; setup; }; run; agy')).toEqual({
    home: '/work',
  });
});

it.each([
  'if test -n "$WORK"; then declare -x HOME=/work; fi; agy',
  'test -n "$WORK" && declare -gx HOME=/work; agy',
  'setup() { declare -gx HOME=/work; }; test -z "$WORK" || setup; agy',
  'run() { if test -n "$WORK"; then local HOME=/work; fi; agy; }; run',
  'case "$MODE" in work) declare -x HOME=/work ;; esac; agy',
  'test -n "$WORK" && { echo ready; declare -gx HOME=/work; }; agy',
  'if test -n "$WORK"; then builtin export HOME=/work; fi; agy',
  'test -n "$WORK" && command declare -gx HOME=/work; agy',
  'while test -n "$WORK"; do declare -x HOME=/work; break; done; agy',
])('does not assume a conditional home in %s', (profile) => {
  expect(agyCommand(profile)).toEqual({ home: null });
});

it('uses a literal launch override even after a conditional home change', () => {
  expect(agyCommand('test -n "$WORK" && declare -x HOME=/work; HOME=/fixed agy')).toEqual({
    home: '/fixed',
  });
  expect(agyCommand('declare -x HOME=/work && agy')).toEqual({ home: '/work' });
  expect(agyCommand('run() { local HOME=/work; agy; }; test -n "$WORK" && run')).toEqual({
    home: '/work',
  });
  expect(agyCommand('test -n "$WORK" && command -v declare HOME=/work; agy')).toEqual({
    home: undefined,
  });
  expect(agyCommand('if true; then echo ready; fi; declare -x HOME=/work; agy')).toEqual({
    home: '/work',
  });
});

it('checks every assignment before choosing the Gemini home', () => {
  expect(agyCommand('A=1 HOME=/work; agy')).toEqual({ home: null });
  expect(agyCommand('A=1 HOME="$WORK_HOME" && agy')).toEqual({ home: null });
  expect(agyCommand('A=1 export HOME=/work; agy')).toEqual({ home: null });
  expect(agyCommand('A=1 USERPROFILE=/work; agy', 'bash', 'USERPROFILE')).toEqual({ home: null });
  expect(agyCommand('A=1 HOME=/work agy')).toEqual({ home: '/work' });
  expect(agyCommand('echo HOME=/other; agy')).toEqual({ home: undefined });
});

it.each(['bash', 'zsh'])('treats a sourced script as an unknown home in its %s scope', (shell) => {
  const scan = (command: string) => agyCommand(command, shell);
  expect(scan('source ./profile && agy --server')).toEqual({ home: null });
  expect(scan('builtin . "$PROFILE"; agy')).toEqual({ home: null });
  expect(scan('typeset -gx HOME=/work; . ./profile; agy')).toEqual({ home: null });
  expect(scan('source ./profile; HOME=/fixed agy')).toEqual({ home: '/fixed', searchPath: null });
  expect(scan('(source ./profile); agy')).toEqual({ home: undefined });
  expect(scan('. ./profile | cat; agy')).toEqual({ home: undefined });
  expect(scan('echo source ./profile; agy')).toEqual({ home: undefined });
  expect(scan('source agy; codex')).toBeUndefined();
});

it('distinguishes the Fish source builtin from an external command', () => {
  expect(agyCommand('builtin source ./profile; agy', 'fish')).toEqual({ home: null });
  expect(agyCommand('command source ./profile; agy', 'fish')).toEqual({ home: undefined });
});

it('treats the Windows profile folder as unknown after sourcing a script', () => {
  expect(agyCommand('command . ./profile; agy', 'bash', 'USERPROFILE')).toEqual({ home: null });
});

it('avoids guessing the home when a Bash alias can override the launch', () => {
  const alias = "alias agy='HOME=/work agy'";
  expect(agyCommand(alias + '\nagy --server')).toEqual({ home: null });
  expect(agyCommand(alias + '\nHOME=/other agy')).toEqual({ home: null });
  expect(agyCommand(alias + "; eval 'agy --server'")).toEqual({ home: null });
  expect(agyCommand("alias work='export HOME=/work'\nwork && agy")).toEqual({ home: null });
  expect(agyCommand("alias work='HOME=/work agy'\nwork --server")).toEqual({ home: '/work' });
  expect(agyCommand("alias agy='USERPROFILE=/work agy'\nagy", 'bash', 'USERPROFILE')).toEqual({
    home: null,
  });
});

it('keeps the original home when Bash does not expand the alias or it leaves HOME alone', () => {
  const alias = "alias agy='HOME=/work agy'";
  const inherited = { home: undefined };
  expect(agyCommand(alias + '; agy')).toEqual(inherited);
  expect(agyCommand(alias + '\ncommand agy')).toEqual(inherited);
  expect(agyCommand(alias + '\n"agy"')).toEqual(inherited);
  expect(agyCommand(alias + '\nunalias agy\nagy')).toEqual(inherited);
  expect(agyCommand('(' + alias + ')\nagy')).toEqual(inherited);
  expect(agyCommand("alias work='export HOME=/work'\nagy")).toEqual(inherited);
  expect(agyCommand(alias + '\ncodex')).toBeUndefined();
  expect(agyCommand("alias ll='ls -l'\nll; agy")).toEqual(inherited);
  expect(agyCommand("alias agy='agy --server'\nagy")).toEqual(inherited);
});

it('keeps both possible launches after a conditional alias replacement', () => {
  const start = "alias start='HOME=/work agy'\n";
  expect(agyCommand(start + 'false && alias start=codex\nstart --server')).toEqual({
    home: '/work',
  });
  expect(agyCommand("alias start=codex\ntrue && alias start='HOME=/work agy'\nstart")).toEqual({
    home: '/work',
  });
  expect(agyCommand(start + 'test -n "$RUN" && alias start=\'HOME=/other agy\'\nstart')).toEqual({
    home: null,
  });
  expect(agyCommand(start + 'alias start=codex\nstart')).toBeUndefined();
});

it('follows a chain of Bash aliases to a literal Gemini home', () => {
  expect(agyCommand("alias work='HOME=/work agy'\nalias start=work\nstart")).toEqual({
    home: '/work',
  });
});

it('includes the command after a Bash alias and keeps declarations in the same shell', () => {
  expect(agyCommand("alias work='HOME=/work'\nwork agy --server")).toEqual({ home: '/work' });
  expect(agyCommand("alias work='env HOME=/work'\nwork agy")).toEqual({ home: '/work' });
  expect(agyCommand("alias setup='declare -x HOME=/other'\nsetup\nagy")).toEqual({ home: null });
});

it('reads Gemini home changes in a split environment', () => {
  expect(agyCommand("env -S 'HOME=/work FLAG=1' agy")).toEqual({ home: '/work' });
  expect(agyCommand('env --split-string=\'HOME="/work home" agy\'')).toEqual({
    home: '/work home',
  });
  expect(agyCommand("env -S 'USERPROFILE=C:/work agy'", 'bash', 'USERPROFILE')).toEqual({
    home: 'C:/work',
  });
  expect(agyCommand("env -S 'HOME=/work codex' --profile agy")).toBeUndefined();
  expect(agyCommand("env -S '-u HOME agy'")).toEqual({ home: null });
  expect(agyCommand("HOME=/work env -iS'/opt/agy --server'")).toEqual({
    home: null,
    executable: '/opt/agy',
  });
});

it('decodes control escapes in env split strings without splitting the Gemini home', () => {
  expect(agyCommand("env -S 'HOME=/one\\ftwo\\nthree\\rfour\\tfive\\vsix agy'")).toEqual({
    home: '/one\ftwo\nthree\rfour\tfive\vsix',
  });
  expect(agyCommand('env --split-string=\'HOME="/work\\ttools" agy\'')).toEqual({
    home: '/work\ttools',
  });
  expect(agyCommand("env -S 'HOME=/work\\\\ttools agy'")).toEqual({ home: '/work\\ttools' });
  expect(agyCommand('env -S "HOME=\'/work\\ttools\' agy"')).toEqual({ home: '/work\\ttools' });
});

it.each(['sh', 'dash', 'ksh', 'ksh93'])(
  'keeps special builtin assignments in their %s scope',
  (shell) => {
    const scan = (command: string) => agyCommand(command, shell);
    for (const builtin of [':', 'export FLAG=1', 'readonly FLAG=1', 'unset FLAG', 'eval true']) {
      const setup = 'HOME=/work ' + builtin;
      expect(scan(setup + '; agy')).toEqual({ home: '/work' });
      expect(scan('(' + setup + '; (agy))')).toEqual({ home: '/work' });
      expect(scan('(' + setup + '); agy')).toEqual({ home: undefined });
    }
    expect(scan('HOME=/work command :; agy')).toEqual({ home: undefined });
    expect(scan('HOME=/work true; agy')).toEqual({ home: undefined });
    expect(scan('HOME=/work : | cat; agy')).toEqual({ home: undefined });
    expect(scan('true | HOME=/work :; agy')).toEqual({
      home: shell.startsWith('ksh') ? '/work' : undefined,
    });
    expect(scan('test -n "$MODE" && HOME=/work :; agy')).toEqual({ home: null });
  },
);

it('uses the shell that runs the special builtin to resolve the Gemini home', () => {
  expect(agyCommand("bash --posix -c 'HOME=/work :; agy'")).toEqual({ home: '/work' });
  expect(agyCommand('set -o posix; HOME=/work :; agy')).toEqual({ home: '/work' });
  expect(agyCommand('setup() { set -o posix; }; setup; HOME=/work :; agy')).toEqual({
    home: '/work',
  });
  expect(agyCommand('(set -o posix); HOME=/work :; agy')).toEqual({ home: undefined });
  expect(agyCommand('emulate sh; HOME=/work :; agy', 'zsh')).toEqual({ home: '/work' });
  expect(agyCommand('HOME=/work exec; agy', 'zsh')).toEqual({ home: '/work' });
  expect(agyCommand('HOME=/work readonly HOME=/other; agy', 'zsh')).toEqual({ home: null });
  expect(agyCommand("sh -c 'HOME=/work export FLAG=1; agy'")).toEqual({ home: '/work' });
  expect(agyCommand("HOME=/outer dash -c '(HOME=/work :); agy'")).toEqual({ home: '/outer' });
  expect(agyCommand('sh -c \'HOME=/work eval "unset HOME"; agy\'')).toEqual({ home: null });
  for (const shell of ['bash', 'zsh']) {
    expect(agyCommand('(HOME=/work :; agy)', shell)).toEqual({ home: undefined });
    expect(agyCommand('HOME=/work export FLAG=1; agy', shell)).toEqual({ home: undefined });
  }
});

it('checks whether a local home reaches a child launched in a subshell', () => {
  const local = 'run() { (local HOME=/work; agy); }; run';
  expect(agyCommand(local, 'bash')).toEqual({ home: '/work' });
  expect(agyCommand(local, 'zsh')).toEqual({ home: null });
  expect(agyCommand('run() { local HOME=/work; (agy); }; run', 'zsh')).toEqual({ home: null });
  expect(agyCommand('run() { (local -x HOME=/work; agy); }; run', 'zsh')).toEqual({
    home: '/work',
  });
  expect(agyCommand('(local HOME=/work; agy)', 'bash')).toEqual({ home: undefined });
  expect(agyCommand('(typeset HOME=/work; agy)', 'sh')).toEqual({ home: null });
  expect(agyCommand('(typeset HOME=/work; agy)', 'dash')).toEqual({ home: undefined });
  expect(agyCommand('run() { typeset HOME=/work; }; (run; agy)', 'ksh')).toEqual({ home: '/work' });
});

it('follows a Bash alias that replaces agy with another program', () => {
  const alias = 'alias agy=codex\n';
  expect(agyCommand(alias + 'agy')).toBeUndefined();
  expect(agyCommand(alias + 'HOME=/work agy --profile agy')).toBeUndefined();
  expect(agyCommand('alias agy=start\nalias start=codex\nagy')).toBeUndefined();
  expect(agyCommand(alias + 'agy; HOME=/real command agy')).toEqual({ home: '/real' });
  expect(isAgyCommand(alias + '"agy"')).toBe(true);
  expect(isAgyCommand(alias + 'unalias agy\nagy')).toBe(true);
  expect(isAgyCommand('alias agy=codex; agy')).toBe(true);
  expect(isAgyCommand('false && alias agy=codex\nagy')).toBe(true);
  expect(agyCommand(alias + 'test -n "$RUN" && unalias agy\nagy')).toEqual({ home: null });
});

it('uses the aliases in effect when Bash reads a function or group', () => {
  const alias = 'alias agy=codex\n';
  expect(isAgyCommand('run() { agy; }\n' + alias + 'run')).toBe(true);
  expect(isAgyCommand(alias + 'run() { agy; }\nunalias agy\nrun')).toBe(false);
  expect(isAgyCommand('alias agy=codex; (agy)')).toBe(true);
  expect(isAgyCommand('(alias agy=codex\nagy)')).toBe(true);
  expect(isAgyCommand(alias + '(agy)')).toBe(false);
});

it('respects disabled Bash alias expansion in a launch profile', () => {
  const script = 'alias agy=codex\nagy';
  expect(isAgyCommand('shopt -u expand_aliases\n' + script)).toBe(true);
  expect(isAgyCommand("bash -c '" + script + "'")).toBe(true);
  expect(isAgyCommand("bash -O expand_aliases -c '" + script + "'")).toBe(false);
  expect(isAgyCommand("bash --posix -c '" + script + "'")).toBe(false);
  expect(isAgyCommand("bash -c 'shopt -s expand_aliases\n" + script + "'")).toBe(false);
});

it.each(['-ic', '-i -c', '-ci', '-lic'])('expands interactive Bash aliases with %s', (flags) => {
  expect(isAgyCommand('bash ' + flags + " 'alias agy=codex\nagy'")).toBe(false);
  expect(isAgyCommand('bash ' + flags + " 'alias run=agy\nrun'")).toBe(true);
});

it.each(['-euo pipefail -c', '-co pipefail', '-eoc pipefail', '-c +eo pipefail'])(
  'finds the Bash script after %s',
  (flags) => {
    expect(agyCommand(`bash ${flags} 'HOME=/work agy --server'`)).toEqual({ home: '/work' });
    expect(isAgyCommand(`bash ${flags} 'codex' agy`)).toBe(false);
  },
);

it('applies named options in combined Bash flags before scanning the script', () => {
  const script = "'alias run=agy\nrun --server'";
  expect(isAgyCommand('bash -eOc expand_aliases ' + script)).toBe(true);
  expect(isAgyCommand('bash -oOc pipefail expand_aliases ' + script)).toBe(true);
  expect(isAgyCommand('bash -eoc posix ' + script)).toBe(true);
  expect(isAgyCommand('bash -ic +eO expand_aliases ' + script)).toBe(false);
  expect(isAgyCommand("bash -eco noexec 'agy'")).toBe(false);
  expect(isAgyCommand("bash -eco noexec +n 'agy'")).toBe(true);
});

it('honours explicit alias settings over the interactive Bash default', () => {
  const script = "'alias agy=codex\nagy'";
  expect(isAgyCommand('bash +O expand_aliases -ic ' + script)).toBe(true);
  expect(isAgyCommand('bash -i +O expand_aliases -c ' + script)).toBe(true);
  expect(isAgyCommand("bash -ic 'shopt -u expand_aliases\nalias agy=codex\nagy'")).toBe(true);
  expect(isAgyCommand('bash --noprofile -c ' + script)).toBe(true);
});

it('follows Zsh aliases to the launched program and its home', () => {
  const scan = (command: string) => agyCommand(command, 'zsh');
  const alias = 'alias agy=codex\n';
  expect(scan(alias + 'agy')).toBeUndefined();
  expect(scan(alias + 'nocorrect agy')).toBeUndefined();
  expect(scan("alias agy='HOME=/work agy'\nagy --server")).toEqual({ home: '/work' });
  expect(scan("alias run='HOME=/work agy'\nalias start=run\nstart")).toEqual({ home: '/work' });
  expect(scan(alias + "eval 'agy'")).toBeUndefined();
  for (const call of [
    '"agy"',
    'command agy',
    'exec agy',
    'noglob agy',
    'env agy',
    'unalias agy\nagy',
  ])
    expect(scan(alias + call)).toEqual({ home: undefined });
  expect(scan('alias agy=codex; agy')).toEqual({ home: undefined });
  expect(scan("zsh -c 'alias agy=codex\nagy'")).toEqual({ home: undefined });
});

it('checks Zsh alias options and distinguishes global and suffix aliases', () => {
  const scan = (command: string) => agyCommand(command, 'zsh');
  for (const option of ['unsetopt aliases', 'setopt no_aliases', 'set +o aliases'])
    expect(scan('alias agy=codex\n' + option + '\nagy')).toEqual({ home: undefined });
  expect(scan('alias agy=codex\nunsetopt aliases\nsetopt aliases\nagy')).toBeUndefined();
  expect(scan('alias -s agy=codex\nagy')).toEqual({ home: undefined });
  expect(scan('alias -g agy=codex\ncommand agy')).toBeUndefined();
  expect(scan('alias -g run=agy\nexec run')).toEqual({ home: undefined });
  expect(scan('alias -g user=HOME=/work\nenv user agy')).toEqual({ home: '/work' });
});

it('expands the next Bash alias after a trailing space or tab', () => {
  const aliases = "alias run='env ' work='HOME=/work' agy='HOME=/other agy'\n";
  expect(agyCommand(aliases + 'run agy')).toEqual({ home: '/other' });
  expect(agyCommand(aliases + 'run work agy')).toEqual({ home: '/work' });
  expect(agyCommand(aliases + 'run run agy')).toEqual({ home: '/other' });
  expect(agyCommand("alias run='env\t' work='HOME=/work ' start=agy\nrun work start")).toEqual({
    home: '/work',
  });
  expect(agyCommand("alias run='env ' work='HOME=$OTHER agy'\nrun work")).toEqual({
    home: '$OTHER',
  });
  expect(agyCommand("alias run='env ' agy=codex\nrun agy")).toBeUndefined();
});

it('limits Bash argument expansion to the next eligible unquoted word', () => {
  const aliases = "alias run='env ' plain=env agy=codex\n";
  for (const command of ['plain agy', 'run "agy"', 'run \\agy', 'run FLAG=1 agy', 'run >out agy'])
    expect(agyCommand(aliases + command)).toEqual({ home: undefined });
  expect(agyCommand("alias run='env ' next=work work='HOME=/work agy'\nrun next")).toEqual({
    home: '/work',
  });
  expect(agyCommand("alias run='env ' next='HOME=/work' agy=codex\nrun next agy")).toEqual({
    home: '/work',
  });
});

it.each(['agy.bat', 'AGY.COM', 'C:/Program Files/agy.bat', '/opt/bin/agy.com'])(
  'recognizes the explicit Gemini launcher %s',
  (name) => {
    expect(agyCommand(`exec "${name}" --server`)?.executable).toBe(name);
    expect(isAgyCommand(`echo "${name}"`)).toBe(false);
  },
);

it.each(['bash', 'dash', 'sh'])(
  'tracks PATH assignments from parameter expansion in %s',
  (shell) => {
    const path = (setup: string) => agyCommand(setup + '; agy', shell)?.searchPath;
    expect(path('unset PATH; : "${PATH:=/tools}"')).toBe('/tools');
    expect(path('unset PATH; : ${PATH=/tools}')).toBe('/tools');
    expect(path('PATH=; : "${PATH:=/tools:/bin}"')).toBe('/tools:/bin');
    expect(path('PATH=; : "${PATH=/tools}"')).toBe('');
    expect(path('PATH=/bin; : "${PATH:=/tools}"')).toBe('/bin');
    expect(path('PATH=; : "${PATH:-/tools}"')).toBe('');
    expect(path("PATH=; : '${PATH:=/tools}'")).toBe('');
    expect(path('PATH=; : \\${PATH:=/tools}')).toBe('');
    expect(path('PATH=; (: "${PATH:=/tools}")')).toBe('');
    expect(path('PATH=; : "$(: ${PATH:=/tools})"')).toBe('');
    expect(path('PATH=; : "${PATH:=$DEFAULT}"')).toBeNull();
    expect(path('PATH=; test -n "$MODE" && : "${PATH:=/tools}"')).toBeNull();
  },
);

it('distinguishes an unset Gemini search path from an uncertain one', () => {
  expect(agyCommand('unset PATH; agy')?.searchPath).toBe('');
  expect(agyCommand('unset -v PATH; agy')?.searchPath).toBe('');
  expect(agyCommand('unset -f PATH; agy')?.searchPath).toBeUndefined();
  expect(agyCommand('test -f flag && unset PATH; agy')?.searchPath).toBeNull();
  expect(agyCommand('(unset PATH); agy')?.searchPath).toBeUndefined();
  expect(agyCommand('unset PATH; export PATH=/tools; agy')?.searchPath).toBe('/tools');
});

it('preserves launcher names and scoped search paths for Gemini sign-in', () => {
  for (const name of ['AGY', 'agy.exe', 'AgY.CMD'])
    expect(agyCommand(`exec ${name} --server`)?.executable).toBe(name);
  expect(agyCommand('agy || agy.exe')?.executable).toBeNull();
  expect(agyCommand('env PATH=/tools HOME=/work bash -c "agy.cmd --server"')).toEqual({
    home: '/work',
    executable: 'agy.cmd',
    searchPath: '/tools',
  });
  expect(agyCommand('PATH=/tools; agy')?.searchPath).toBe('/tools');
  expect(agyCommand('export PATH=/tools; agy')?.searchPath).toBe('/tools');
  expect(agyCommand('(export PATH=/tools); agy')?.searchPath).toBeUndefined();
  expect(agyCommand('PATH=/one agy || PATH=/two agy')?.searchPath).toBeNull();
  expect(agyCommand('env -u PATH agy')?.searchPath).toBeNull();
  expect(agyCommand('command -p agy')?.searchPath).toBeNull();
});

it('retains the configured agy executable through wrappers and distinguishes ambiguous launches', () => {
  expect(agyCommand('bash -c \'env HOME=/work "/my tools/agy" --server\'')).toEqual({
    home: '/work',
    executable: '/my tools/agy',
  });
  expect(agyCommand('/one/agy || /two/agy')).toEqual({ home: undefined, executable: null });
});

it('uses the interactive Gemini profile after a check in a different home', () => {
  const check = 'HOME=/check /opt/bin/agy models && ';
  expect(agyCommand(check + 'exec codex')).toBeUndefined();
  expect(agyCommand(check + 'HOME=/work agy --server')).toEqual({ home: '/work' });
});

it('clears inherited Gemini paths when env groups the reset with other flags', () => {
  for (const flags of ['-iv', '-vi', '-vvi', '-ivC /tmp']) {
    expect(agyCommand(`env ${flags} agy --server`)).toEqual({ home: null });
    expect(agyCommand(`env ${flags} HOME=/work agy`)).toEqual({ home: '/work', searchPath: null });
  }
  expect(agyCommand('env -vi HOME=/work PATH=/tools agy')).toEqual({
    home: '/work',
    searchPath: '/tools',
  });
  expect(agyCommand('env -v -C/dir agy')).toStrictEqual(agyCommand('agy'));
});

it('checks the shell HOME before expanding a Windows profile tilde', () => {
  const profile = (command: string) => agyCommand(command, 'bash', 'USERPROFILE')?.home;
  expect(profile('HOME=/work; USERPROFILE=~/profile agy')).toBeNull();
  expect(profile('export HOME=/work; USERPROFILE=~ agy')).toBeNull();
  expect(profile("HOME=/work bash -c 'USERPROFILE=~/profile agy'")).toBeNull();
  expect(profile('run() { USERPROFILE=~/profile agy; }; HOME=/work run')).toBeNull();
  expect(profile('HOME=/work; USERPROFILE=C:/fixed agy')).toBe('C:/fixed');
  expect(profile('(HOME=/work); USERPROFILE=~/profile agy')).toBe('~/profile');
  expect(profile('HOME=/work; agy')).toBeUndefined();
});

it('tracks chained Bash name references regardless of declaration order', () => {
  for (const definitions of [
    'declare -n outer=inner; declare -n inner=HOME',
    'declare -n inner=HOME outer=inner',
    'declare -n outer=middle middle=inner inner=HOME',
  ]) {
    expect(agyCommand(definitions + '; outer=/work; agy')?.home).toBeNull();
    expect(agyCommand(definitions + '; printf -v outer /work; agy')?.home).toBeNull();
    expect(agyCommand(definitions + '; echo "$outer"; agy')?.home).toBeUndefined();
  }
  expect(agyCommand('declare -n a=b b=PATH; a=/tools; agy')?.searchPath).toBeNull();
  expect(
    agyCommand('declare -n a=b b=USERPROFILE; a=/work; agy', 'bash', 'USERPROFILE')?.home,
  ).toBeNull();
  expect(agyCommand('declare -n a=b; (declare -n b=HOME); a=/work; agy')?.home).toBeUndefined();
  expect(
    agyCommand('declare -n a=b; setup() { local -n b=HOME; }; setup; a=/work; agy')?.home,
  ).toBeUndefined();
  expect(
    agyCommand('declare -n a=b; setup() { declare -gn b=HOME; }; setup; a=/work; agy')?.home,
  ).toBeNull();
  expect(agyCommand('declare -n a=b b=a; a=/work; agy')?.home).toBeUndefined();
});

it('respects the order of writes through Bash name references', () => {
  const scan = (setup: string) => agyCommand('declare -n ref=HOME; ' + setup + '; agy')?.home;
  expect(scan('export ref+=/work')).toBeNull();
  expect(scan('readonly ref+=/work')).toBeNull();
  expect(scan('declare -gx HOME=/one ref=/two')).toBeNull();
  expect(scan('declare -gx ref=/two HOME=/one')).toBe('/one');
  expect(agyCommand('declare -n ref=PATH; export ref+=:/tools; agy')?.searchPath).toBeNull();
});

it('leaves the Gemini folder unknown for Bash writes through variable references', () => {
  for (const setup of [
    'declare -n ref=HOME; declare -gx HOME=/work; printf -v ref /other',
    'declare -n ref=HOME; read ref <<< /work',
    'declare -n ref=HOME; ((ref=42))',
    'declare -n ref=HOME; ref=/work',
    'builtin typeset -gn ref=HOME; printf -v ref /work',
    'run() { local -n ref=HOME; ref=/work; }; run',
    'target=HOME; declare -n ref="$target"; ref=/work',
    'ref=HOME; declare -n ref; ref=/work',
    'target=HOME; export "$target=/work"',
    'target=HOME; unset "$target"',
    'declare -n ref=HOME; declare -gx HOME=/work; ref=/other',
    'declare expr="HOME=42"; ((expr))',
    'declare -i expr="HOME=42"',
    'expr="HOME=42"; ((expr))',
    'dest=HOME; (( $dest=3 ))',
  ])
    expect(agyCommand(setup + '; agy')?.home, setup).toBeNull();
  expect(
    agyCommand('declare -n ref=USERPROFILE; ref=/work; agy', 'bash', 'USERPROFILE')?.home,
  ).toBeNull();
  expect(agyCommand('declare -n ref=PATH; ref=/bin; agy')?.searchPath).toBeNull();
});

it.each([
  "declare -i n; printf -v n %s 'HOME=42'",
  "declare -i n; printf -vn 'HOME=%d' 42",
  "declare -i n; printf -v 'n[1]' %s 'HOME=42'",
  "declare -i n; read -r n <<< 'HOME=42'",
  "declare -i n; read -a n <<< 'HOME=42'",
  "declare -i REPLY; read -r <<< 'HOME=42'",
  'declare -i n; read n < input',
  'declare -i n; read -a n -u 3 <<< 42',
  'run() { local -i n; printf -v n %s "$value"; }; run',
  'declare -i n; declare -n ref=n; printf -v ref %s HOME=42',
])('avoids guessing the Gemini home after a Bash builtin writes an integer in %s', (setup) => {
  expect(agyCommand(setup + '; agy')?.home).toBeNull();
});

it.each([
  "printf -v n %s 'HOME=42'",
  "read n <<< 'HOME=42'",
  'declare -i n; printf -v n %d 42',
  'declare -i n; printf -v n -- %s 42',
  'declare -i n; printf -v n 42',
  'declare -i n; read -r n <<< 42',
  "declare -i n; (read n <<< 'HOME=42')",
  "declare -i n; run() { local n; printf -v n %s 'HOME=42'; }; run",
  "declare -i n; declare +i n; read n <<< 'HOME=42'",
  "declare -i n; printf 'HOME=42' | read n",
])('keeps the inherited Gemini home for a safe Bash builtin write in %s', (setup) => {
  expect(agyCommand(setup + '; agy')).toEqual({ home: undefined });
});

it.each([
  "declare -i count=0; count='HOME=42'",
  'typeset -ix count; export count="HOME=42"',
  'declare -i count; count+="HOME=42"',
  'declare -i count; count[1]="HOME=42"',
  'run() { local -i count; count="HOME=42"; }; run',
  'setup() { declare -gi count; }; setup; count="HOME=42"',
  'declare -i count; run() { count="HOME=42"; }; run',
  'true && declare -i count; count="HOME=42"',
  'run() { local count; declare -gi count="HOME=42"; }; run',
  'declare -i count; run() { local count; declare -g count="HOME=42"; }; run',
  'declare -i count; run() { local -I count; count="HOME=42"; }; run',
])('leaves the Gemini folder unknown after a Bash integer write in %s', (setup) => {
  expect(agyCommand(setup + '; agy')?.home).toBeNull();
});

it.each([
  'declare -i count; declare +i count',
  'declare -i count; unset count',
  'run() { local -i count; }; run',
  '(declare -i count)',
  'declare -i other',
  'run() { local -i count; declare -g count="HOME=42"; }; run',
  'declare -i count; run() { local count; count="HOME=42"; }; run; declare +i count',
])('keeps an ordinary Bash assignment literal after %s', (setup) => {
  expect(agyCommand(setup + '; count="HOME=42"; agy')).toEqual({ home: undefined });
});

it('keeps literal Gemini folders and isolates unrelated Bash references', () => {
  expect(agyCommand('declare -n ref=HOME; HOME=/fixed ref=/work agy')?.home).toBeNull();
  expect(agyCommand('declare -n ref=HOME; ref=/work HOME=/fixed agy')?.home).toBe('/fixed');
  expect(agyCommand('declare -n ref=HOME; echo "$ref"; agy')).toEqual({ home: undefined });
  expect(agyCommand('declare -n ref=HOME; ref=/work; HOME=/fixed agy')?.home).toBe('/fixed');
  expect(agyCommand('declare -n ref=OTHER; ref=/work; agy')).toEqual({ home: undefined });
  expect(agyCommand('(declare -n ref=HOME; ref=/work); agy')).toEqual({ home: undefined });
  expect(agyCommand('expr="HOME=42"; expr=7; ((expr)); agy')).toEqual({ home: undefined });
  expect(agyCommand('declare expr="HOME=42"; echo "$expr"; agy')).toEqual({ home: undefined });
  expect(agyCommand('expr="HOME=42"; echo "$expr"; agy')).toEqual({ home: undefined });
  expect(agyCommand('export OTHER="$HOME"; agy')).toEqual({ home: undefined });
});

it('expands a tilde against an earlier HOME in the same launch', () => {
  expect(agyCommand('HOME=/work HOME=~/account agy')).toEqual({ home: '/work/account' });
  expect(agyCommand('HOME=/work FLAG=1 HOME=~ agy', 'dash')?.home).toBe('/work');
  expect(agyCommand('HOME=~/work HOME=~/one HOME=~/two agy')?.home).toBe('~/work/one/two');
  expect(agyCommand('run() { agy; }; HOME="/work home" HOME=~/account run')?.home).toBe(
    '/work home/account',
  );
  expect(agyCommand("HOME=/work HOME=~/account bash -c 'agy'")?.home).toBe('/work/account');
  expect(agyCommand('HOME=/work USERPROFILE=~/profile agy', 'bash', 'USERPROFILE')?.home).toBe(
    '/work/profile',
  );
  expect(agyCommand('HOME=/work PATH=~/bin agy')?.searchPath).toBe('/work/bin');
  expect(agyCommand("HOME=/work HOME='~/account' agy")?.home).toBeNull();
  expect(agyCommand("HOME='~/work' HOME=~/account agy")?.home).toBeNull();
});

it('keeps shell tilde expansion separate from env arguments and declarations', () => {
  expect(agyCommand('env HOME=/work HOME=~/account agy')?.home).toBe('~/account');
  expect(agyCommand('HOME=/work env HOME=~/account agy')?.home).toBe('~/account');
  expect(agyCommand('declare -gx HOME=/work HOME=~/account; agy')?.home).toBe('~/account');
  expect(
    agyCommand('USERPROFILE=/work USERPROFILE=~/profile agy', 'bash', 'USERPROFILE')?.home,
  ).toBe('~/profile');
});

it('requires an unquoted tilde and separator before expanding the Gemini home', () => {
  for (const value of ['~"/work"', "~'/'work", '~\\/work', '~""'])
    expect(agyCommand(`HOME=${value} agy`)).toEqual({ home: null });
  expect(agyCommand('HOME=~ agy')?.home).toBe('~');
  expect(agyCommand('HOME=~/"work dir" agy')?.home).toBe('~/work dir');
});

it('only expands a tilde passed through env when the shell expands assignment arguments', () => {
  for (const shell of ['bash', 'dash', 'sh', 'ksh', 'fish', 'zsh']) {
    expect(agyCommand('HOME=~/work agy', shell)?.home).toBe('~/work');
    expect(agyCommand('env HOME=~/work agy', shell)?.home).toBe(shell === 'bash' ? '~/work' : null);
  }
  expect(agyCommand("bash --posix -c 'env HOME=~/work agy'")?.home).toBeNull();
  expect(agyCommand("dash -c 'env HOME=~/work agy'")?.home).toBeNull();
  expect(agyCommand('HOME=/base:~/work agy')?.home).toBeNull();
});

it('does not assume a cleared home or expand a quoted tilde', () => {
  expect(agyCommand('HOME=/work exec -c agy')).toEqual({ home: null });
  expect(agyCommand('exec -cl env HOME=/other agy')).toEqual({ home: '/other', searchPath: null });
  expect(agyCommand('HOME=~/work agy')).toEqual({ home: '~/work' });
  expect(agyCommand("HOME='~/work' agy")).toEqual({ home: null });
  expect(agyCommand("env -S 'HOME=~/work agy'")).toEqual({ home: null });
  expect(agyCommand("run() { agy; }; HOME='~/work' run")).toEqual({ home: null });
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
  ['codex "$\\\n(printf " -- ")"; echo', 'codex "$\\\n(printf " -- ")" --new ; echo'],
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

it.each([
  ['codex -- "Check the parser."', 'Check the parser.'],
  ['codex summarize', 'summarize'],
  ["codex 'Check'", 'Check'],
  ['codex --model fast summarize', 'summarize'],
  ['codex review', undefined],
  ['codex -- review', 'review'],
  ['codex exec "Check the parser."', undefined],
  ['codex e -- review', undefined],
  ['codex mcp list', undefined],
  ['codex help review', undefined],
  ["exec env MODE=test codex --model fast 'Check the parser.' > log", 'Check the parser.'],
  ["codex -c 'model = x' --no-alt-screen Check\\ this # later", 'Check this'],
  ["codex -- 'Read $(id) and $USER literally.' && echo done", 'Read $(id) and $USER literally.'],
  ['codex -- "Check the \\$TARGET parser."', 'Check the $TARGET parser.'],
  ['codex -- \\$TARGET', '$TARGET'],
  ['codex resume 0199 -- "\\$\\\nTARGET"', '$TARGET'],
  ["codex -- '$\\\nTARGET'", '$\\\nTARGET'],
  ['codex -- "$\\\n."', '$.'],
  ['codex -- "Read *.ts"', 'Read *.ts'],
  ['codex -- \\*.ts', '*.ts'],
  ["codex --model $MODEL -- 'Check the parser.'", 'Check the parser.'],
  ["codex resume $ID -- 'Read $ID'", 'Read $ID'],
  ['codex --model "$MODEL"', undefined],
  ['codex -mfoo -- review', 'review'],
  ['codex -pwork "Review the parser."', 'Review the parser.'],
  ['codex resume -mfoo --last continue', 'continue'],
  ['codex --future-switch -- review', 'review'],
  ['codex --add-dir - "Review the parser."', 'Review the parser.'],
  ['codex --add-dir - resume 0199 "Review the parser."', 'Review the parser.'],
  ['codex resume --last --add-dir - continue', 'continue'],
  ['codex resume --add-dir --last 0199', undefined],
  ['codex fork --add-dir=--last 0199 -- continue', 'continue'],
  ['codex resume --add-dir=-docs --last -- --search', '--search'],
  ['codex resume "$ID"', undefined],
  ['codex resume -m x 0199 -- continue', 'continue'],
  ['codex resume -- 0199 continue', 'continue'],
  ['codex fork --last continue', 'continue'],
  ['codex fork -- 0199', undefined],
  ["codex resume --last --add-dir '/work/my project'", undefined],
  ["codex -c 'model = x' --model 'two words'", undefined],
  ["claude -- 'Check the parser.'", undefined],
])('extracts only the Codex prompt from %s', (command, expected) => {
  expect(codexPrompt(command)).toBe(expected);
});

it.each([
  ['codex -- "Check the $TARGET parser."', 'bash'],
  ['codex --add-dir - "Check the $TARGET parser."', 'bash'],
  ['codex "$TARGET"', 'sh'],
  ['codex -- $TARGET', 'sh'],
  ['codex -- $\\\nTARGET', 'bash'],
  ['codex -- "$\\\n\\\n{TARGET}"', 'bash'],
  ['codex resume --last -- "Read $\\\n(printf alpha)"', 'bash'],
  ['codex resume 0199 -- "$\\\n((1+2))"', 'bash'],
  ['codex -- "$\\\nTARGET"', 'dash'],
  ['codex -- "Check "${TARGET}', 'bash'],
  ['codex -- "Read $(cat task)"', 'bash'],
  ['codex -- "Check `hostname`"', 'sh'],
  ['codex -- $((1+2))', 'bash'],
  ['codex -- "Check $=TARGET"', 'zsh'],
  ['codex -- "Check $^TARGET"', 'zsh'],
  ['codex -- TASK=~/repo', 'bash'],
  ['codex -- TASK+=~/repo', 'bash'],
  ['codex -- TA\\\nSK=\\\n~/repo', 'bash'],
  ['codex -- TASK=~\\\n/repo', 'bash'],
  ['codex -- TASK=~"literal":~/repo', 'bash'],
  ['codex -- TASK=src:~/repo', 'bash'],
  ['codex -- TASK=~/"my repo"', 'bash'],
  ['codex resume 0199 -- TASK="src":~/repo', 'bash'],
  ['codex resume --last _TASK2+=src:~+/repo', 'bash'],
  ['codex -- ~/task', 'zsh'],
  ['codex -- =ls', 'zsh'],
  ['codex -- ""=ls', 'zsh'],
  ['codex resume 0199 -- ="ls"', 'zsh'],
  ['codex -- *.ts', 'sh'],
  ['codex -- {a,b}', 'bash'],
  ['codex -- (cat task)', 'fish'],
  ['codex resume 0199 -- "$TASK"', 'bash'],
  ['codex fork --last "$TASK"', 'bash'],
])('counts the prompt in %s without replaying a %s expansion', (command, shell) => {
  expect(codexHasPrompt(command, shell)).toBe(true);
  expect(codexPrompt(command, shell)).toBeNull();
});

it.each([
  ['"TASK=~/repo"', 'TASK=~/repo'],
  ['TASK="~/repo"', 'TASK=~/repo'],
  ['TASK=\\~/repo', 'TASK=~/repo'],
  ['TASK=~"/repo"', 'TASK=~/repo'],
  ['TASK=~\\/repo', 'TASK=~/repo'],
  ['TASK"="~/repo', 'TASK=~/repo'],
  ['TASK\\=~/repo', 'TASK=~/repo'],
  ['TASK=src":"~/repo', 'TASK=src:~/repo'],
  ['TASK=src\\:~/repo', 'TASK=src:~/repo'],
  ['TASK=src=~/repo', 'TASK=src=~/repo'],
  ['TASK-NAME=~/repo', 'TASK-NAME=~/repo'],
  ['src:~/repo', 'src:~/repo'],
])('keeps the tilde literal in the Bash argument %s', (argument, expected) => {
  expect(agentPrompt('codex -- ' + argument)).toBe(expected);
});

it.each(['sh', 'dash', 'zsh', 'fish'])('keeps assignment arguments literal in %s', (shell) => {
  expect(agentPrompt('codex -- TASK=~/repo', shell)).toBe('TASK=~/repo');
  expect(agentPrompt('codex resume 0199 -- TASK=src:~/repo', shell)).toBe('TASK=src:~/repo');
});

it.each([
  'claude -- "Review !!"',
  'claude --resume original "Review !$"',
  'codex -- !!',
  'codex resume 0199 -- "Review !-2"',
  'claude -- !echo',
  'codex -- "Review !?parser?"',
  'claude -- !#',
])('counts the task in %s without replaying Bash or Zsh history', (command) => {
  expect(agentPrompt(command, 'bash')).toBeNull();
  expect(agentPrompt(command, 'zsh')).toBeNull();
});

it.each([
  ["claude -- 'Review !!'", 'Review !!'],
  ['codex -- \\!\\!', '!!'],
  ['claude -- "Review \\!\\!"', 'Review \\!\\!'],
  ['codex resume 0199 -- "Done!"', 'Done!'],
  ['claude -- "Check! A!=B"', 'Check! A!=B'],
])('keeps literal exclamation marks in the Bash task %s', (command, expected) => {
  expect(agentPrompt(command, 'bash')).toBe(expected);
});

it('keeps history references literal under dash', () => {
  expect(agentPrompt('claude -- "Review !!"', 'dash')).toBe('Review !!');
  expect(agentPrompt('codex resume 0199 -- !$', 'dash')).toBe('!$');
});

it.each([
  ['claude -- "Review !{echo}"', null],
  ['codex resume 0199 -- "Review !:1"', null],
  ['codex -- "Done!"', null],
  ['codex -- Done!', 'Done!'],
  ['codex -- "Review \\!\\!"', null],
  ['claude --resume original "Review \\!\\!"', null],
  ["claude -- 'Review !!'", 'Review !!'],
  ["claude -- 'Review \\!\\!'", 'Review \\!\\!'],
  ['codex -- \\!\\!', '!!'],
  ['claude -- "Check! A!=B !(note)"', 'Check! A!=B !(note)'],
])('respects Zsh history quoting in %s', (command, expected) => {
  expect(agentPrompt(command, 'zsh')).toBe(expected);
});

it.each([
  ['claude --resume original -- =ls', null],
  ['claude -- "=ls"', '=ls'],
  ["codex -- '='ls", '=ls'],
  ['codex resume 0199 -- \\=ls', '=ls'],
  ['claude -- task=ls', 'task=ls'],
  ['codex -- =', '='],
  ['codex -- =""', '='],
])('respects leading equals quoting in the Zsh task %s', (command, expected) => {
  expect(agentPrompt(command, 'zsh')).toBe(expected);
});

it.each(['bash', 'dash', 'sh', 'fish'])('keeps a leading equals sign literal in %s', (shell) => {
  expect(agentPrompt('codex -- =ls', shell)).toBe('=ls');
});

it('keeps literal brace arguments under dash', () => {
  const shell = 'dash';
  expect(agentPrompt('codex -- TASK={1..3}', shell)).toBe('TASK={1..3}');
  expect(agentPrompt('claude --resume original -- {one,two}', shell)).toBe('{one,two}');
  expect(agentPrompt('claude --model {opus,summarize}', shell)).toBeUndefined();
  expect(agentPrompt('codex resume 0199 -m model*', shell)).toBeNull();
  expect(agentPrompt('codex -- {a,b}*', shell)).toBeNull();
});

it.each(['bash', 'sh', 'zsh', 'ksh'])('does not replay brace expansions under %s', (shell) => {
  expect(agentPrompt('codex -- TASK={1..3}', shell)).toBeNull();
  expect(agentPrompt('claude -- {one,two}', shell)).toBeNull();
});

it.each([
  'claude --model $MODEL',
  'claude --model $MODEL --',
  'claude --model $MODEL -- summarize',
  'claude --resume original --model $MODEL -- summarize',
  'claude --model $MODEL summarize',
  'claude --resume original --model=${MODEL}',
  'claude --model "prefix-"$MODEL',
  'claude --model "$@"',
  'claude --model "${@}"',
  'claude --model "${!MODEL_@}"',
  'claude --model "${UNSET_VAR:-${MODELS[@]}}"',
  'codex resume 0199 -m"${UNSET_VAR:-$@}"',
  'claude --resume original --model "${MODELS[@]}"',
  'codex --model="${MODELS[@]:1}"',
  'codex resume 0199 -m"$@"',
  'codex fork --last --model "${!MODELS[@]}"',
  'claude --model {opus,summarize}',
  'claude --model {{opus},summarize}',
  'codex --model }{opus,summarize}',
  'claude --resume original --model model* -- summarize',
  'claude --model model?',
  'codex --model model[12]',
  'codex resume 0199 -m model{1..2}',
  'codex fork --last --model=model*',
  'codex --model $MODEL',
  'codex --model=$MODEL',
  'codex resume 0199 -m$MODEL',
  'codex resume -m $MODEL -- 0199',
  'codex fork -m $MODEL -- 0199',
  'codex resume 0199 --model $MODEL continue',
  'codex resume --last --model ${MODEL}',
  'codex -m $(cat model)',
])('reserves a possible task when the shell can split the option in %s', (command) => {
  expect(agentPrompt(command)).toBeNull();
});

it('counts explicit Zsh field splitting in an option value', () => {
  expect(agentPrompt('claude --model $=MODEL', 'zsh')).toBeNull();
  expect(agentPrompt('codex resume -m$=MODEL --last', 'zsh')).toBeNull();
  expect(agentPrompt('claude --model $=MODEL', 'bash')).toBeUndefined();
});

it.each([
  ['claude --model "$MODEL"', undefined],
  ['claude --model "$MODEL" summarize', 'summarize'],
  ['claude --resume original --model="${MODEL}"', undefined],
  ['claude --model "$SESSIONHUB_MODEL"', undefined],
  ['claude --model "$*"', undefined],
  ['claude --model "${MODELS[*]}"', undefined],
  ['claude --model "${MODELS[0]}"', undefined],
  ['claude --model "${#MODELS[@]}"', undefined],
  ['claude --model "\\$@"', undefined],
  ["codex --model '${MODELS[@]}'", undefined],
  ['codex resume 0199 -m"\\${MODELS[@]}"', undefined],
  ['codex --model "$(printf %s "$@")"', undefined],
  ['claude --model "${UNSET_VAR:-$(printf %s "$@")}"', undefined],
  ['claude --model "${UNSET_VAR:-${#MODELS[@]}}"', undefined],
  ['claude --add-dir "${DIRS[@]}"', undefined],
  ['claude --model \\$MODEL', undefined],
  ['claude --model "$MODEL" -- summarize', 'summarize'],
  ['claude summarize --model $MODEL', 'summarize'],
  ['claude --add-dir $DIRS', undefined],
  ['claude --add-dir src/* docs/{a,b}', undefined],
  ['claude --model "{opus,summarize}"', undefined],
  ['claude --resume original --model model\\*', undefined],
  ['claude summarize --model model?', 'summarize'],
  ["codex --model 'model[12]'", undefined],
  ['codex resume 0199 -m model\\? -- continue', 'continue'],
  ['codex --model model* -- review', 'review'],
  ['codex --model=\\$MODEL', undefined],
  ['codex resume 0199 -m"$MODEL"', undefined],
  ['codex --model "$(cat model)"', undefined],
  ['codex --model $((1+2))', undefined],
  ["codex -m '$MODEL'", undefined],
  ['codex resume 0199 --model $MODEL -- continue', 'continue'],
  ['codex fork --model $MODEL -- 0199 continue', 'continue'],
  ['codex resume --model $MODEL --last -- continue', 'continue'],
])('preserves explicit prompts and single option values in %s', (command, expected) => {
  expect(agentPrompt(command)).toBe(expected);
});

it.each([
  ['claude --add-dir src "other project"', undefined],
  ['claude --resume original --add-dir src "$DOCS"', undefined],
  ['claude --add-dir src - docs tests', undefined],
  ['claude --add-dir src --add-dir docs "other project"', undefined],
  ['claude --add-dir=src summarize', 'summarize'],
  ['claude summarize --add-dir src docs', 'summarize'],
  ['claude --add-dir -p docs', undefined],
  ['claude --add-dir -docs src --model opus summarize', 'summarize'],
  ['claude --add-dir src docs -- doctor', 'doctor'],
  ['claude --resume original --add-dir src docs -- --hello', '--hello'],
  ['claude --add-dir src docs -p "$TASK"', null],
  ['claude --allowedTools Read Edit --disallowed-tools Bash Write', undefined],
  ['claude --allowed-tools Read Edit --disallowedTools Bash Write', undefined],
  ['claude --betas beta1 beta2 --tools Read Edit', undefined],
  ['claude --file id1:docs id2:code --mcp-config a.json b.json', undefined],
  ['claude --mcp-config a.json b.json --strict-mcp-config summarize', 'summarize'],
  ['claude --plugin-dir ./plugin summarize', 'summarize'],
  ['codex --add-dir src "Check the parser."', 'Check the parser.'],
])('distinguishes a task from Claude option values in %s', (command, expected) => {
  expect(agentPrompt(command)).toBe(expected);
});

it.each([
  ['claude -- "Check the parser."', 'Check the parser.'],
  ["exec env MODE=test claude --model opus 'Check the parser.'", 'Check the parser.'],
  ['claude --verbose --dangerously-skip-permissions Check\\ this', 'Check this'],
  ['claude --resume original "Check the parser."', 'Check the parser.'],
  ['claude --resume original "Check the $\\\nTARGET parser."', null],
  ["claude -- $\\\n'Review\\tparser'", 'Review\tparser'],
  ['claude --system-prompt "- Be brief" "Check the parser."', 'Check the parser.'],
  ["claude --resume original --append-system-prompt '- Be brief' summarize", 'summarize'],
  ['claude --system-prompt "- Be brief" "$TASK"', null],
  ['claude --debug --model opus', undefined],
  ['claude --brief --model opus summarize', 'summarize'],
  ['claude --brief -- doctor', 'doctor'],
  ['claude --brief summarize', 'summarize'],
  ['claude --restricted --safe-mode --desktop "Check the parser."', 'Check the parser.'],
  ['claude --name -docs "Check the parser."', 'Check the parser.'],
  ['claude -n --brief --settings -docs.json --debug-file -debug.log summarize', 'summarize'],
  ['claude --system-prompt "--model" summarize', 'summarize'],
  ['claude --system-prompt "--" doctor', undefined],
  ['claude --future-option -- doctor', 'doctor'],
  ['claude --future-option --model opus', undefined],
  ['claude --future-option "two words"', undefined],
  ['claude -r --model opus summarize', 'summarize'],
  ['claude --worktree docs --resume -- "Check the parser."', 'Check the parser.'],
  ['claude --continue "Check $HOME"', null],
  ['claude --resume original -- TASK=src:~/repo', null],
  ["claude -p 'Check $HOME'", 'Check $HOME'],
  ["claude -p 'Summarize.'", 'Summarize.'],
  ["claude 'Summarize.'", 'Summarize.'],
  ['claude summarize', 'summarize'],
  ['claude -p summarize', 'summarize'],
  ['claude --model opus summarize', 'summarize'],
  ['claude --resume original summarize', 'summarize'],
  ['claude -- doctor', 'doctor'],
  ['claude --model opus', undefined],
  ['claude help', undefined],
  ['claude plugins list', undefined],
  ['claude mcp add example -- node server.js', undefined],
  ['claude upgrade', undefined],
  ['claude doctor', undefined],
  ['claude --model "my model" --append-system-prompt "Help the owner."', undefined],
  ['claude --resume "last session"', undefined],
  ['claude --settings "$SETTINGS" --verbose', undefined],
  ['claude --model=x', undefined],
  ['claude', undefined],
  ['node claude -- "Check the parser."', undefined],
  ['codex -- "Check the parser."', 'Check the parser.'],
])('extracts the profile task in %s', (command, expected) => {
  expect(agentPrompt(command)).toBe(expected);
});
