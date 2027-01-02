/**
 * Puts values such as `{file}` into a command template and splits it into words.
 * Quotes group a part of a word, as in a shell: `--dir="{dir}"` is one word. A value
 * never splits a word, also when it holds spaces.
 */
export function fillTemplate(template: string, values: Record<string, string>): string[] {
  return splitWords(template, 'template').map((part) =>
    part.replace(/\{(\w+)\}/g, (match, key: string) =>
      Object.hasOwn(values, key) ? values[key]! : match,
    ),
  );
}

/** Where a word is in its line. */
interface Span {
  pattern: boolean;
  expands: boolean;
  maySplit: boolean;
  start: number;
  end: number;
}

/** True when the unquoted character at the index `i` ends a command of a shell line. */
function endsCommand(line: string, i: number): boolean {
  if (line[i] === '&' && line[i + 1] === '>') return false;
  return ';|&\n'.includes(line[i]!);
}

const envEscapes: Record<string, string> = {
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
  v: '\v',
};

function splitWords(text: string, mode: 'template' | 'env'): string[] {
  const words: string[] = [];
  let word: string | null = null;
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    let char = text[i]!;
    if (mode === 'env') {
      if (char === '#' && word === null) break;
      if (char === '\\' && quote !== "'" && i + 1 < text.length) {
        const escape = text[++i]!;
        if (escape === 'c') break;
        if (escape !== '_') {
          word = (word ?? '') + (envEscapes[escape] ?? escape);
          continue;
        }
        char = ' ';
      }
    }
    if (quote) {
      if (char === quote) quote = null;
      else word += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      word ??= '';
    } else if (/\s/.test(char)) {
      if (word !== null) words.push(word);
      word = null;
    } else {
      word = (word ?? '') + char;
    }
  }
  if (word !== null) words.push(word);
  return words;
}

/** Recognizes Codex and literal CODEX_HOME assignments in a profile's launch command. */
export function codexCommand(command: string, shell = 'bash') {
  return agentCommand(command, 'codex', shellWords(command, shell), 'CODEX_HOME');
}

/** Codex arguments before a shell separator, comment or `--`, or null for another program. */
export function codexArguments(command: string, shell = 'bash'): string[] | null {
  const start = codexCommand(command, shell).argumentsAt;
  if (start === undefined) return null;
  return shellWords(command, shell, start).words;
}

/** The options of Codex that take no value. */
const codexSwitches = new Set([
  '-h',
  '-V',
  '--all',
  '--approve-for-me',
  '--cloud',
  '--dangerously-bypass-approvals-and-sandbox',
  '--dangerously-bypass-hook-trust',
  '--full-auto',
  '--help',
  '--include-non-interactive',
  '--last',
  '--no-alt-screen',
  '--no-daemon',
  '--oss',
  '--search',
  '--strict-config',
  '--version',
  '--worktree',
  '--yolo',
]);

const claudeSwitches = new Set([
  '-c',
  '-h',
  '-p',
  '-v',
  '--allow-account-switch',
  '--allow-dangerously-skip-permissions',
  '--ax-screen-reader',
  '--background',
  '--bare',
  '--bg',
  '--brief',
  '--chrome',
  '--continue',
  '--dangerously-skip-permissions',
  '--desktop',
  '--disable-slash-commands',
  '--exclude-dynamic-system-prompt-sections',
  '--fork-session',
  '--forward-subagent-text',
  '--help',
  '--ide',
  '--include-hook-events',
  '--include-partial-messages',
  '--no-chrome',
  '--no-session-persistence',
  '--print',
  '--replay-user-messages',
  '--restricted',
  '--safe-mode',
  '--strict-mcp-config',
  '--tmux',
  '--verbose',
  '--version',
]);

const claudeHyphenValues = new Set([
  '-n',
  '--agent',
  '--agents',
  '--append-system-prompt',
  '--debug-file',
  '--fallback-model',
  '--model',
  '--name',
  '--plugin-dir',
  '--remote-control-session-name-prefix',
  '--settings',
  '--system-prompt',
]);

const claudeVariadicOptions = new Set([
  '--add-dir',
  '--allowed-tools',
  '--allowedTools',
  '--betas',
  '--disallowed-tools',
  '--disallowedTools',
  '--file',
  '--mcp-config',
  '--tools',
]);

const codexSubcommands = new Set([
  'agents',
  'app-server',
  'archive',
  'completion',
  'debug',
  'delete',
  'doctor',
  'e',
  'exec',
  'exec-server',
  'features',
  'help',
  'login',
  'logout',
  'mcp',
  'migrate-nfs-db',
  'migrate-rollouts',
  'plugin',
  'queue',
  'remote-control',
  'review',
  'sandbox',
  'unarchive',
  'update',
]);

const claudeSubcommands = new Set([
  'accept-program',
  'agents',
  'attach',
  'auth',
  'auto-mode',
  'doctor',
  'gateway',
  'help',
  'import',
  'install',
  'kill',
  'logs',
  'mcp',
  'plugin',
  'plugins',
  'purge',
  'respawn',
  'rm',
  'setup-token',
  'stop',
  'ultrareview',
  'update',
  'upgrade',
]);

const codexValueOptions = new Set([
  '-C',
  '--cd',
  '-a',
  '--ask-for-approval',
  '-c',
  '--config',
  '-i',
  '--image',
  '-m',
  '--model',
  '-p',
  '--profile',
  '-s',
  '--sandbox',
  '--add-dir',
  '--disable',
  '--enable',
  '--env',
  '--local-provider',
  '--remote',
  '--remote-auth-token-env',
]);

/** Flags and positional arguments before `--`, excluding the values of known options. */
export function* agentArguments(agent: 'claude' | 'codex', args: string[]) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--') break;
    yield arg;
    if (agent === 'claude') {
      if (claudeHyphenValues.has(arg)) i++;
      else if (claudeVariadicOptions.has(arg))
        while (i + 1 < args.length && !args[i + 1]!.startsWith('-')) i++;
    } else if (codexValueOptions.has(arg) && !args[i + 1]?.startsWith('-')) i++;
  }
}

/** Whether the agent exits after the task. Pass only the arguments after the program name. */
export function isOneShotAgent(agent: 'claude' | 'codex', args: string[]): boolean {
  for (const arg of agentArguments(agent, args)) {
    if (agent === 'claude') {
      if (arg === '--print' || /^-c*p/.test(arg)) return true;
    } else if (!arg.startsWith('-')) return arg === 'exec' || arg === 'e' || arg === 'review';
  }
  return false;
}

/**
 * Whether Codex starts with a prompt, including one the shell expands. Without a leading
 * `--`, a single literal word can be a subcommand.
 */
export function codexHasPrompt(command: string, shell = 'bash'): boolean {
  return codexPrompt(command, shell) !== undefined;
}

/** The literal Codex task, null if the shell can expand it, or undefined without a task. */
export function codexPrompt(command: string, shell = 'bash'): string | null | undefined {
  const start = codexCommand(command, shell).argumentsAt;
  if (start === undefined) return;
  return promptArgument(command, shell, start, 'codex');
}

/** Like codexPrompt, also for Claude profiles. */
export function agentPrompt(command: string, shell = 'bash'): string | null | undefined {
  const start = claudeCommand(command, shell).argumentsAt;
  return start === undefined
    ? codexPrompt(command, shell)
    : promptArgument(command, shell, start, 'claude');
}

function promptArgument(command: string, shell: string, start: number, agent: 'claude' | 'codex') {
  const { words, spans } = shellWords(command, shell, undefined, start);
  const switches = agent === 'codex' ? codexSwitches : claudeSwitches;
  const positional: Array<string | null> = [];
  const after: Array<string | null> = [];
  let last = false;
  let splitAt: number | undefined;
  let afterDelimiter = false;
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    const value = spans[i]!.expands ? null : word;
    if (afterDelimiter) after.push(value);
    else if (word === '--') afterDelimiter = true;
    else if (!word.startsWith('-')) positional.push(value);
    else if (agent === 'codex' && word === '--last') last = true;
    else if (!switches.has(word)) {
      const next = words[i + 1];
      if (agent === 'claude' && claudeVariadicOptions.has(word)) {
        i++;
        while (i + 1 < words.length) {
          const extra = words[i + 1]!;
          if (extra.startsWith('-') && extra !== '-') break;
          i++;
        }
        continue;
      }
      if (!word.includes('=')) {
        if (agent === 'codex') {
          const attached = word.length > 2 && !word.startsWith('--');
          if (!attached && next !== '--') i++;
        } else if (claudeHyphenValues.has(word) || !next?.startsWith('-')) i++;
      }
      if (spans[i]?.maySplit) splitAt ??= positional.length;
    }
  }
  const [first] = positional;
  if (agent === 'codex' && (first === 'resume' || first === 'fork')) {
    // The id of the session comes before the prompt, and --last takes its place.
    const index = last ? 1 : 2;
    const task = [...positional, ...after][index];
    if (splitAt !== undefined && splitAt <= index && (!after.length || task === undefined))
      return null;
    return task;
  }
  if (splitAt === 0 && (agent === 'claude' || !after.length)) return null;
  const subcommands = agent === 'codex' ? codexSubcommands : claudeSubcommands;
  if (first && subcommands.has(first)) return;
  if (after.length) return after[0];
  if (first !== '') return first;
}

export function claudeCommand(command: string, shell = 'bash') {
  return agentCommand(command, 'claude', shellWords(command, shell), 'CLAUDE_CONFIG_DIR');
}

const shellPrefixes = new Set([
  'if',
  'then',
  'elif',
  'else',
  'while',
  'until',
  'do',
  '{',
  '!',
  'time',
]);
const bashOrZsh = (shell: string) => shell === 'bash' || shell === 'zsh';
const bourneShells = new Set(['sh', 'dash', 'ash']);
const kornShells = new Set(['ksh', 'ksh93']);
const posixShells = new Set([...bourneShells, ...kornShells]);
const blockShells = new Set([...posixShells, 'bash']);
const specialBuiltins = new Set([
  ':',
  '.',
  'break',
  'continue',
  'eval',
  'exec',
  'exit',
  'export',
  'readonly',
  'return',
  'set',
  'shift',
  'times',
  'trap',
  'unset',
]);
const zshPrefixes = new Set(['noglob', 'nocorrect']);
const fishPrefixes = new Set(['if', 'else', 'while', 'and', 'or', 'not', 'time']);

export function isAgyExecutableName(name: string): boolean {
  return /^agy(?:\.(?:exe|cmd|bat|com))?$/i.test(name);
}

/** Recognizes possible agy terminal launches in shell branches and groups, excluding known checks. */
export function isAgyCommand(command: string, shell = 'bash'): boolean {
  return (
    scanAgy(command, shell, 'HOME', { interactive: true, includeExecFallback: true }) !== undefined
  );
}

type ExecProbe = (target: string, searchPath: string | null | undefined) => boolean | undefined;
type ExecLookup = (call: ShellCall, ...args: Parameters<ExecProbe>) => ReturnType<ExecProbe>;
type AgyLaunch = { home: string | null | undefined; executable: string | null | undefined };

/** Returns undefined without agy. Its home is the assignment, undefined to inherit, or null if uncertain. */
export function agyCommand(
  command: string,
  shell = 'bash',
  variable: 'HOME' | 'USERPROFILE' = 'HOME',
  canExec?: ExecProbe,
): (AgyLaunch & { searchPath?: string | null }) | undefined {
  const outcomes = new Map<string, boolean | undefined>();
  const site = (call: ShellCall) => call.stop + ':' + call.command;
  const path = scanAgy(command, shell, 'PATH', {
    interactive: true,
    lookup:
      canExec &&
      ((call, target, searchPath) => {
        const key = site(call);
        const result = canExec(target, searchPath);
        outcomes.set(key, outcomes.has(key) && outcomes.get(key) !== result ? undefined : result);
        return result;
      }),
  });
  const profile = {
    interactive: true,
    lookup: canExec && ((call: ShellCall) => outcomes.get(site(call))),
  };
  const launch = scanAgy(command, shell, variable, profile);
  if (!launch || launch.home === null) return launch;
  if (
    variable === 'USERPROFILE' &&
    launch.home?.startsWith('~') &&
    scanAgy(command, shell, 'HOME', profile)?.home !== undefined
  )
    return { ...launch, home: null };
  return { ...launch, searchPath: path ? path.home : null };
}

