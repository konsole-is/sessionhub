/**
 * Puts values such as `{file}` into a command template and splits it into words.
 * Quotes group a part of a word, as in a shell: `--dir="{dir}"` is one word. A value
 * never splits a word, also when it holds spaces.
 */
export function fillTemplate(template: string, values: Record<string, string>): string[] {
  return templateWords(template).map((part) =>
    part.replace(/\{(\w+)\}/g, (match, key: string) =>
      Object.hasOwn(values, key) ? values[key]! : match,
    ),
  );
}

/** Where a word is in its line. */
interface Span {
  start: number;
  end: number;
}

/** True when the unquoted character at the index `i` ends a command of a shell line. */
function endsCommand(line: string, i: number): boolean {
  if (line[i] === '&' && line[i + 1] === '>') return false;
  return ';|&\n'.includes(line[i]!);
}

function templateWords(template: string): string[] {
  const words: string[] = [];
  let word: string | null = null;
  let quote: string | null = null;
  for (const char of template) {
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
  return agentCommand(command, 'codex', 'CODEX_HOME', shell);
}

/** Codex arguments before a shell separator, comment or `--`, or null for another program. */
export function codexArguments(command: string, shell = 'bash'): string[] | null {
  const start = codexCommand(command, shell).argumentsAt;
  if (start === undefined) return null;
  return shellWords(command, shell, start).words;
}

export function claudeCommand(command: string, shell = 'bash') {
  return agentCommand(command, 'claude', 'CLAUDE_CONFIG_DIR', shell);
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
  return `${command.slice(0, end).replace(/[ \t]+$/, '')}${words} ${command.slice(end)}`;
}

/** A shell word with outer quotes removed and nested expansions left unevaluated. */
function shellWord(line: string, start: number, shell: string) {
  const closers: string[] = [];
  let word = '';
  let i = start;
  for (; i < line.length; i++) {
    const c = line[i]!;
    const next = line[i + 1];
    const close = closers.at(-1);
    if (!close && /[\s;|&<>]/.test(c)) break;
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
      if (!closers.length && (c === '"' || c === "'")) continue;
    } else if (close !== "'") {
      if (c === '$' && (next === '(' || next === '{')) {
        closers.push(next === '(' ? ')' : '}');
        word += c + next;
        i++;
        continue;
      }
      if (c === '`' && shell !== 'fish') closers.push(c);
      else if (close !== '"') {
        if (c === '"' || c === "'") {
          closers.push(c);
          if (!close) continue;
        } else if (c === '(') closers.push(')');
      }
    }
    word += c;
  }
  return { word, end: i };
}

/** Shell words without redirects. After the executable, `--` ends the options. */
function shellWords(command: string, shell: string, argumentsAt?: number) {
  const words: string[] = [];
  const spans: Span[] = [];
  let target = false;
  let continuation: number | undefined;
  let i = argumentsAt ?? 0;
  while (i < command.length) {
    const char = command[i]!;
    if (char === '\\' && command[i + 1] === '\n') {
      continuation ??= i;
      i += 2;
      continue;
    }
    if (char === '#' || endsCommand(command, i)) return { words, spans, end: continuation ?? i };
    if (/\s/.test(char)) {
      i++;
      continue;
    }
    if (char === '>' || char === '<' || (char === '&' && command[i + 1] === '>')) {
      const redirect = /^(?:&>>?|>>?|<<?)[&|]?/.exec(command.slice(i))!;
      i += redirect[0].length;
      continuation = undefined;
      target = true;
      continue;
    }
    const start = i;
    const { word, end } = shellWord(command, start, shell);
    i = end;
    const descriptor = /^\d+$/.test(command.slice(start, end)) && /[<>]/.test(command[end] ?? '');
    if (!target && !descriptor) {
      if (argumentsAt !== undefined && word === '--')
        return { words, spans, end: continuation ?? start };
      spans.push({ start, end });
      words.push(word);
    }
    continuation = undefined;
    target = false;
  }
  return { words, spans, end: i };
}

function agentCommand(command: string, agent: string, variable: string, shell: string) {
  const { words, spans } = shellWords(command, shell);
  let foreground: string | undefined;
  let home: string | undefined;
  let changesHome = false;
  let env = false;
  let exec = false;
  for (let index = 0; index < words.length; index++) {
    const word = words[index]!;
    if (env && (word === '-u' || word === '--unset')) {
      const key = words[++index];
      if (key === 'HOME') changesHome = true;
      if (key === variable) home = `~/.${agent}`;
      continue;
    }
    if (
      env &&
      ['-i', '--ignore-environment', '-', `--unset=${variable}`, `-u${variable}`].includes(word)
    )
      home = `~/.${agent}`;
    if (word.startsWith('HOME=') || (env && ['-uHOME', '--unset=HOME'].includes(word)))
      changesHome = true;
    if (word.startsWith(variable + '=')) home = word.slice(variable.length + 1);
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) continue;
    if (
      (exec && /^-[cl]*a$/.test(word)) ||
      (env && ['-C', '--chdir', '-a', '--argv0', '-P'].includes(word))
    ) {
      index++;
      continue;
    }
    if (word.startsWith('-')) continue;
    const program = word
      .split(/[\\/]/)
      .at(-1)!
      .replace(/\.(exe|cmd)$/i, '');
    if (program === agent)
      return {
        matches: true,
        program: word,
        home: changesHome ? null : home,
        exec,
        foreground,
        argumentsAt: spans[index]!.end,
      };
    if (program === 'env') {
      env = true;
      continue;
    }
    if (program === 'exec') {
      foreground =
        command.slice(0, spans[index]!.start) + command.slice(spans[index]!.end).trimStart();
      exec = true;
      continue;
    }
    if (program !== 'command') break;
  }
  return { matches: false, home: null, exec: false };
}
