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
  // In a redirection such as 2>&1, & does not end the command.
  if (line[i] === '&' && (line[i - 1] === '>' || line[i + 1] === '>')) return false;
  return ';|&\n'.includes(line[i]!);
}

/** With `shell`, backslashes escape, and the end of a command also ends a word. */
function splitWords(template: string, shell: boolean, spans?: Span[]): string[] {
  const words: string[] = [];
  let word: string | null = null;
  let quote: string | null = null;
  for (let i = 0; i < template.length; i++) {
    const char = template[i]!;
    const between = !quote && (/\s/.test(char) || (shell && endsCommand(template, i)));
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
  return splitWords(command.slice(start, argumentsEnd(command, start)), true);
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
  const end = start === undefined ? command.length : argumentsEnd(command, start);
  if (!words || end === command.length) return command + words;
  return `${command.slice(0, end).trimEnd()}${words} ${command.slice(end)}`;
}

/** The index in `command` where the arguments that start at `from` end. */
function argumentsEnd(command: string, from: number): number {
  let quote: string | null = null;
  let depth = 0;
  for (let i = from; i < command.length; i++) {
    const char = command[i]!;
    if (char === '\\' && quote !== "'") i++;
    else if (quote) quote = char === quote ? null : quote;
    else if (`"'\``.includes(char)) quote = char;
    else if (char === '(') depth++;
    else if (char === ')') depth--;
    else if (depth === 0) {
      const startsWord = i === from || /\s/.test(command[i - 1]!);
      if (startsWord && (char === '#' || /^--(?=\s|$)/.test(command.slice(i, i + 3)))) return i;
      if (endsCommand(command, i)) return i;
    }
  }
  return command.length;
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
