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

function splitWords(template: string, escapes: boolean, starts?: number[]): string[] {
  const words: string[] = [];
  let word: string | null = null;
  let quote: string | null = null;
  for (let i = 0; i < template.length; i++) {
    const char = template[i]!;
    if (word === null && !/\s/.test(char)) starts?.push(i);
    const next = template[i + 1];
    if (escapes && char === '\\' && next && (!quote || (quote === '"' && '\\"$`'.includes(next)))) {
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
export function codexCommand(command: string) {
  return agentCommand(command, 'codex', 'CODEX_HOME');
}

export function claudeCommand(command: string) {
  return agentCommand(command, 'claude', 'CLAUDE_CONFIG_DIR');
}

function agentCommand(command: string, agent: string, variable: string) {
  const starts: number[] = [];
  const words = splitWords(command, true, starts);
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
    const program = word.split('/').at(-1);
    if (program === agent)
      return { matches: true, program: word, home: changesHome ? null : home, exec, foreground };
    if (program === 'env') {
      env = true;
      continue;
    }
    if (program === 'exec') {
      foreground = command.slice(0, starts[index]) + command.slice(starts[index + 1]);
      exec = true;
      continue;
    }
    if (program !== 'command') break;
  }
  return { matches: false, home: null, exec: false };
}
