/**
 * Puts values such as `{file}` into a command template and splits it into words.
 * Quotes group a part of a word, as in a shell: `--dir="{dir}"` is one word. A value
 * never splits a word, also when it holds spaces.
 */
export function fillTemplate(template: string, values: Record<string, string>): string[] {
  return splitWords(template, false).map((part) =>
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

/** With `shell`, backslashes escape, and the end of a command also ends a word. */
function splitWords(template: string, shell: boolean, spans?: Span[]): string[] {
  const words: string[] = [];
  let word: string | null = null;
  let quote: string | null = null;
  for (let i = 0; i < template.length; i++) {
    const char = template[i]!;
    if (shell && char === '\\' && template[i + 1] === '\n' && quote !== "'") {
      i++;
      continue;
    }
    const between = !quote && (/\s/.test(char) || (shell && /[;|&<>]/.test(char)));
    if (word === null && !between) spans?.push({ start: i, end: template.length });
    const next = template[i + 1];
    if (shell && char === '\\' && next && (!quote || (quote === '"' && '\\"$`'.includes(next)))) {
      word = (word ?? '') + next;
      i++;
      continue;
    }
    if (quote) {
      if (char === quote) quote = null;
      else word += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      word ??= '';
    } else if (between) {
      if (word !== null) {
        words.push(word);
        if (spans) spans.at(-1)!.end = i;
      }
      word = null;
    } else {
      word = (word ?? '') + char;
    }
  }
  if (word !== null) words.push(word);
  return words;
}

/** Recognizes Codex and literal CODEX_HOME assignments in a profile's launch command. */
export function codexCommand(command: string) {
  return agentCommand(command, 'codex', 'CODEX_HOME');
}

/** Codex arguments before a shell separator, comment or `--`, or null for another program. */
export function codexArguments(command: string): string[] | null {
  const start = codexCommand(command).argumentsAt;
  if (start === undefined) return null;
  return agentArguments(command, start).words;
}

export function claudeCommand(command: string) {
  return agentCommand(command, 'claude', 'CLAUDE_CONFIG_DIR');
}

/**
 * Adds the shell words `words`, which start with a space, to the arguments of the agent that
 * `command` starts: before a comment, another command or a `--` that follows them.
 */
export function addAgentArguments(command: string, words: string): string {
  const codex = codexCommand(command);
  const start = (codex.matches ? codex : claudeCommand(command)).argumentsAt;
  const end = start === undefined ? command.length : agentArguments(command, start).end;
  if (!words || end === command.length) return command + words;
  return `${command.slice(0, end).trimEnd()}${words} ${command.slice(end)}`;
}

/** A shell word with outer quotes removed and nested expansions left unevaluated. */
function shellWord(line: string, start: number) {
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
      if (c === '`') closers.push(c);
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

/** Arguments and the point where new options can still be inserted. */
function agentArguments(command: string, from: number) {
  const words: string[] = [];
  let target = false;
  let i = from;
  while (i < command.length) {
    const char = command[i]!;
    if (char === '#' || endsCommand(command, i)) break;
    if (/\s/.test(char)) {
      i++;
      continue;
    }
    if (char === '>' || char === '<' || (char === '&' && command[i + 1] === '>')) {
      const redirect = /^(?:&>>?|>>?|<<?)[&|]?/.exec(command.slice(i))!;
      i += redirect[0].length;
      target = true;
      continue;
    }
    const start = i;
    const { word, end } = shellWord(command, start);
    i = end;
    const descriptor = /^\d+$/.test(command.slice(start, end)) && /[<>]/.test(command[end] ?? '');
    if (!target && !descriptor) {
      if (word === '--') return { words, end: start };
      words.push(word);
    }
    target = false;
  }
  return { words, end: i };
}

function agentCommand(command: string, agent: string, variable: string) {
  const spans: Span[] = [];
  const words = splitWords(command, true, spans);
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
      foreground = command.slice(0, spans[index]!.start) + command.slice(spans[index + 1]?.start);
      exec = true;
      continue;
    }
    if (program !== 'command') break;
  }
  return { matches: false, home: null, exec: false };
}
