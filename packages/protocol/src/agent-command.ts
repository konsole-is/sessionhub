/**
 * Puts values such as `{file}` into a command template and splits it into words.
 * Quotes group a part of a word, as in a shell: `--dir="{dir}"` is one word. A value
 * never splits a word, also when it holds spaces.
 */
export function fillTemplate(template: string, values: Record<string, string>): string[] {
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
  return words.map((part) =>
    part.replace(/\{(\w+)\}/g, (match, key: string) =>
      Object.hasOwn(values, key) ? values[key]! : match,
    ),
  );
}

/** Recognizes Codex and literal CODEX_HOME assignments in a profile's launch command. */
export function codexCommand(command: string) {
  const words = fillTemplate(command, {});
  let home: string | undefined;
  let env = false;
  for (let index = 0; index < words.length; index++) {
    const word = words[index]!;
    if (env && (word === '-u' || word === '--unset')) {
      if (words[++index] === 'CODEX_HOME') home = '~/.codex';
      continue;
    }
    if (
      env &&
      ['-i', '--ignore-environment', '-', '--unset=CODEX_HOME', '-uCODEX_HOME'].includes(word)
    )
      home = '~/.codex';
    if (word.startsWith('CODEX_HOME=')) home = word.slice('CODEX_HOME='.length);
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) continue;
    const program = word.split('/').at(-1);
    if (program === 'codex') return { matches: true, home };
    if (program === 'env') env = true;
    if (!env && program !== 'command' && program !== 'exec' && !word.startsWith('-')) break;
  }
  return { matches: false, home };
}
