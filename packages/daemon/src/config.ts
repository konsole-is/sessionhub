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
import { dirname, isAbsolute, join, resolve, sep, win32 } from 'node:path';
import { z } from 'zod';
import { configSchema, DEFAULT_AGENTS, defaultConfig, type Config } from '@sessionhub/protocol';

/** Replaces a leading `~` with the home folder. */
export function expandHome(path: string, home = homedir()): string {
  if (path === '~') return home;
  if (path.startsWith('~/') || path.startsWith(`~${sep}`)) return join(home, path.slice(2));
  return path;
}

/** Converts a Git Bash drive path to a Windows path and leaves other paths and names alone. */
export function nativeShellPath(
  path: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform !== 'win32' || !/^\/[a-z](?:\/|$)/i.test(path)) return path;
  return path[1]!.toUpperCase() + ':\\' + path.slice(3).replaceAll('/', '\\');
}

/**
 * The folder that `path` names, or null when only a shell can tell which one it is: a path
 * with a variable, a relative path, or on Windows a path without a drive or share.
 * Git Bash spells a drive as `/c/`.
 */
export function literalFolder(
  path: string,
  home?: string,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const dir = nativeShellPath(expandHome(path, home), platform);
  if (platform === 'win32')
    return /^([a-z]:[\\/]|[\\/]{2})/i.test(dir) && !/[$`]/.test(dir) ? win32.resolve(dir) : null;
  return isAbsolute(dir) && !/[$`\\]/.test(dir) ? resolve(dir) : null;
}

const legacyGemini = z.looseObject({
  geminiMigrated: z.never().optional(),
  agents: z.looseObject({
    gemini: z.strictObject({
      command: z.literal('gemini'),
      resume: z.null().optional(),
      model: z.literal('--model {model}').optional(),
    }),
  }),
});

/** Upgrade only the original Gemini entry. A later choice of the same command belongs to the owner. */
export function loadConfig(file: string): Config {
  if (!existsSync(file)) return defaultConfig();
  const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`the configuration in ${file} is not valid: ${parsed.error.message}`);
  }
  if (legacyGemini.safeParse(raw).success) {
    const original = raw as { agents: Record<string, unknown> };
    const gemini = { ...DEFAULT_AGENTS.gemini! };
    original.agents.gemini = gemini;
    try {
      writeConfig(file, original);
    } catch (error) {
      process.stderr.write(`Could not save the Gemini upgrade in ${file}. ${error}\n`);
    }
    parsed.data.agents.gemini = gemini;
  }
  return parsed.data;
}

/**
 * Writes the configuration file. A file that exists keeps its mode, and a new file gets
 * the mode that the umask gives, because the file holds no secrets.
 */
export function saveConfig(file: string, config: Config): Config {
  const parsed = configSchema.parse(config);
  writeConfig(file, parsed);
  return parsed;
}

function writeConfig(file: string, config: object): void {
  // A rename onto a symlink would replace the link with a plain file.
  const target = followLinks(file);
  mkdirSync(dirname(target), { recursive: true });
  // The daemon watches the file and reads it on each change, so it must never see half of it.
  const temporary = `${target}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify({ ...config, geminiMigrated: true }, null, 2) + '\n');
    if (existsSync(target)) chmodSync(temporary, statSync(target).mode & 0o777);
    renameSync(temporary, target);
  } finally {
    rmSync(temporary, { force: true });
  }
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

export { fillTemplate } from '@sessionhub/protocol';