function scanAgy(
  command: string,
  shell: string,
  variable: 'HOME' | 'USERPROFILE' | 'PATH',
  {
    singleInput,
    unknownHome,
    interactive = false,
    lookup,
    inheritedPath,
    includeExecFallback = false,
  }: {
    singleInput?: boolean;
    unknownHome?: boolean;
    interactive?: boolean;
    lookup?: ExecLookup;
    inheritedPath?: string | null;
    includeExecFallback?: boolean;
  } = {},
): AgyLaunch | undefined {
  const unsetPath = Symbol('unset PATH');
  const mayCloseDescriptor = /[<>]&\s*\d*-/.test(command);
  type Home = AgyLaunch['home'] | typeof unsetPath;
  type Binding = ShellGroup | 'external';
  type Alias = { value: string; global: boolean };
  type Aliases = Map<string, { choices: Alias[]; conditional: boolean }>;
  type Scope = {
    functions: Map<string, Binding[]>;
    aliases: Aliases;
    expandAliases?: boolean | null;
    lastpipe: boolean | null;
    jobControlOff?: boolean;
    traps: Set<string>;
    interactive?: boolean;
    subshell?: boolean;
    execfail?: boolean;
    errexit?: boolean;
    home: Home;
    attributed?: boolean;
    integerScopes: Map<string, boolean>[];
    arithmeticRefs: Set<string>;
    nameRefs: Set<string>;
    referrers: Map<string, readonly string[]>;
    associative: Set<string>;
    inFunction?: boolean;
    returned?: 'possibly' | 'always' | 'failed';
    posix?: boolean | null;
    saved?: Home;
    parent?: Scope;
  };
  const target =
    shell === 'bash'
      ? '(?:\\b' + variable + '\\b|\\$(?:\\w+|\\{\\w+\\}))'
      : '\\b' + variable + '\\b';
  const arithmeticWrite = new RegExp(
    `${target}(?:\\[[^\\]]+\\])?\\s*(?:(?:[+*/%&|^-]|<<|>>)?=(?!=)|[+][+]|--)|(?:[+][+]|--)\\s*${target}`,
  );
  const writesInArithmetic = (scope: Scope, expression: string) =>
    arithmeticWrite.test(expression) ||
    ((scope.arithmeticRefs.size > 0 || scope.nameRefs.size > 0) &&
      expression
        .match(/[a-zA-Z_]\w*/g)
        ?.some((key) => scope.arithmeticRefs.has(key) || scope.nameRefs.has(key)));
  const indexWrites = (scope: Scope, word: string) => {
    const index = /^([a-zA-Z_]\w*)\[([^\]]+)\]/.exec(word);
    return (
      shell === 'bash' &&
      !!index &&
      !scope.associative.has(index[1]!) &&
      !!writesInArithmetic(scope, index[2]!)
    );
  };
  const integerTarget = (scope: Scope, word: string) => {
    const names = new Set([word.split('[', 1)[0]!]);
    for (const name of names) {
      if (scope.integerScopes.findLast((frame) => frame.has(name))?.get(name)) return true;
      for (const [target, refs] of scope.referrers) {
        if (refs.includes(name)) names.add(target);
      }
    }
    return false;
  };
  const bashAssignments = (
    scope: Scope,
    { words, spans, command }: ShellCall,
    conditional: boolean,
    programIndex?: number,
  ) => {
    const program = programIndex === undefined ? undefined : words[programIndex];
    const declaration = program === 'declare' || program === 'local' || program === 'typeset';
    let reference = false;
    let integer: boolean | undefined;
    let inherit = false;
    let global = false;
    let associative = false;
    let i = 0;
    if (programIndex !== undefined) {
      i = programIndex + 1;
      while (/^[-+][a-zA-Z]+$/.test(words[i] ?? '')) {
        const flags = words[i++]!;
        if (declaration && flags.includes('n')) reference = flags.startsWith('-');
        if (declaration && flags.includes('i')) integer = flags.startsWith('-');
        if (declaration && flags.includes('g')) global = flags.startsWith('-');
        if (declaration && flags.includes('I')) inherit = flags.startsWith('-');
        if (declaration && flags.includes('A')) associative = flags.startsWith('-');
      }
      if (words[i] === '--') i++;
    }
    for (; i < words.length; i++) {
      const word = words[i]!;
      if ((!program || declaration || program === 'unset') && indexWrites(scope, word))
        scope.home = null;
      const equals = word.indexOf('=');
      const key = equals < 0 ? word : word.slice(0, equals);
      const value = word.slice(equals + 1);
      const name = assignmentUpdate.exec(word)?.[1] ?? key;
      const frames = scope.integerScopes;
      const visible = frames.findLast((frame) => frame.has(name)) ?? frames[0]!;
      const binding = global ? frames[0]! : declaration ? frames.at(-1)! : visible;
      const wasInteger = !!visible.get(name);
      if (declaration && !binding.has(name))
        binding.set(name, (inherit || conditional) && wasInteger);
      if (integer) binding.set(name, true);
      else if (!conditional && (integer === false || (program === 'unset' && name === key)))
        binding.set(name, false);
      if (wasInteger !== !!binding.get(name)) visited.clear();
      if (associative && !conditional) scope.associative.add(key);
      if (program === 'unset') scope.associative.delete(key);
      if (
        value.startsWith('(') &&
        (declaration || command.startsWith(key + '=(', spans[i]!.start)) &&
        !scope.associative.has(key.replace(/\+$/, ''))
      ) {
        for (const item of value.matchAll(/"(?:[^"\\]|\\.)*"|'[^']*'|(?:\(|\s)\[([^\]]+)\]\+?=/g))
          if (item[1] && writesInArithmetic(scope, item[1])) scope.home = null;
      }
      if (reference) {
        const target =
          equals < 0 || mayAssign(value, variable) ? variable : value.split('[', 1)[0]!;
        for (
          let frame: Scope | undefined = scope;
          frame;
          frame = global ? frame.parent : undefined
        ) {
          const names = frame.referrers.get(target) ?? [];
          if (names.includes(key)) continue;
          frame.referrers.set(target, [...names, key]);
          visited.clear();
          if (target !== variable && !frame.nameRefs.has(target)) continue;
          const pending = new Set([key]);
          for (const ref of pending) {
            if (frame.nameRefs.has(ref)) continue;
            frame.nameRefs.add(ref);
            for (const next of frame.referrers.get(ref) ?? []) pending.add(next);
          }
        }
        continue;
      }
      if (scope.nameRefs.has(name) || /[$`]/.test(key)) scope.home = null;
      if (equals < 0) continue;
      if (writesInArithmetic(scope, value)) {
        scope.arithmeticRefs.add(key);
        if (binding.get(name)) scope.home = null;
      } else if (!conditional) scope.arithmeticRefs.delete(key);
    }
  };
  const fork = (scope: Scope, background = false): Scope => ({
    interactive: !background && scope.interactive,
    subshell: true,
    home: scope.home,
    integerScopes: scope.integerScopes.map((frame) => new Map(frame)),
    arithmeticRefs: new Set(scope.arithmeticRefs),
    nameRefs: new Set(scope.nameRefs),
    referrers: new Map(scope.referrers),
    associative: new Set(scope.associative),
    attributed: scope.attributed,
    inFunction: scope.inFunction,
    posix: scope.posix,
    functions: new Map(scope.functions),
    aliases: new Map(scope.aliases),
    expandAliases: scope.expandAliases,
    lastpipe: scope.lastpipe,
    jobControlOff: scope.jobControlOff,
    traps: new Set(scope.traps),
    execfail: scope.execfail,
    errexit: scope.errexit,
  });
  const active = new Set<ShellGroup>();
  let statusTested = false;
  const visited = new Map<ShellGroup, Map<string, Map<Home, Home>>>();
  let launch: AgyLaunch | undefined;
  let missingLaunch: AgyLaunch | undefined;
  const parse = (source: string) => compoundCommands(source, shell);
  const expanding = new Set<string>();
  let expansions = 0;
  let evalDepth = 0;
  const definitionAliases = new Map<ShellGroup, Aliases>();
  const visibleAliases = (scope: Scope): Aliases => {
    if (scope.expandAliases === false) return new Map();
    const aliases = new Map(scope.aliases);
    if (scope.expandAliases === null)
      for (const [name, alias] of aliases) aliases.set(name, { ...alias, conditional: true });
    return aliases;
  };
  const stopShell = (scope: Scope, result: 'always' | 'failed' = 'always') => {
    for (let frame: Scope | undefined = scope; frame; frame = frame.parent) frame.returned = result;
  };
  const entersLoop = (group: ShellGroup, scope: Scope, aliases: Aliases) => {
    const header = group.calls[0];
    if (!header || header.redirects.length) return false;
    const [name, , keyword, ...values] = header.words;
    if (name === 'for' && keyword === 'in')
      return values.some((word, i) => {
        if (/^[\w./-]+$/.test(word)) return true;
        const { start, end, pattern } = header.spans[i + 3]!;
        const raw = header.command.slice(start, end);
        if (pattern) return false;
        if (/^'[^']*'$/.test(raw)) return true;
        if (shell !== 'bash') return false;
        if (!/[$`]/.test(word)) return true;
        return /^"[^"@]*"/.test(raw);
      });
    if (!header.loopTest || group.bodyStart !== 1) return false;
    return literalCondition(header, scope, aliases) === (header.loopTest === 'while');
  };
  const literalCondition = (call: ShellCall, scope: Scope, aliases: Aliases) => {
    const name = call.words[0];
    if (
      !name ||
      call.words.length !== 1 ||
      call.pipeline ||
      call.redirects.length ||
      scope.traps.has('DEBUG') ||
      scope.functions.has(name) ||
      aliases.has(name)
    )
      return;
    if (name === 'true' || name === ':') return !call.negated;
    if (name === 'false') return !!call.negated;
  };
  const visitList = (
    calls: ShellCall[],
    scope: Scope,
    conditionalCall = false,
    initial?: Aliases,
    loop: boolean | ShellGroup = false,
    inBranch = false,
  ): boolean | number | 'exit' | 'return' | undefined => {
    let aliases = initial ?? visibleAliases(scope);
    let status: boolean | undefined;
    const header = typeof loop === 'object' ? calls[0] : undefined;
    if (header?.words[0] === 'for' && header.words[2] === 'in' && header.words.length === 3) return;
    for (let i = 0; i < calls.length;) {
      if (
        header?.loopTest &&
        typeof loop === 'object' &&
        i === loop.bodyStart &&
        status !== undefined &&
        status !== (header.loopTest === 'while')
      )
        return;
      if (!initial && i && calls[i - 1]!.separator === '\n') aliases = visibleAliases(scope);
      const first = i;
      let end = i;
      while (
        end + 1 < calls.length &&
        ['&&', '||', '|', '|&'].includes(calls[end]!.separator ?? '')
      )
        end++;
      const background = calls[end]!.separator === '&';
      const job = background ? fork(scope, true) : scope;
      if (background) visited.clear();
      let conditionalPipeline = false;
      let pipelineEnd = first - 1;
      let pipelineTest = false;
      for (; i <= end; i++) {
        if (scope === root) visited.clear();
        let call = calls[i]!;
        const operator = i === first ? undefined : calls[i - 1]!.separator;
        const runOn = operator === '&&' ? true : operator === '||' ? false : undefined;
        const reached = i === first || (runOn !== undefined && status === runOn);
        if (i !== first && reached && !calls[first]!.conditional)
          call = { ...call, conditional: false };
        const test = literalCondition(call, job, aliases);
        const guarded = conditionalCall || conditionalPipeline || job.returned === 'possibly';
        const direct = !!loop && reached && !background;
        if (i > pipelineEnd) {
          pipelineEnd = i;
          while (pipelineEnd < end && ['|', '|&'].includes(calls[pipelineEnd]!.separator ?? ''))
            pipelineEnd++;
          const separator = calls[pipelineEnd]!.separator;
          pipelineTest =
            call.negated || !!call.condition || separator === '&&' || separator === '||';
        }
        const outerTest = statusTested;
        statusTested ||= pipelineTest;
        const control = visit(call, job, guarded, aliases, direct);
        statusTested = outerTest;
        if (typeof control === 'number') return control;
        if (
          inBranch &&
          (control === 'exit' || control === 'return') &&
          reached &&
          !background &&
          !call.pipeline
        )
          return control;
        if (job.returned === 'always' || job.returned === 'failed') {
          if (!background) return;
          i = end + 1;
          break;
        }
        status = control === 'failed-exec' ? call.negated : test;
        if (!reached && status === runOn) status = undefined;
        if (
          status !== undefined &&
          (shell === 'bash' || bourneShells.has(shell) || control === 'failed-exec')
        ) {
          const skip = status ? '||' : '&&';
          while (i < end && [skip, '|', '|&'].includes(calls[i]!.separator ?? '')) i++;
        }
        conditionalPipeline =
          job.lastpipe !== false &&
          (call.separator === '|' || call.separator === '|&') &&
          (conditionalPipeline || !!call.conditional);
      }
      if (background) {
        visited.clear();
        status = undefined;
      }
    }
    return status;
  };
  const visit = (
    parsed: ShellCall,
    scope: Scope,
    conditionalCall: boolean,
    aliases: Aliases,
    directLoopStep = false,
  ): number | 'failed-exec' | 'exit' | 'return' | undefined => {
    const { words, group, command } = parsed;
    if (parsed.pipeline) {
      visited.clear();
      const final = parsed.separator !== '|' && parsed.separator !== '|&';
      const possible = final && scope.lastpipe !== false;
      const runInCaller =
        final && scope.lastpipe && scope.jobControlOff && !conditionalCall && !parsed.conditional;
      const stage = runInCaller ? scope : fork(scope);
      visit({ ...parsed, pipeline: false }, stage, conditionalCall, aliases);
      if (possible && stage.home !== scope.home) scope.home = null;
      visited.clear();
      return;
    }
    const targets = (check: (key: string) => boolean) =>
      check(variable) || (scope.nameRefs.size > 0 && [...scope.nameRefs].some(check));
    if (targets((key) => loopBinds(command, parsed, key))) scope.home = null;
    const uncertainRedirect =
      parsed.mayFailRedirect ||
      (parsed.redirects.length > 0 && (includeExecFallback || mayCloseDescriptor));
    if (group && !group.name && !group.subshell) {
      const loop = group.end === 'done';
      const loopStep = directLoopStep && group.end === '}';
      const previous = scope.home;
      const guarded = conditionalCall || uncertainRedirect;
      let levels: ReturnType<typeof visitList>;
      if (group.arms) {
        const first = group.calls.slice(0, group.arms[0]!.start);
        let condition = visitList(first, scope, guarded, aliases);
        let matched = false;
        let earlierPossible = false;
        let stops = true;
        let exits = true;
        for (const [i, branch] of group.arms.entries()) {
          const calls = group.calls.slice(branch.start, group.arms[i + 1]?.start);
          if (branch.kind === 'elif') {
            condition = visitList(calls, scope, guarded, aliases);
            continue;
          }
          if (branch.kind === 'then' && condition === false) continue;
          matched = branch.kind === 'else' || (branch.kind === 'then' && condition === true);
          const stop = visitList(calls, scope, guarded, aliases, directLoopStep, true);
          if (matched && !earlierPossible && !guarded && typeof stop === 'number') return stop;
          stops &&= stop === 'exit' || stop === 'return';
          exits &&= stop === 'exit';
          if (matched) break;
          earlierPossible = true;
        }
        if (matched && stops && !guarded && !group.conditional) {
          if (exits) stopShell(scope);
          else scope.returned = 'always';
        }
      } else {
        levels = visitList(group.calls, scope, guarded, aliases, loop ? group : loopStep);
      }
      if (uncertainRedirect) {
        if (scope.home !== previous) scope.home = null;
        if (scope.returned) scope.returned = 'possibly';
        return;
      }
      if (loopStep && typeof levels === 'number') return levels;
      if (
        directLoopStep &&
        loop &&
        typeof levels === 'number' &&
        levels > 1 &&
        entersLoop(group, scope, aliases)
      )
        return levels - 1;
      return;
    }
    const define = (name: string, body: Binding, uncertain = false) => {
      const previous =
        conditionalCall || parsed.conditional || uncertain
          ? (scope.functions.get(name) ?? ['external'])
          : [];
      if (previous.includes(body)) return;
      scope.functions.set(name, [...previous, body]);
      visited.clear();
    };
    if (group?.name) {
      group.mayFailRedirect = uncertainRedirect;
      definitionAliases.set(group, aliases);
      define(group.name, group);
      return;
    }
    conditionalCall ||= uncertainRedirect;
    if (
      scope.traps.size ||
      parsed.arithmetic.some((expression) => writesInArithmetic(scope, expression)) ||
      parsed.subscripts.some((word) => indexWrites(scope, word))
    )
      scope.home = null;
    for (const write of parsed.parameterWrites) {
      if (scope.nameRefs.has(write.name)) scope.home = null;
      if (write.name !== variable || (scope.home && scope.home !== unsetPath)) continue;
      if (scope.home === '' && !write.ifEmpty) continue;
      scope.home =
        variable === 'PATH' &&
        (scope.home === unsetPath || scope.home === '') &&
        !conditionalCall &&
        !parsed.conditional
          ? write.literal
          : null;
    }
    const value = (i: number, key = variable, base?: AgyLaunch['home']) => {
      const home = assignedHome(command, parsed.spans[i]!, words[i]!, key);
      if (!home?.startsWith('~')) return home;
      if (base === undefined) return scope.home === undefined ? home : null;
      if (base === null || (shell !== 'bash' && !bourneShells.has(shell))) return null;
      return base + home.slice(1);
    };
    let index = 0;
    let assigned: AgyLaunch['home'];
    let tildeBase: AgyLaunch['home'];
    while (index < words.length) {
      const word = words[index]!;
      const match = bashOrZsh(shell) ? assignmentUpdate.exec(word) : null;
      const update = match?.[1];
      if (!update && !assignment.test(word)) break;
      if (update === variable || scope.nameRefs.has(update || word.slice(0, word.indexOf('='))))
        assigned = null;
      if (update === 'HOME') tildeBase = null;
      if (word.startsWith(variable + '='))
        assigned = scope.attributed ? null : value(index, variable, tildeBase);
      if (word.startsWith('HOME='))
        tildeBase = variable === 'HOME' ? assigned : value(index, 'HOME', tildeBase);
      index++;
    }
    const prefixEnd = index;
    let allowAlias = true;
    if (shell === 'zsh')
      while (zshPrefixes.has(words[index] ?? '')) {
        if (words[index] === 'noglob') allowAlias = false;
        index++;
      }
    const name = words[index];
    const span = aliases.size
      ? parsed.spans.find(({ start, end }, i) => {
          const key = command.slice(start, end);
          const binding = aliases.get(key);
          const argument = parsed.aliasArguments?.get(start);
          if (argument) return binding && !argument.has(key);
          return (
            binding &&
            !expanding.has(key) &&
            ((allowAlias && i === index) || binding.choices.some((choice) => choice.global))
          );
        })
      : undefined;
    const key = span && command.slice(span.start, span.end);
    const alias = key && aliases.get(key);
    let unbound = false;
    if (span && key && alias) {
      const previous = scope.home;
      const argument = parsed.aliasArguments?.get(span.start);
      unbound = alias.conditional;
      const guarded =
        conditionalCall || !!parsed.conditional || unbound || alias.choices.length > 1;
      let control: ReturnType<typeof visit>;
      for (const { value, global } of alias.choices) {
        if (!global && !argument && (!allowAlias || span !== parsed.spans[index])) {
          unbound = true;
          continue;
        }
        if (++expansions > 64) {
          scope.home = null;
          break;
        }
        const prefix = command.slice(parsed.spans[0]!.start, span.start);
        const args = command.slice(span.end, parsed.end);
        const previousLaunch = launch;
        const replacement = prefix + value;
        const calls = parse(replacement + args);
        const expandNext = shell === 'bash' && /[ \t]$/.test(value);
        if (parsed.aliasArguments || expandNext) {
          const positions = new Map<number, Set<string>>();
          for (const [start, seen] of parsed.aliasArguments ?? []) {
            if (start > span.end) positions.set(replacement.length + start - span.end, seen);
          }
          if (argument)
            positions.set(
              prefix.length + /^[ \t]*/.exec(value)![0].length,
              new Set([...argument, key]),
            );
          if (expandNext)
            positions.set(replacement.length + /^[ \t]*/.exec(args)![0].length, new Set());
          for (const call of calls) call.aliasArguments = positions;
        }
        if (!argument) expanding.add(key);
        if (calls.length === 1 && calls[0]!.separator !== '&')
          control = visit(calls[0]!, scope, guarded, aliases, directLoopStep && !guarded);
        else visitList(calls, scope, guarded, aliases);
        if (!argument) expanding.delete(key);
        if (scope.home !== previous) scope.home = null;
        const originalHome = assigned === undefined ? previous : assigned;
        if (
          launch &&
          launch !== previousLaunch &&
          (alias.conditional ||
            (shell === 'bash' && name === 'agy' && launch.home !== originalHome))
        )
          launch.home = null;
      }
      if (!unbound && expansions <= 64) return alias.choices.length === 1 ? control : undefined;
    }
    const bodies = group ? [group] : name && scope.functions.get(name);
    if (bodies) {
      const start = assigned === undefined ? scope.home : assigned;
      for (const body of bodies) {
        if (body === 'external' || active.has(body)) continue;
        const guarded =
          conditionalCall || !!parsed.conditional || bodies.length > 1 || !!body.mayFailRedirect;
        const context = `${statusTested}:${guarded}`;
        const contexts = visited.get(body) ?? new Map<string, Map<Home, Home>>();
        const homes = contexts.get(context) ?? new Map<Home, Home>();
        let restored = homes.get(start);
        if (assigned !== undefined || !homes.has(start)) {
          visited.set(body, contexts);
          contexts.set(context, homes);
          active.add(body);
          const child: Scope = {
            home: start,
            integerScopes: body.subshell
              ? scope.integerScopes.map((frame) => new Map(frame))
              : [...scope.integerScopes, new Map()],
            arithmeticRefs: body.subshell ? new Set(scope.arithmeticRefs) : scope.arithmeticRefs,
            nameRefs: new Set(scope.nameRefs),
            referrers: new Map(scope.referrers),
            associative: new Set(scope.associative),
            inFunction: !!body.name || scope.inFunction,
            posix: scope.posix,
            attributed: scope.attributed,
            functions: body.subshell ? new Map(scope.functions) : scope.functions,
            aliases: body.subshell ? new Map(scope.aliases) : scope.aliases,
            expandAliases: scope.expandAliases,
            lastpipe: scope.lastpipe,
            jobControlOff: scope.jobControlOff,
            traps: new Set(scope.traps),
            interactive: scope.interactive,
            subshell: body.subshell || scope.subshell,
            execfail: scope.execfail,
            errexit: scope.errexit,
          };
          if (!body.subshell) child.parent = scope;
          if (assigned !== undefined) child.saved = scope.home;
          visitList(body.calls, child, guarded, definitionAliases.get(body) ?? aliases);
          active.delete(body);
          if (body.subshell) {
            visited.clear();
            if (
              child.returned === 'failed' &&
              scope.errexit &&
              !statusTested &&
              !parsed.conditional &&
              !conditionalCall
            )
              stopShell(scope, 'failed');
          } else {
            scope.expandAliases = child.expandAliases;
            scope.lastpipe = child.lastpipe;
            scope.jobControlOff = child.jobControlOff;
            scope.execfail = child.execfail;
            scope.errexit = child.errexit;
            for (const trap of child.traps) scope.traps.add(trap);
            if (scope.posix !== child.posix) {
              scope.posix = child.posix;
              visited.clear();
            }
            if (!('saved' in child) && child.attributed) scope.attributed = true;
          }
          restored = 'saved' in child ? child.saved : child.home;
          if (assigned === undefined && child.returned !== 'failed') homes.set(start, restored);
        }
        if (!body.subshell && scope.home !== restored)
          scope.home = bodies.length === 1 ? restored : null;
      }
      if (!bodies.includes('external')) return;
    }
    if (shell === 'zsh' || shell === 'fish') {
      while (words[index] === 'builtin') index++;
    } else {
      while (words[index] === 'command' || (shell === 'bash' && words[index] === 'builtin')) {
        if (words[index++] === 'command') {
          while (/^-p+$/.test(words[index] ?? '')) index++;
        }
        if (words[index] === '--') index++;
      }
    }
    const program = words[index];
    if (program === undefined) {
      if (shell === 'bash') bashAssignments(scope, parsed, conditionalCall || !!parsed.conditional);
      if (assigned !== undefined)
        scope.home =
          variable === 'PATH' && !parsed.conditional && !conditionalCall ? assigned : null;
      return;
    }
    const korn = kornShells.has(shell);
    const special = name === program && specialBuiltins.has(program);
    const persistent =
      (special && (posixShells.has(shell) || scope.posix === true)) ||
      (korn && ['typeset', 'export', 'readonly'].includes(program)) ||
      (shell === 'zsh' && program === 'exec' && !parsed.redirects.length);
    if (assigned !== undefined && special && scope.posix === null) scope.home = null;
    if (assigned !== undefined && persistent)
      scope.home =
        conditionalCall || parsed.conditional || (variable !== 'PATH' && scope.home === null)
          ? null
          : assigned;
    const unconditionalHere =
      !parsed.conditional && !bodies && !uncertainRedirect && !scope.traps.has('DEBUG');
    const unconditional = unconditionalHere && !conditionalCall;
    if (
      scope.errexit &&
      !statusTested &&
      unconditionalHere &&
      (!conditionalCall || (scope.inFunction && !evalDepth && !expanding.size)) &&
      !unbound &&
      (program === 'false' ||
        (program === 'return' &&
          scope.inFunction &&
          words.length === index + 2 &&
          integerLiteral.test(words[index + 1]!) &&
          Number(words[index + 1]) % 256 !== 0))
    ) {
      if (conditionalCall) scope.returned = 'failed';
      else stopShell(scope, 'failed');
      return;
    }
    const exits =
      program === 'exit' &&
      (words.length === index + 1 ||
        (words.length === index + 2 && integerLiteral.test(words[index + 1]!)));
    if (
      directLoopStep &&
      !unbound &&
      (program === 'break' || program === 'continue') &&
      !bodies &&
      !parsed.redirects.length &&
      !scope.traps.has('DEBUG') &&
      (words.length === index + 1 ||
        (words.length === index + 2 && /^[1-9]\d*$/.test(words[index + 1]!)))
    )
      return Number(words[index + 1] ?? 1);
    const target =
      program === 'exec' &&
      (blockShells.has(shell) || shell === 'zsh') &&
      execTarget(parsed, index + 1);
    const canContinue = !scope.subshell && (scope.interactive || scope.execfail);
    const inheritedPath = scope.home === unsetPath ? '' : scope.home;
    const runnable =
      target && canContinue && !includeExecFallback
        ? lookup?.(parsed, target, assigned === undefined ? inheritedPath : assigned)
        : undefined;
    const replacesShell =
      target &&
      !includeExecFallback &&
      (!canContinue || (runnable ?? (!lookup && isAgyExecutableName(target))));
    const failedExec =
      target && unconditional && !unbound && !includeExecFallback && !replacesShell
        ? 'failed-exec'
        : undefined;
    if (unconditional && (exits || replacesShell)) {
      stopShell(scope);
      if (exits) return;
    }
    const branchEnd = !bodies && !uncertainRedirect && !scope.traps.has('DEBUG') && !unbound;
    if (exits && branchEnd) return 'exit';
    if (program === 'return' && scope.inFunction) {
      const conditionalExpansion = conditionalCall && (evalDepth > 0 || expanding.size > 0);
      scope.returned = unconditionalHere && !conditionalExpansion ? 'always' : 'possibly';
      return branchEnd ? 'return' : undefined;
    }
    const previousMode = scope.posix;
    const option = words[index + 1];
    if (shell === 'bash' && program === 'trap') {
      const action = index + (option === '--' ? 2 : 1);
      const handler = words[action];
      if (handler === '-p' || handler === '-l') return;
      for (const signal of words.slice(action + 1)) {
        if (!['DEBUG', 'ERR', 'RETURN'].includes(signal)) continue;
        if (handler && handler !== '-') scope.traps.add(signal);
        else if (!conditionalCall && !parsed.conditional) scope.traps.delete(signal);
        visited.clear();
      }
      return;
    }
    if (
      shell === 'bash' &&
      program === 'set' &&
      (option === '-o' || option === '+o') &&
      words[index + 2] === 'posix'
    )
      scope.posix = conditionalCall || parsed.conditional ? null : option === '-o';
    if (shell === 'zsh' && program === 'emulate' && option)
      scope.posix =
        conditionalCall || parsed.conditional ? null : option === 'sh' || option === 'ksh';
    if (
      shell === 'zsh' &&
      (program === 'setopt' || program === 'unsetopt') &&
      words.slice(index + 1).some((flag) => /^posix_?builtins$/i.test(flag))
    )
      scope.posix = conditionalCall || parsed.conditional ? null : program === 'setopt';
    if (previousMode !== scope.posix) visited.clear();
    if (shell === 'bash' && program === 'set') {
      let noexec = false;
      for (let i = index + 1; /^[-+][a-zA-Z]+$/.test(words[i] ?? ''); i++) {
        const flags = words[i]!;
        const setting = flags.includes('o') ? words[++i] : undefined;
        if (setting === 'errexit' || flags.includes('e')) {
          scope.errexit = unconditional && flags.startsWith('-');
          visited.clear();
        }
        if (setting === 'noexec' || flags.includes('n')) noexec = flags.startsWith('-');
        if (setting === 'monitor' || flags.includes('m')) {
          scope.jobControlOff = !conditionalCall && !parsed.conditional && flags.startsWith('+');
          visited.clear();
        }
      }
      if (noexec && unconditional && !scope.interactive) {
        stopShell(scope);
        return;
      }
    }
    if (shell === 'bash' && program === 'shopt' && (option === '-u' || option === '-s')) {
      const options = words.slice(index + 2);
      const conditional = conditionalCall || parsed.conditional;
      if (options.includes('execfail') && (!conditional || option === '-s'))
        scope.execfail = option === '-s';
      if (options.includes('expand_aliases'))
        scope.expandAliases = conditional ? null : option === '-s';
      if (options.includes('lastpipe')) {
        const enabled = option === '-s';
        scope.lastpipe = conditional && scope.lastpipe !== enabled ? null : enabled;
      }
      visited.clear();
      return;
    }
    if (
      shell === 'zsh' &&
      (program === 'setopt' ||
        program === 'unsetopt' ||
        (program === 'set' && (option === '-o' || option === '+o')))
    ) {
      for (const flag of words.slice(index + 1)) {
        if (!/^(no_?)?aliases$/i.test(flag)) continue;
        const enabled = program === 'setopt' || (program === 'set' && option === '-o');
        scope.expandAliases =
          conditionalCall || parsed.conditional ? null : enabled !== /^no/i.test(flag);
        visited.clear();
      }
    }
    if (
      (bashOrZsh(shell) || bourneShells.has(shell)) &&
      (program === 'alias' || program === 'unalias')
    ) {
      const conditional = conditionalCall || !!parsed.conditional;
      const global = shell === 'zsh' && option === '-g';
      if (shell === 'zsh' && option === '-s') return;
      for (const word of words.slice(index + 1)) {
        if (program === 'unalias') {
          for (const key of word === '-a' ? scope.aliases.keys() : [word]) {
            const binding = scope.aliases.get(key);
            if (conditional && binding) scope.aliases.set(key, { ...binding, conditional });
            else scope.aliases.delete(key);
          }
        } else {
          const equals = word.indexOf('=');
          if (equals > 0) {
            const key = word.slice(0, equals);
            const previous = conditional ? scope.aliases.get(key) : undefined;
            const value = word.slice(equals + 1);
            const choices = previous?.choices ?? [];
            if (choices.some((choice) => choice.value === value && choice.global === global))
              continue;
            scope.aliases.set(key, {
              choices: [...choices, { value, global }],
              conditional: previous?.conditional ?? conditional,
            });
          }
        }
      }
      visited.clear();
      return;
    }
    if (program === 'source' || program === '.') {
      scope.home = null;
      return;
    }
    if (program === 'eval' && index + 1 < words.length) {
      const script = words.slice(index + 1).join(' ');
      const previous = scope.home;
      if (assigned !== undefined && !persistent) scope.home = assigned;
      if (evalDepth >= 8) scope.home = null;
      else {
        const dynamic = /[$`]/.test(script);
        if (dynamic) scope.home = null;
        evalDepth++;
        visitList(parse(script), scope, conditionalCall || parsed.conditional);
        evalDepth--;
        if (dynamic) scope.home = null;
      }
      if (assigned !== undefined && !persistent) scope.home = previous;
      return;
    }
    if (program === 'let' && shell === 'bash') {
      if (words.slice(index + 1).some((arg) => writesInArithmetic(scope, arg))) scope.home = null;
      return;
    }
    const assigns = (word: string, numeric: boolean) =>
      targets((key) => mayAssign(word, key)) ||
      indexWrites(scope, word) ||
      (shell === 'bash' && !numeric && integerTarget(scope, word));
    if (
      shell === 'bash' &&
      (program === 'test' || program === '[') &&
      words[index + 1] === '-v' &&
      indexWrites(scope, words[index + 2] ?? '')
    )
      scope.home = null;
    if (program === 'printf' && bashOrZsh(shell)) {
      if (printfAssigns(words, index + 1, shell, assigns)) scope.home = null;
      return;
    }
    if (program === 'getopts' && (blockShells.has(shell) || shell === 'zsh')) {
      const destination = words[index + (shell === 'bash' && option === '--' ? 3 : 2)];
      if (
        destination &&
        (assigns(destination, false) || assigns('OPTARG', false) || scope.nameRefs.has('OPTIND'))
      )
        scope.home = null;
      return;
    }
    if (shell === 'bash' && (program === 'mapfile' || program === 'readarray')) {
      let i = index + 1;
      while (words[i]?.startsWith('-')) {
        const flag = words[i++]!;
        if (flag === '--') break;
        if (/^-t*C/.test(flag)) scope.home = null;
        if (/^-t*[cCdnOsu]$/.test(flag)) i++;
      }
      if (assigns(words[i] ?? 'MAPFILE', false)) scope.home = null;
      return;
    }
    if (program === 'read') {
      if (readAssigns(parsed, index + 1, assigns)) scope.home = null;
      return;
    }
    const removal = functionRemoval(shell, words, index);
    if (removal) {
      for (const name of removal.names) define(name, 'external', removal.uncertain);
      if (!removal.uncertain) return;
    }
    if ((shell === 'csh' || shell === 'tcsh') && words[index + 1] === variable) {
      if (program === 'setenv') {
        const home = words[index + 2];
        scope.home =
          parsed.conditional || conditionalCall || home?.startsWith('~') ? null : (home ?? null);
      }
      if (program === 'unsetenv') scope.home = null;
    }
    const result = agentCommand(command, 'agy', parsed, variable, {
      prefixEnd,
      assigned,
      posix: scope.posix,
      unknownHome: scope.home === null,
      includeExecFallback,
      lookup,
      inheritedPath,
    });
    if (result.matches) {
      let home = result.home === undefined ? scope.home : result.home;
      if (home === unsetPath) home = '';
      if (result.home?.startsWith('~') && scope.home !== undefined) home = null;
      if (unbound || (scope.attributed && assigned !== undefined)) home = null;
      const executable = result.program === 'agy' ? undefined : result.program;
      if (runnable === false) {
        missingLaunch ??= { home, executable };
        return failedExec;
      }
      launch = {
        home: launch && launch.home !== home ? null : home,
        executable: launch && launch.executable !== executable ? null : executable,
      };
    } else if (
      ['export', 'unset', 'set', 'declare', 'typeset', 'local', 'readonly'].includes(program)
    ) {
      if (
        bashOrZsh(shell) &&
        words.slice(index + 1).some((word) => assignmentUpdate.exec(word)?.[1] === variable)
      ) {
        scope.home = null;
        return;
      }
      if (shell === 'bash' && program !== 'set')
        bashAssignments(scope, parsed, conditionalCall || !!parsed.conditional, index);
      const key = words.findLastIndex(
        (word, i) => i > index && (word === variable || word.startsWith(variable + '=')),
      );
      if (key < 0) return;
      if (
        scope.nameRefs.size &&
        words.slice(key + 1).some((word) => {
          const name = assignmentUpdate.exec(word)?.[1] ?? word.split('=', 1)[0]!;
          return scope.nameRefs.has(name);
        })
      ) {
        scope.home = null;
        return;
      }
      if (
        variable === 'PATH' &&
        program === 'unset' &&
        words[key] === variable &&
        (shell === 'bash' || bourneShells.has(shell)) &&
        words
          .slice(index + 1, key)
          .every((arg) => !arg.startsWith('-') || arg === '-v' || arg === '--')
      ) {
        scope.home = parsed.conditional || conditionalCall || scope.attributed ? null : unsetPath;
        return;
      }
      if (variable === 'PATH' && program === 'export' && words[key] !== variable) {
        scope.home = parsed.conditional || conditionalCall || scope.attributed ? null : value(key);
        return;
      }
      if (!['local', 'declare', 'typeset', 'readonly'].includes(program)) {
        scope.home = null;
        return;
      }
      if (program === 'local' && ((shell === 'bash' && !scope.inFunction) || korn)) return;
      if (bourneShells.has(shell) && (program === 'typeset' || program === 'declare')) {
        if (shell !== 'dash') scope.home = null;
        return;
      }
      let global = korn && program === 'typeset';
      let exported = false;
      let literal = true;
      let readOnly = program === 'readonly';
      for (let i = index + 1; i < key && /^[-+][a-zA-Z]+$/.test(words[i]!); i++) {
        const flags = words[i]!;
        if (!/^-[gxrt]+$/.test(flags)) literal = false;
        if (flags.includes('r')) readOnly = true;
        if (flags.includes('g')) global = true;
        if (flags.includes('x')) exported = true;
      }
      if (shell === 'zsh' && exported && program !== 'local') global = true;
      let shadow: Scope | undefined;
      if (global) {
        visited.clear();
        for (let frame: Scope | undefined = scope; frame; frame = frame.parent) {
          if ('saved' in frame) shadow = frame;
        }
      }
      const priorHome = shadow ? shadow.saved : scope.home;
      const repeated =
        readOnly && words.slice(index + 1, key).some((word) => word.startsWith(variable + '='));
      const uncertain =
        scope.attributed ||
        (variable !== 'PATH' && !exported && priorHome === null) ||
        (shell === 'zsh' &&
          (assigned !== undefined || (scope.inFunction && !exported && !global))) ||
        repeated ||
        uncertainRedirect ||
        !literal ||
        parsed.conditional ||
        ((global || program === 'readonly' || evalDepth > 0) && conditionalCall);
      if (readOnly || !literal) scope.attributed = true;
      const home = uncertain || words[key] === variable ? null : value(key);
      if (shadow) {
        shadow.saved = home;
        return;
      }
      if (!global && scope.parent && program !== 'readonly' && !('saved' in scope))
        scope.saved = scope.home;
      scope.home = home;
    }
    return replacesShell && branchEnd ? 'exit' : failedExec;
  };
  const root: Scope = {
    functions: new Map(),
    aliases: new Map(),
    traps: new Set(),
    integerScopes: [new Map()],
    arithmeticRefs: new Set(),
    nameRefs: new Set(),
    referrers: new Map(),
    associative: new Set(),
    interactive,
    home: unknownHome ? null : variable === 'PATH' ? inheritedPath : undefined,
    lastpipe: false,
  };
  visitList(parse(command), root, false, singleInput ? new Map() : undefined);
  return launch ?? missingLaunch;
}

/**
 * Adds the shell words `words`, which start with a space, to the arguments of the agent that
 * `command` starts: before a comment, another command or a `--` that follows them.
 */
export function addAgentArguments(command: string, words: string, shell = 'bash'): string {
  const codex = codexCommand(command, shell);
  const start = (codex.matches ? codex : claudeCommand(command, shell)).argumentsAt;
  const end = start === undefined ? command.length : shellWords(command, shell, start).end;
  if (!words || end === command.length) return command + words;
  const separator = /[ \t]/.test(command[end]!) ? '' : ' ';
  return `${command.slice(0, end)}${words}${separator}${command.slice(end)}`;
}

const ansiEscapes: Record<string, string> = {
  a: '\x07',
  b: '\b',
  e: '\x1b',
  E: '\x1b',
  ...envEscapes,
};

function ansiQuote(line: string, start: number) {
  let value = '';
  let i = start;
  while (i < line.length && line[i] !== "'") {
    const c = line[i++]!;
    if (c !== '\\' || i === line.length) {
      value += c;
      continue;
    }
    const escape = /^(?:x[\da-fA-F]{1,2}|u[\da-fA-F]{1,4}|U[\da-fA-F]{1,8}|[0-7]{1,3})/.exec(
      line.slice(i),
    )?.[0];
    if (escape) {
      const octal = /^[0-7]/.test(escape);
      const code = octal ? parseInt(escape, 8) & 255 : parseInt(escape.slice(1), 16);
      value += String.fromCodePoint(code <= 0x10ffff ? code : 0xfffd);
      i += escape.length;
    } else {
      const key = line[i++]!;
      value += ansiEscapes[key] ?? ('\\\'"?'.includes(key) ? key : '\\' + key);
    }
  }
  return { word: value.split('\0')[0]!, end: Math.min(i + 1, line.length) };
}

function startsRedirect(line: string, i: number, shell: string) {
  if (line[i] !== '<' && line[i] !== '>') return false;
  return shell !== 'bash' || line[i + 1] !== '(';
}

interface ParameterWrite {
  name: string;
  ifEmpty: boolean;
  literal: string | null;
}

function bashAssignmentTilde(line: string, start: number): boolean {
  while (line.startsWith('\\\n', start)) start += 2;
  if (line[start] !== '~') return false;
  for (let i = start + 1; i < line.length; i++) {
    const c = line[i]!;
    if (':/ \t\n;|&<>'.includes(c)) break;
    if (c === '\\' && line[i + 1] === '\n') i++;
    else if (/['"\\]/.test(c)) return false;
  }
  return true;
}

/** A shell word with outer quotes removed and nested expansions left unevaluated. */
function shellWord(
  line: string,
  start: number,
  shell: string,
  mode: 'simple' | 'command' | 'argument',
  arithmetic: string[],
  subscripts: string[],
  parameterWrites: ParameterWrite[],
) {
  const closers: string[] = [];
  let expansion: { arithmeticStart?: number; depth: number } | undefined;
  let word = '';
  let position: 'command' | 'argument' | 'inside' = 'command';
  let testStart = start;
  let numericTest = false;
  let pattern = false;
  let expands = false;
  let maySplit = false;
  let bashAssignment: boolean | undefined;
  let zshEquals = false;
  let braceDepth = 0;
  let i = start;
  if (mode === 'command' && bashOrZsh(shell) && /^\[\[(?=\s)/.test(line.slice(start))) {
    closers.push(']]');
    word = '[[';
    i += 2;
  }
  for (; i < line.length; i++) {
    const c = line[i]!;
    const close = closers.at(-1);
    if (c === '$' && close !== "'") {
      while (line.startsWith('\\\n', i + 1)) i += 2;
    }
    const next = line[i + 1];
    if (!close && (/[ \t\n;|&]/.test(c) || startsRedirect(line, i, shell))) break;
    if (!close) {
      if (c === '{' && shell !== 'dash') braceDepth++;
      if (c === '}' && braceDepth > 0) braceDepth--;
      if ('*?['.includes(c) || (braceDepth > 0 && (c === ',' || (c === '.' && next === '.')))) {
        expands = true;
        maySplit = true;
        if (shell === 'bash') pattern = true;
      }
      if ((c === '~' && i === start) || c === '(') expands = true;
      if (c === '=' && shell === 'zsh' && !word) zshEquals = true;
      if (
        !expands &&
        shell === 'bash' &&
        ((c === '=' && bashAssignment === undefined) || (c === ':' && bashAssignment))
      ) {
        bashAssignment ??= /^[A-Za-z_]\w*\+?$/.test(line.slice(start, i).replaceAll('\\\n', ''));
        expands = bashAssignment && bashAssignmentTilde(line, i + 1);
      }
    }
    if (close === '))' && c === ')') {
      if (next !== ')') return { word: '', end: start };
      arithmetic.push(line.slice(start + 2, i));
      return { word: word + '))', end: i + 2 };
    }
    if (close === ']]') {
      const end =
        c === ']' &&
        next === ']' &&
        /[\s)]/.test(line[i - 1]!) &&
        /^(?:[\s;&|)<>]|$)/.test(line.slice(i + 2));
      if (shell === 'bash') {
        if (c === '-' && /\s/.test(line[i - 1]!) && /^-(?:eq|ne|lt|le|gt|ge)\s/.test(line.slice(i)))
          numericTest = true;
        if (end || ((c === '&' || c === '|') && next === c)) {
          if (numericTest) arithmetic.push(line.slice(testStart, i));
          const test = /^(?:\[\[)?[\s!(]*-v\s+['"]?(\w+\[[^\]]+\])/.exec(line.slice(testStart, i));
          if (test) subscripts.push(test[1]!);
          testStart = i + 2;
          numericTest = false;
        }
      }
      if (end) return { word: word + ']]', end: i + 2 };
    }
    if (
      !close &&
      c === '[' &&
      shell === 'bash' &&
      mode !== 'simple' &&
      /^[a-zA-Z_]\w*$/.test(line.slice(start, i)) &&
      /^\[[^\]\n;]+\]\+?=/.test(line.slice(i))
    )
      closers.push(']');
    if (!close && mode !== 'simple' && (c === '(' || c === ')')) {
      if (bashOrZsh(shell) && i === start && c === '(' && next === '(') {
        closers.push('))');
        word += '((';
        i++;
        continue;
      }
      const array =
        bashOrZsh(shell) && c === '(' && /^[a-zA-Z_]\w*\+?=$/.test(line.slice(start, i));
      if (!array) break;
    }
    if (close === ')' || close === 'esac' || close === '`') {
      if (c === '#' && position !== 'inside') {
        const end = line.indexOf('\n', i);
        i = (end < 0 ? line.length : end) - 1;
        continue;
      }
      if (shell !== 'fish' && position === 'command') {
        if (/^case[ \t\n]/.test(line.slice(i))) closers.push('esac');
        else if (close === 'esac' && /^esac[ \t\n;|&)]/.test(line.slice(i))) closers.pop();
      }
      if (/[;|&\n(]/.test(c) || (c === ')' && close === 'esac')) position = 'command';
      else if (c === ' ' || c === '\t') {
        if (position === 'inside') position = 'argument';
      } else if (c === '<' || c === '>') position = 'argument';
      else if (c !== '\\' || next !== '\n') position = 'inside';
    }
    if (c === '$' && next === "'" && close !== "'" && close !== '"' && bashOrZsh(shell)) {
      const quoted = ansiQuote(line, i + 2);
      word += quoted.word;
      i = quoted.end - 1;
      continue;
    }
    if (bashOrZsh(shell) && close === '"' && c === '\\' && next === '!') {
      if (shell === 'zsh') expands = true;
      word += '\\!';
      i++;
      continue;
    }
    if (c === '\\' && next && close !== "'" && (close !== '"' || '\\"$`\n'.includes(next))) {
      if (next !== '\n') word += next;
      i++;
      continue;
    }
    if (shell === 'fish' && close === "'" && c === '\\' && (next === "'" || next === '\\')) {
      word += next;
      i++;
      continue;
    }
    if (c === close) {
      closers.pop();
      if (expansion && closers.length === expansion.depth) {
        if (expansion.arithmeticStart !== undefined)
          arithmetic.push(line.slice(expansion.arithmeticStart, c === ')' ? i - 1 : i));
        expansion = undefined;
      }
      position = 'inside';
      if (!closers.length && (c === '"' || c === "'")) continue;
    } else if (close !== "'") {
      if (
        (c === '$' &&
          next &&
          (/[-\w@*#?$!{[(]/.test(next) ||
            (!close && next === '"') ||
            (shell === 'zsh' && '=^~'.includes(next)))) ||
        (c === '`' && shell !== 'fish') ||
        (c === '!' &&
          next &&
          !/[ \t\r\n=]/.test(next) &&
          ((shell === 'bash' && !(close === '"' && next === '"')) ||
            (shell === 'zsh' && next !== '(')))
      ) {
        expands = true;
        if (!close && c === '$' && next && /[\w@*{(=]/.test(next))
          maySplit ||= next !== '(' || line[i + 2] !== '(';
        if (!close && c === '`') maySplit = true;
        if (
          c === '$' &&
          closers[0] === '"' &&
          (next === '@' ||
            (next === '{' &&
              /^(?:@|!?[A-Za-z_]\w*\[@\]|![A-Za-z_]\w*@)/.test(line.slice(i + 2)))) &&
          closers.every((end) => end === '"' || end === '}')
        )
          maySplit = true;
      }
      if (c === '$' && (next === '(' || next === '{' || (shell === 'bash' && next === '['))) {
        if (next === '{' && shell !== 'fish' && !expansion && !closers.includes('`')) {
          const write = /^([a-zA-Z_]\w*)(:?)=([^}]*)}/.exec(line.slice(i + 2));
          if (write) {
            const value = write[3]!;
            parameterWrites.push({
              name: write[1]!,
              ifEmpty: !!write[2],
              literal: /[$`\\'"~{}]/.test(value) || closers.includes('}') ? null : value,
            });
          }
        }
        if (!expansion && !closers.includes('`')) {
          if (next === '(') {
            expansion = { depth: closers.length };
            if (line[i + 2] === '(' && shell !== 'fish') expansion.arithmeticStart = i + 3;
          } else if (next === '[') {
            expansion = { depth: closers.length, arithmeticStart: i + 2 };
          } else if (shell === 'bash') {
            const parameter = /^[#!]?([a-zA-Z_]\w*(?:\[[^\]]*\])?)(?::(?![-+=?])([^}]*))?/.exec(
              line.slice(i + 2),
            );
            if (parameter?.[1]?.includes('[')) subscripts.push(parameter[1]);
            if (parameter?.[2]) arithmetic.push(parameter[2]);
          }
        }
        closers.push(next === '(' ? ')' : next === '[' ? ']' : '}');
        position = next === '(' ? 'command' : 'inside';
        word += c + next;
        i++;
        continue;
      }
      if (c === '`' && shell !== 'fish') {
        closers.push(c);
        position = 'command';
      } else if (close !== '"') {
        if (c === '"' || c === "'") {
          closers.push(c);
          if (!close) continue;
        } else if (c === '(') closers.push(')');
      }
    }
    word += c;
  }
  if (zshEquals && word.length > 1) expands = true;
  return { word, end: i, pattern, expands, maySplit };
}

/** Simple Bash commands with redirects and separators kept apart from arguments. Omit heredoc bodies first. */
export function bashCommands(command: string) {
  return Array.from(shellCommands(command, 'bash'), ({ parsed, separator }) => ({
    words: parsed.words,
    separator,
    redirects: parsed.redirects,
  }));
}

function compoundCommands(command: string, shell: string) {
  return Array.from(shellCommands(command, shell, 'compound'), ({ parsed }) => parsed);
}

/** Lists nested profile commands without lookups. Undefined for eval or unresolved functions. */
export function profileCommands(command: string) {
  const commands: { program: string; args: string[]; pipeline?: number }[] = [];
  let pipelineId = 0;
  const frame = (
    calls: ShellCall[],
    functions = new Map<string, ShellGroup | null>(),
    pipeline?: number,
  ) => ({
    pipeline,
    calls: calls.values(),
    functions,
  });
  const stack = [frame(compoundCommands(command, 'bash'))];
  let expansions = 0;
  while (stack.length) {
    const current = stack.at(-1)!;
    const { calls, functions } = current;
    const next = calls.next();
    if (next.done) {
      stack.pop();
      continue;
    }
    const parsed = next.value;
    const pipeline = current.pipeline ?? (parsed.pipeline ? ++pipelineId : undefined);
    current.pipeline = parsed.separator === '|' || parsed.separator === '|&' ? pipeline : undefined;
    if (parsed.group?.name) {
      if (!parsed.pipeline)
        functions.set(parsed.group.name, parsed.conditional ? null : parsed.group);
      continue;
    }
    const name = parsed.words.find((word) => !assignment.test(word));
    const body = name && functions.get(name);
    // Recursive calls and repeated nested calls can expand without a practical bound.
    if (body === null || (body && ++expansions > 64)) return;
    const group = parsed.group ?? body;
    if (group) {
      const isolated = group.subshell || parsed.pipeline;
      stack.push(frame(group.calls, isolated ? new Map(functions) : functions, pipeline));
      continue;
    }
    const first = parsed.spans[0];
    if (first && /^(?:\[\[\s|\(\()/.test(parsed.command.slice(first.start, first.end))) continue;
    const { profile } = agentCommand(parsed.command, null, parsed);
    if (!profile) continue;
    const { program, args } = profile;
    if (program === 'eval') return;
    if (functions.size && !parsed.pipeline && (program === 'unset' || program === 'functions')) {
      const removal = functionRemoval(parsed.shell, [program, ...args], 0);
      for (const key of removal?.names ?? []) {
        if (!functions.has(key)) continue;
        if (parsed.conditional || removal?.uncertain) functions.set(key, null);
        else functions.delete(key);
      }
    }
    const script = commandShells.has(program) && shellScript(program, args, 0)?.script;
    if (script) stack.push(frame(compoundCommands(script, program), undefined, pipeline));
    else commands.push(pipeline ? { ...profile, pipeline } : profile);
  }
  return commands;
}

interface Heredoc {
  delimiter: string;
  stripTabs: boolean;
}

type ShellCall = ReturnType<typeof shellWords> & {
  aliasArguments?: Map<number, Set<string>>;
  separator?: string;
  group?: ShellGroup;
  conditional?: boolean;
  pipeline?: boolean;
};
type GroupEnd = 'fi' | 'done' | 'esac' | '}' | 'end';
interface ShellGroup {
  name?: string;
  mayFailRedirect?: boolean;
  bodyStart?: number;
  arms?: { start: number; kind: 'then' | 'else' | 'elif' | 'case' }[];
  statusTested?: boolean;
  inCondition?: boolean;
  end?: GroupEnd;
  pipeline?: boolean;
  conditional?: boolean;
  calls: ShellCall[];
  subshell: boolean;
  depth: number;
}
const assignment = /^[A-Za-z_][A-Za-z0-9_]*=/;
const assignmentUpdate = /^([A-Za-z_]\w*)(?:\+|\[([^\]]+)\]\+?)=/;
const functionHeader =
  /^(?:function[ \t]+([\w.-]+)(?:[ \t]*\([ \t]*\))?|([\w.-]+)[ \t]*\([ \t]*\))\s*(?:#[^\n]*\n\s*)*([({])/;

function loopBinds(command: string, { words, spans, shell }: ShellCall, variable: string): boolean {
  const first = spans[0];
  if (!first || shell === 'csh' || shell === 'tcsh') return false;
  const keyword = command.slice(first.start, first.end);
  if (keyword === 'select' && (bashOrZsh(shell) || kornShells.has(shell)))
    return words[1] === variable;
  if (keyword !== 'for' && !(shell === 'zsh' && keyword === 'foreach')) return false;
  if (shell !== 'zsh') return words[1] === variable;
  for (let i = 1; i < words.length && words[i] !== 'in'; i++) {
    if (words[i] === variable) return true;
  }
  return false;
}

function mayAssign(name: string, variable: string): boolean {
  return name === variable || name.startsWith(variable + '[') || /[$`]/.test(name);
}

const integerLiteral = /^[+-]?\d+$/;

function printfAssigns(
  words: string[],
  index: number,
  shell: string,
  assigns: (word: string, numeric: boolean) => boolean,
): boolean {
  let target: string | undefined;
  while (index < words.length) {
    const option = words[index]!;
    if (option === '-v') target = words[++index];
    else if (shell === 'bash' && option.startsWith('-v')) target = option.slice(2);
    else break;
    index++;
  }
  if (words[index] === '--') index++;
  if (!target || index >= words.length) return false;
  const format = words[index]!;
  const numeric =
    integerLiteral.test(format) ||
    /^%[diu]$/.test(format) ||
    (format === '%s' && words.slice(index + 1).every((arg) => integerLiteral.test(arg)));
  return assigns(target, numeric);
}

function readAssigns(
  { words, shell, redirects, hereString }: ShellCall,
  index: number,
  assigns: (word: string, numeric: boolean) => boolean,
): boolean {
  let array: string | undefined;
  let numeric =
    redirects.length === 1 && redirects[0] === '<<<' && integerLiteral.test(hereString ?? '');
  const target = (word: string) =>
    assigns(shell === 'zsh' ? word.split('?', 1)[0]! : word, numeric);
  while (words[index]?.startsWith('-')) {
    const option = words[index++]!;
    if (option === '--') break;
    if (shell === 'zsh' && /^-[^d]*d$/.test(option)) index++;
    if (shell === 'bash') {
      const arg = /^-[eErs]*([adinNptu])(.*)$/.exec(option);
      if (!arg) continue;
      const value = arg[2] || words[index++];
      if (arg[1] === 'u') numeric = false;
      if (arg[1] === 'a') array = value;
    }
  }
  if (array) return target(array);
  if (shell === 'bash' && index >= words.length) return target('REPLY');
  return words.slice(index).some(target);
}

function execTarget({ words, spans }: ShellCall, index: number) {
  while (/^-[cl]*(?:a.*)?$/.test(words[index] ?? '')) {
    if (/^-[cl]*a$/.test(words[index++]!)) index++;
  }
  if (words[index] === '--') index++;
  const target = words[index];
  return target && !target.startsWith('-') && !spans[index]?.pattern && !/[$`]/.test(target)
    ? target
    : undefined;
}

function functionRemoval(shell: string, words: string[], index: number) {
  if (shell === 'fish')
    return words[index] === 'functions' && ['-e', '--erase'].includes(words[index + 1] ?? '')
      ? { names: words.slice(index + 2), uncertain: false }
      : undefined;
  if (words[index++] !== 'unset') return;
  const bash = shell === 'bash' || shell === 'sh';
  const flags = bash ? /^-[fn]+$/ : /^-f+$/;
  const first = index;
  let functionsOnly = false;
  while (flags.test(words[index] ?? '')) {
    if (words[index++]!.includes('f')) functionsOnly = true;
  }
  if (!functionsOnly && (!bash || index !== first)) return;
  if (words[index] === '--') index++;
  else if (words[index]?.startsWith('-')) return;
  return { names: words.slice(index), uncertain: !functionsOnly };
}

function* shellCommands(command: string, shell: string, mode: 'simple' | 'compound' = 'simple') {
  const groups: ShellGroup[] = [];
  const pending: Heredoc[] = [];
  const cases: ('pattern' | 'body')[] = [];
  let branches = 0;
  let shortCircuit = false;
  let guardedBraces = 0;
  let afterPipe = false;
  const pipelineGroups = mode === 'compound' && (blockShells.has(shell) || shell === 'zsh');
  let start = 0;
  while (start < command.length) {
    const parsed: ShellCall = shellWords(command, shell, undefined, start, mode);
    const { words, stop } = parsed;
    const end = command[stop] === '#' ? command.indexOf('\n', stop) : stop;
    const pair = command.slice(end, end + 2);
    const separator =
      pair === '||' || pair === '&&' || (pipelineGroups && pair === '|&')
        ? pair
        : (command[end] ?? '');
    let nextStart = end + separator.length;
    let executable = words.length > 0;
    if (mode === 'compound') {
      parsed.separator = separator;
      const outerConditional =
        shortCircuit || guardedBraces > 0 || branches > 0 || cases.length > 0;
      const fish = shell === 'fish';
      const first = parsed.spans[0];
      const keyword = first && command.slice(first.start, first.end);
      const fishBlock = fish && keyword && ['for', 'begin', 'switch'].includes(keyword);
      if (fish) {
        if (parsed.branchStarts) shortCircuit = true;
        branches += parsed.depth + (fishBlock ? 1 : 0);
        if (keyword === 'end' && groups.at(-1)?.depth !== 1) branches = Math.max(0, branches - 1);
      } else {
        branches += parsed.branchStarts;
        if (keyword === 'fi' || keyword === 'done') branches = Math.max(0, branches - 1);
        if (shortCircuit || guardedBraces) guardedBraces += parsed.depth;
        if (
          keyword === '}' &&
          guardedBraces &&
          (pipelineGroups ? !groups.at(-1)?.name : groups.at(-1)?.depth !== 1)
        )
          guardedBraces--;
      }
      const conditional = shortCircuit || guardedBraces > 0 || branches > 0 || cases.length > 0;
      parsed.conditional = conditional;
      if (words.length || parsed.depth) shortCircuit = false;
      if (separator === '&&' || separator === '||') shortCircuit = true;
      const startsCase =
        !fish && keyword === 'case' && words.length > 1 && cases.at(-1) !== 'pattern';
      if (pipelineGroups) {
        if (
          shell === 'zsh' &&
          parsed.branchStarts &&
          /^(?:\s|#[^\n]*\n)*then(?=[\s(<>])/.test(command.slice(end + 1))
        )
          parsed.groupEnds.push('fi');
        if (startsCase) parsed.groupEnds.push('esac');
        const parent = groups.at(-1);
        if (parent?.end === 'done' && parsed.loopBodies && cases.at(-1) !== 'pattern') {
          parent.bodyStart = parent.calls.length;
          parent.depth += parsed.loopBodies;
        }
        if (parent?.end === 'fi' && parsed.branch)
          (parent.arms ??= []).push({ start: parent.calls.length, kind: parsed.branch });
        for (const end of parsed.groupEnds) {
          if (cases.at(-1) === 'pattern') break;
          groups.push({
            conditional: end === 'fi' ? outerConditional : conditional,
            end,
            statusTested: parsed.negated || parent?.inCondition,
            pipeline: afterPipe,
            calls: [],
            subshell: false,
            depth: end === 'done' ? 0 : 1,
          });
          afterPipe = false;
        }
        const pattern = startsCase || (cases.at(-1) === 'pattern' && keyword !== 'esac');
        const pipe = !pattern && (separator === '|' || separator === '|&');
        if (words.length || separator === '(' || pipe) {
          parsed.pipeline = afterPipe || pipe;
          // Zsh runs the last pipeline stage in the current shell.
          afterPipe = (shell === 'bash' || bourneShells.has(shell)) && pipe;
        }
      }
      if (fish && keyword === 'function' && words[1] && !words[1].startsWith('-')) {
        groups.push({ name: words[1], conditional, calls: [], subshell: false, depth: 1 });
        executable = false;
      }
      if (!fish && first && cases.at(-1) !== 'pattern') {
        const header = functionHeader.exec(command.slice(first.start));
        if (header) {
          const parent = groups.at(-1);
          if (!pipelineGroups && parent) parent.depth += parsed.depth;
          groups.push({
            name: header[1] ?? header[2]!,
            conditional,
            pipeline: parsed.pipeline,
            calls: [],
            subshell: header[3] === '(',
            depth: 1,
          });
          start = first.start + header[0].length;
          continue;
        }
      }
      if (keyword === 'esac') cases.pop();
      else if (startsCase) cases.push('pattern');
      const casePattern = cases.at(-1) === 'pattern';
      if (casePattern) {
        executable = false;
        if (separator === ')') {
          cases[cases.length - 1] = 'body';
          const group = groups.at(-1);
          if (group?.end === 'esac')
            (group.arms ??= []).push({ start: group.calls.length, kind: 'case' });
        }
      } else if (cases.length && (pair === ';;' || pair === ';&')) {
        cases[cases.length - 1] = 'pattern';
      }
      if (words.length === 1 && separator === '(' && /^\([ \t]*\)/.test(command.slice(end)))
        executable = false;
      if (
        pipelineGroups &&
        !casePattern &&
        (keyword === 'for' ||
          keyword === 'select' ||
          (shell === 'zsh' && (keyword === 'repeat' || keyword === 'foreach'))) &&
        (separator === ';' || separator === '\n' || (shell === 'zsh' && /^[ \t{]$/.test(separator)))
      ) {
        const body = /^(?:\s|#[^\n]*\n)*(do|\{)(?=[\s(<>])/.exec(command.slice(nextStart));
        let end: GroupEnd | undefined;
        if (keyword === 'foreach') end = 'end';
        else if (body?.[1] === 'do') end = 'done';
        else if (shell === 'zsh' && (separator === '{' || body?.[1] === '{')) {
          end = '}';
          if (separator !== '{') nextStart += body![0].length;
        }
        if (end) {
          groups.push({
            conditional,
            end,
            pipeline: parsed.pipeline,
            calls: [],
            subshell: false,
            depth: end === 'done' ? 0 : 1,
          });
          parsed.pipeline = false;
        }
      }
      const group = groups.at(-1);
      if (group) {
        const closes = !casePattern && keyword === (fish ? 'end' : (group.end ?? '}'));
        if (group.end === 'fi' || group.end === 'done') {
          if (parsed.condition !== undefined) group.inCondition = parsed.condition;
          else parsed.condition = group.inCondition;
        }
        if (executable && !closes) group.calls.push(parsed);
        if (!pipelineGroups) group.depth += parsed.depth;
        if (fishBlock) group.depth++;
        if (closes) group.depth--;
        if (group.subshell ? separator === ')' && !casePattern : closes && !group.depth) {
          groups.pop();
          const following =
            group.subshell && /^[ \t]*(&&|\|\||\|&?|&)/.exec(command.slice(nextStart))?.[1];
          const block = {
            ...parsed,
            separator: following || separator,
            condition: group.statusTested,
            negated: false,
            words: [],
            spans: [],
            arithmetic: [],
            subscripts: [],
            parameterWrites: [],
            group,
            conditional: group.conditional,
            pipeline: group.pipeline || parsed.pipeline || following === '|' || following === '|&',
          };
          const parent = groups.at(-1);
          if (parent) parent.calls.push(block);
          else yield { parsed: block, separator };
          if (!group.subshell && separator === ')') {
            start = end;
            continue;
          }
        }
        executable = false;
      }
      if (!fish && separator === '(' && !casePattern)
        groups.push({
          subshell: true,
          calls: [],
          depth: 0,
          conditional,
          statusTested: parsed.condition || parsed.negated,
        });
    }
    if (executable) yield { parsed, separator };
    if (end === -1) break;
    start = nextStart;
    pending.push(...parsed.heredocs);
    if (separator !== '\n') continue;
    for (const { delimiter, stripTabs } of pending) {
      while (start < command.length) {
        const newline = command.indexOf('\n', start);
        if (newline < 0) return;
        const line = command.slice(start, newline);
        start = newline + 1;
        if ((stripTabs ? line.replace(/^\t+/, '') : line) === delimiter) break;
      }
    }
    pending.length = 0;
  }
}

/** Whether `command` has a pipe, more than one command, or a command that runs in the background. */
export function startsMoreThanAgent(command: string): boolean {
  const commands = bashCommands(command);
  return commands.length > 1 || commands[0]?.separator === '&';
}

/** Shell words without redirects. After the executable, `--` ends the options. */
function shellWords(
  command: string,
  shell: string,
  argumentsAt?: number,
  start?: number,
  mode: 'simple' | 'compound' = 'simple',
) {
  const prefixes = shell === 'fish' ? fishPrefixes : shellPrefixes;
  let depth = 0;
  let branchStarts = 0;
  let branch: 'then' | 'elif' | 'else' | undefined;
  let loopBodies = 0;
  let loopTest: 'while' | 'until' | undefined;
  const groupEnds: GroupEnd[] = [];
  let previousPrefix = '';
  let negated = false;
  const words: string[] = [];
  const spans: Span[] = [];
  const arithmetic: string[] = [];
  const subscripts: string[] = [];
  const parameterWrites: ParameterWrite[] = [];
  const redirects: string[] = [];
  let mayFailRedirect = false;
  let hereString: string | undefined;
  let fd = '';
  const heredocs: Heredoc[] = [];
  let target: string | undefined;
  let i = argumentsAt ?? start ?? /^[ \t\n]*/.exec(command)![0].length;
  let insertion = i;
  while (i < command.length) {
    const char = command[i]!;
    if (char === '\\' && command[i + 1] === '\n') {
      i += 2;
      continue;
    }
    if (char === '#' || endsCommand(command, i)) break;
    if (char === ' ' || char === '\t') {
      i++;
      continue;
    }
    if (shell === 'fish' && /^\d*>\|/.test(command.slice(i))) break;
    if (startsRedirect(command, i, shell) || (char === '&' && command[i + 1] === '>')) {
      const redirect = /^(?:&>>?|>>?|<<<|<<-?|<)[&|]?/.exec(command.slice(i))!;
      redirects.push(fd + redirect[0]);
      fd = '';
      i += redirect[0].length;
      insertion = i;
      target = redirect[0];
      continue;
    }
    const zshLoop =
      shell === 'zsh' && (words[0] === 'for' || words[0] === 'foreach' || words[0] === 'select');
    if (shell === 'zsh' && mode === 'compound' && words.length) {
      const condition = groupEnds.at(-1) === 'done';
      if (condition && char === '{') {
        groupEnds[groupEnds.length - 1] = '}';
        break;
      }
      const list = zshLoop && words.at(-1)?.startsWith('(');
      if (list && char === '{') break;
      if (
        /[ \t]/.test(command[i - 1]!) &&
        (list ||
          (words[0] === 'repeat' && words.length === 2) ||
          (condition && /^(?:\[\[|\(\()/.test(words[0]!) && /^do\s/.test(command.slice(i))))
      ) {
        i--;
        break;
      }
    }
    const start = i;
    const {
      word,
      end,
      pattern = false,
      expands = false,
      maySplit = false,
    } = shellWord(
      command,
      start,
      shell,
      mode === 'simple' || (zshLoop && char === '(')
        ? 'simple'
        : words.length || target
          ? 'argument'
          : 'command',
      arithmetic,
      subscripts,
      parameterWrites,
    );
    if (end === start) break;
    i = end;
    const descriptor =
      /^\d+$/.test(command.slice(start, end)) && startsRedirect(command, end, shell);
    if (descriptor) fd = word;
    if (target) {
      const nullDevice = word === '/dev/null' && ['<', '>', '>>', '&>', '&>>'].includes(target);
      const output = target === '>&' && (word === '1' || word === '2');
      if (!nullDevice && !output) mayFailRedirect = true;
    }
    if (target === '<<<') hereString = word;
    if (mode === 'compound' && (target === '<<' || target === '<<-'))
      heredocs.push({ delimiter: word, stripTabs: target === '<<-' });
    if (!target && !descriptor) {
      if (mode === 'compound' && !words.length) {
        const raw = command.slice(start, end);
        const timingOption =
          shell === 'bash' &&
          ((previousPrefix === 'time' && raw === '-p') ||
            ((previousPrefix === 'time' || previousPrefix === '-p') && raw === '--'));
        if (prefixes.has(raw) || timingOption) {
          if (
            word === '{' ||
            (shell === 'fish' && (word === 'while' || (word === 'if' && previousPrefix !== 'else')))
          )
            depth++;
          if (shell === 'fish' ? word === 'and' || word === 'or' : word === 'if' || word === 'do')
            branchStarts++;
          if (raw === 'then' || raw === 'elif' || raw === 'else') branch = raw;
          if (word === '{') groupEnds.push('}');
          if (blockShells.has(shell) && word === 'if') groupEnds.push('fi');
          if ((word === 'while' || word === 'until') && (blockShells.has(shell) || shell === 'zsh'))
            groupEnds.push('done');
          if (word === 'do') loopBodies++;
          if (raw === 'while' || raw === 'until') loopTest = raw;
          if (raw === '!') negated = !negated;
          previousPrefix = word;
          continue;
        }
      }
      if (argumentsAt !== undefined && word === '--') break;
      spans.push({ start, end, pattern, expands, maySplit });
      words.push(word);
    }
    insertion = end;
    target = undefined;
  }
  return {
    command,
    shell,
    words,
    spans,
    arithmetic,
    subscripts,
    parameterWrites,
    end: insertion,
    stop: i,
    redirects,
    mayFailRedirect: mayFailRedirect || !!target,
    hereString,
    heredocs,
    depth,
    branchStarts,
    branch,
    loopBodies,
    condition: ['if', 'elif', 'while', 'until'].includes(previousPrefix)
      ? true
      : ['then', 'else', 'do'].includes(previousPrefix)
        ? false
        : undefined,
    loopTest,
    negated,
    groupEnds,
  };
}

function assignedHome(command: string, span: Span, word: string, variable: string) {
  const value = word.slice(variable.length + 1);
  const raw = command.slice(span.start, span.end);
  if (raw.startsWith(variable + '=(') || value.includes(':~')) return null;
  if (value.startsWith('~') && raw !== variable + '=~' && !raw.startsWith(variable + '=~/'))
    return null;
  return value;
}

const commandShells = new Set([...blockShells, 'zsh', 'csh', 'tcsh', 'fish']);

function shellScript(shell: string, words: string[], index: number) {
  const scripts: string[] = [];
  let commandString = false;
  let expandAliases: boolean | undefined;
  let interactive = false;
  let monitor: boolean | undefined;
  let lastpipe = false;
  let execfail = false;
  let errexit = false;
  let posix = false;
  let noexec = false;
  while (
    words[index]?.startsWith('-') ||
    (shell === 'bash' && /^\+[a-zA-Z]+$/.test(words[index] ?? ''))
  ) {
    const option = words[index++]!;
    if (option === '--' || (shell === 'bash' && option === '-')) break;
    if (option === '--help' || option === '--version') return;
    if (shell === 'bash' && option === '--posix') posix = true;
    if (shell === 'bash' && /^[-+][a-zA-Z]+$/.test(option)) {
      const enabled = option[0] === '-';
      for (const flag of option.slice(1)) {
        if (flag === 'c') commandString = true;
        if (flag === 'i') interactive = enabled;
        if (flag === 'm') monitor = enabled;
        if (flag === 'e') errexit = enabled;
        if (flag === 'n') noexec = enabled;
        if (flag === 'o' || flag === 'O') {
          const name = words[index++];
          if (flag === 'O' && name === 'expand_aliases') expandAliases = enabled;
          if (flag === 'O' && name === 'execfail') execfail = enabled;
          if (flag === 'O' && name === 'lastpipe') lastpipe = enabled;
          if (flag === 'o' && name === 'monitor') monitor = enabled;
          if (flag === 'o' && name === 'posix') posix = enabled;
          if (flag === 'o' && name === 'errexit') errexit = enabled;
          if (flag === 'o' && name === 'noexec') noexec = enabled;
        }
      }
      continue;
    }
    if (shell === 'fish') {
      if (option === '--no-execute' || /^-[Nil]*n/.test(option)) return;
      const flag = /^(?:-[Nil]*[cC]|--(?:init-)?command(?:=|$))/.exec(option)?.[0];
      if (flag) {
        const script =
          flag === option && !flag.endsWith('=') ? words[index++] : option.slice(flag.length);
        if (script) scripts.push(script);
      }
      continue;
    }
    if (['-o', '-O', '--rcfile', '--init-file'].includes(option)) {
      index++;
      continue;
    }
    if (!/^-[a-zA-Z]+$/.test(option)) continue;
    if (option.includes('n')) return;
    if (option.includes('c')) commandString = true;
  }
  const script = words[index];
  if (commandString && script) {
    if (noexec) return;
    if (posix) scripts.push('set -o posix');
    if (shell === 'bash' && !(monitor ?? interactive)) scripts.push('set +m');
    if (errexit) scripts.push('set -e');
    if (execfail) scripts.push('shopt -s execfail');
    if (lastpipe) scripts.push('shopt -s lastpipe');
    if (shell === 'bash' && !(expandAliases ?? (interactive || posix)))
      scripts.push('shopt -u expand_aliases');
    scripts.push(script);
  }
  return { script: scripts.join('\n'), interactive };
}

/** Start at the first argument after the agy executable. */
export function isAgyCheck(words: string[], index: number): boolean {
  for (; index < words.length; index++) {
    const word = words[index]!;
    if (word === '--server' || word === '--no-server') continue;
    const option = /^--(?:model|agent|project|settings|add-dir)(?:=(.*))?$/.exec(word);
    if (option) {
      const value = option[1] ?? words[++index];
      if (!value || !/^[\w./:@+-]+$/.test(value)) return false;
      continue;
    }
    const next = words[index + 1];
    if (word === 'login') return next === '--status' && index + 2 === words.length;
    if (word === 'server' || word === 'remote-control') return next === 'status';
    if (['conversations', 'mcp', 'plugin', 'plugins'].includes(word)) return next === 'list';
    return ['-h', '--help', '--version', 'help', 'models', 'usage', 'agent', 'agents'].includes(
      word,
    );
  }
  return false;
}

function agentCommand(
  command: string,
  agent: string | null,
  { shell, words, spans }: ReturnType<typeof shellWords>,
  variable = '',
  prefix?: {
    prefixEnd: number;
    assigned: string | null | undefined;
    posix?: boolean | null;
    unknownHome: boolean;
    includeExecFallback: boolean;
    lookup?: ExecLookup;
    inheritedPath?: string | null;
  },
) {
  const { posix = false, unknownHome = false, prefixEnd = 0 } = prefix ?? {};
  const resetHome = agent === 'agy' ? null : `~/.${agent}`;
  let foreground: string | undefined;
  let home = prefix?.assigned;
  let changesHome = false;
  let zshModifiers = shell === 'zsh' && agent === 'agy';
  let env = false;
  let exec = false;
  for (let index = prefixEnd; index < words.length; index++) {
    let word = words[index]!;
    const flags = env && /^-[iv]+(?=[uCaPS]|$)/.exec(word)?.[0];
    if (flags) {
      if (flags.includes('i')) home = resetHome;
      if (flags === word) continue;
      word = '-' + word.slice(flags.length);
    }
    if (env && (word === '-u' || word === '--unset')) {
      const key = words[++index];
      if (key === 'HOME') changesHome = true;
      if (key === variable) home = resetHome;
      continue;
    }
    if (env && ['--ignore-environment', '-', `--unset=${variable}`, `-u${variable}`].includes(word))
      home = resetHome;
    if (agent === 'agy' && shell === 'bash' && !env && assignment.test(word)) break;
    if (word.startsWith('HOME=') || (env && ['-uHOME', '--unset=HOME'].includes(word)))
      changesHome = true;
    if (word.startsWith(variable + '=')) {
      home =
        agent === 'agy'
          ? assignedHome(command, spans[index]!, word, variable)
          : word.slice(variable.length + 1);
      if (
        agent === 'agy' &&
        env &&
        (spans[index]?.pattern || (home?.startsWith('~') && (shell !== 'bash' || posix !== false)))
      )
        home = null;
    }
    if (agent === 'agy' && exec && /^-l*c[cl]*(?:a.*)?$/.test(word)) home = null;
    if (assignment.test(word)) continue;
    if (bashOrZsh(shell) && agent === 'agy') {
      const update = assignmentUpdate.exec(word)?.[1];
      if (update === variable) home = null;
      if (update) continue;
    }
    if (
      (exec && /^-[cl]*a$/.test(word)) ||
      (env && ['-C', '--chdir', '-a', '--argv0', '-P'].includes(word))
    ) {
      if (variable === 'PATH' && word === '-P') home = null;
      index++;
      continue;
    }
    if (env && (agent === 'agy' || agent === null)) {
      const split = /^(?:-S|--split-string(?:=|$))/.exec(word);
      if (split) {
        const separate = split[0] === word && !word.endsWith('=');
        const value = separate ? words[index + 1] : word.slice(split[0].length);
        if (value === undefined) break;
        const args = splitWords(value, 'env');
        const end = index + (separate ? 2 : 1);
        const span = spans[end - 1]!;
        words = [...args, ...words.slice(end)];
        spans = [...args.map(() => span), ...spans.slice(end)];
        index = -1;
        continue;
      }
    }
    if (zshModifiers && zshPrefixes.has(word)) continue;
    if (word.startsWith('-')) continue;
    const filename = word.split(/[\\/]/).at(-1)!;
    const program = filename.replace(/\.(exe|cmd)$/i, '');
    const agy = agent === 'agy' && isAgyExecutableName(filename);
    if (agy && isAgyCheck(words, index + 1)) break;
    const wrapper =
      agent === 'agy' &&
      (variable === 'HOME' || variable === 'USERPROFILE' || variable === 'PATH') &&
      commandShells.has(program);
    let executable: string | null = agy && spans[index]?.pattern ? null : word;
    if (wrapper) {
      const nested = shellScript(program, words, index + 1);
      const unknown = home === undefined ? unknownHome : home === null;
      const inner =
        nested?.script &&
        scanAgy(nested.script, program, variable, {
          interactive: nested.interactive,
          lookup: prefix?.lookup,
          inheritedPath: home === undefined ? prefix?.inheritedPath : home,
          singleInput: program === 'zsh',
          unknownHome: unknown,
          includeExecFallback: prefix?.includeExecFallback ?? false,
        });
      if (!inner) break;
      executable = inner.executable === undefined ? 'agy' : inner.executable;
      if (inner.home !== undefined)
        home = inner.home?.startsWith('~') && home !== undefined ? null : inner.home;
    }
    if (wrapper || program === agent || agy)
      return {
        matches: true,
        program: executable,
        home: changesHome && agent !== 'agy' ? null : home,
        exec,
        foreground,
        programAt: spans[index]!.start,
        argumentsAt: spans[index]!.end,
      };
    if (program === 'env') {
      zshModifiers = false;
      env = true;
      continue;
    }
    if (program === 'exec') {
      foreground =
        command.slice(0, spans[index]!.start) +
        command.slice(spans[index]!.end).replace(/^[ \t]+/, '');
      exec = true;
      continue;
    }
    if (shell === 'bash' && !env && !exec && word === 'builtin') {
      if (words[index + 1] === '--') index++;
      const name = words[index + 1];
      if (
        agent === null ||
        name === 'command' ||
        (agent === 'agy' && (name === 'exec' || name === 'builtin'))
      )
        continue;
    }
    if (program !== 'command') {
      if (agent === null)
        return {
          matches: false,
          home: null,
          exec: false,
          profile: { program, args: words.slice(index + 1) },
        };
      break;
    }
    if (shell === 'fish' && words[index + 1]?.startsWith('-')) break;
    zshModifiers = false;
    while (/^-p+$/.test(words[index + 1] ?? '')) {
      if (variable === 'PATH') home = null;
      index++;
    }
    if (/^-p*[vV]/.test(words[index + 1] ?? '')) break;
  }
  return { matches: false, home: null, exec: false };
}
