import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { configSchema, defaultConfig, type Config } from '@sessionhub/protocol';

/** Replaces a leading `~` with the home folder. */
export function expandHome(path: string, home = homedir()): string {
  if (path === '~') return home;
  if (path.startsWith('~/') || path.startsWith(`~${sep}`)) return join(home, path.slice(2));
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

/**
 * Writes the configuration file. A file that exists keeps its mode, and a new file gets
 * the mode that the umask gives, because the file holds no secrets.
 */
export function saveConfig(file: string, config: Config): Config {
  const parsed = configSchema.parse(config);
  // A rename onto a symlink would replace the link with a plain file.
  const target = followLinks(file);
  mkdirSync(dirname(target), { recursive: true });
  // The daemon watches the file and reads it on each change, so it must never see half of it.
  const temporary = `${target}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(parsed, null, 2) + '\n');
    if (existsSync(target)) chmodSync(temporary, statSync(target).mode & 0o777);
    renameSync(temporary, target);
  } finally {
    rmSync(temporary, { force: true });
  }
  return parsed;
}

/** The file that a chain of symlinks ends at, also when that file does not exist yet. */
function followLinks(file: string): string {
  let path = file;
  for (let hops = 0; hops < 40; hops++) {
    let isLink: boolean;
    try {
      isLink = lstatSync(path).isSymbolicLink();
    } catch {
      return path;
    }
    if (!isLink) return path;
    path = resolve(dirname(path), readlinkSync(path));
  }
  throw new Error(`too many symlinks at ${file}`);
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
