import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { configSchema, defaultConfig, type Config } from '@sessionhub/protocol';

/** Replaces a leading `~` with the home folder. */
export function expandHome(path: string, home = homedir()): string {
  if (path === '~') return home;
  if (path.startsWith('~/')) return join(home, path.slice(2));
  return path;
}

export function loadConfig(file: string): Config {
  if (!existsSync(file)) return defaultConfig();
  const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`the configuration in ${file} is not valid: ${parsed.error.message}`);
  }
  return parsed.data;
}

export function saveConfig(file: string, config: Config): Config {
  const parsed = configSchema.parse(config);
  mkdirSync(dirname(file), { recursive: true });
  // A rename onto a symlink would replace the link with a plain file.
  const target = existsSync(file) ? realpathSync(file) : file;
  // The daemon watches the file and reads it on each change, so it must never see half of it.
  const temporary = `${target}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(parsed, null, 2) + '\n');
  renameSync(temporary, target);
  return parsed;
}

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
