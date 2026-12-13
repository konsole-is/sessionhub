import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
  writeFileSync(file, JSON.stringify(parsed, null, 2) + '\n');
  return parsed;
}

/** Puts values such as `{file}` into a command template and splits it into words. */
export function fillTemplate(template: string, values: Record<string, string>): string[] {
  const words = template.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
  return words.map((word) => {
    const unquoted = /^(["']).*\1$/.test(word) ? word.slice(1, -1) : word;
    return unquoted.replace(/\{(\w+)\}/g, (match, key: string) => values[key] ?? match);
  });
}
