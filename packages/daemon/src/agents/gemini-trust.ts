import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { envValue, readTrustRecord, replaceTrustRecord } from './trust-files.ts';
import type { WorktreePreparer } from './worktree-preparers.ts';

const TRUST_LEVELS = ['TRUST_FOLDER', 'TRUST_PARENT', 'DO_NOT_TRUST'] as const;
type TrustLevel = (typeof TRUST_LEVELS)[number];
type Rules = Record<string, TrustLevel>;

/** Gemini compares paths without case on macOS and Windows. */
function normalize(path: string): string {
  const absolute = resolve(path);
  return process.platform === 'darwin' || process.platform === 'win32'
    ? absolute.toLowerCase()
    : absolute;
}

function realOrSelf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

function isInside(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path === '' || (!path.startsWith('..') && !isAbsolute(path));
}

/**
 * Gemini's answer for the folder `folder`: the rule with the longest path that covers it
 * decides, and null means that no rule covers it. A TRUST_PARENT rule covers the folder
 * above the folder that it names.
 */
function trustOf(rules: Rules, folder: string): boolean | null {
  const target = normalize(realOrSelf(folder));
  let longest = -1;
  let level: TrustLevel | null = null;
  for (const [path, value] of Object.entries(rules)) {
    const covered = normalize(realOrSelf(value === 'TRUST_PARENT' ? dirname(path) : path));
    if (isInside(covered, target) && path.length > longest) {
      longest = path.length;
      level = value;
    }
  }
  return level === null ? null : level !== 'DO_NOT_TRUST';
}

/** The rules of a trustedFolders.json, or null when Gemini would reject the file. */
function parseRules(text: string): Rules | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
  const values = Object.values(data);
  return values.every((value) => TRUST_LEVELS.includes(value)) ? (data as Rules) : null;
}

/**
 * Gemini CLI keeps trust in trustedFolders.json as `{ "<path>": "TRUST_FOLDER" }`. A
 * `configDir` is the folder that holds that file. A worktree that a rule covers already,
 * also a DO_NOT_TRUST rule, stays as it is.
 */
export const geminiPreparer: WorktreePreparer = {
  extraCopyFiles: [],
  async trust(mainCheckout, worktree, configDir) {
    const file = configDir
      ? join(configDir, 'trustedFolders.json')
      : (envValue('GEMINI_CLI_TRUSTED_FOLDERS_PATH') ??
        join(envValue('GEMINI_CLI_HOME') ?? homedir(), '.gemini', 'trustedFolders.json'));
    const text = readTrustRecord(file);
    const rules = text === null ? null : parseRules(text);
    if (!rules || trustOf(rules, mainCheckout) !== true || trustOf(rules, worktree) !== null)
      return;
    rules[normalize(worktree)] = 'TRUST_FOLDER';
    replaceTrustRecord(file, JSON.stringify(rules, null, 2));
  },
};
