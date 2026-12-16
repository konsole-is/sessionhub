import { mkdirSync, realpathSync, rmdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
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
  return path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

/**
 * Gemini's answer for the folder `folder`: the rule with the longest path that covers it
 * decides, and null means that no rule covers it. A TRUST_PARENT rule covers the folder
 * above the folder that it names. Of two keys that name one folder, the later one counts.
 */
function trustOf(rules: Rules, folder: string): boolean | null {
  const normalized = new Map<string, TrustLevel>();
  for (const [path, value] of Object.entries(rules)) normalized.set(normalize(path), value);
  const target = normalize(realOrSelf(folder));
  let longest = -1;
  let level: TrustLevel | null = null;
  for (const [path, value] of normalized) {
    const covered = normalize(realOrSelf(value === 'TRUST_PARENT' ? dirname(path) : path));
    if (isInside(covered, target) && path.length > longest) {
      longest = path.length;
      level = value;
    }
  }
  return level === null ? null : level !== 'DO_NOT_TRUST';
}

/**
 * The rules of a trustedFolders.json, or null when Gemini would reject the file or a key
 * is not an absolute path.
 */
function parseRules(text: string): Rules | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
  // Gemini resolves a relative key, also one with ~, against its own working folder.
  if (!Object.keys(data).every((key) => isAbsolute(key))) return null;
  const values = Object.values(data);
  return values.every((value) => TRUST_LEVELS.includes(value)) ? (data as Rules) : null;
}

const LOCK_ATTEMPTS = 10;
const LOCK_RETRY_MS = 50;

/**
 * Runs `work` while it holds the lock that Gemini takes before it changes the file `file`:
 * a folder `<real path>.lock`, as the proper-lockfile package makes it. Returns false, and
 * does not run `work`, when another process holds the lock for the whole wait. Throws when
 * it cannot make the lock folder for another reason.
 */
async function withGeminiLock(file: string, work: () => void): Promise<boolean> {
  const lock = `${realpathSync(file)}.lock`;
  for (let attempt = 1; ; attempt++) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (attempt === LOCK_ATTEMPTS) return false;
      await sleep(LOCK_RETRY_MS);
    }
  }
  try {
    work();
    return true;
  } finally {
    rmdirSync(lock);
  }
}

/**
 * Gemini CLI keeps trust in trustedFolders.json as `{ "<path>": "TRUST_FOLDER" }`. A
 * `configDir` is the folder that holds that file. A worktree that a rule covers already,
 * also a DO_NOT_TRUST rule, stays as it is. When Gemini holds the lock of the file for
 * about half a second, the file also stays as it is.
 */
export const geminiPreparer: WorktreePreparer = {
  extraCopyFiles: [],
  async trust(mainCheckout, worktree, configDir) {
    const file = configDir
      ? join(configDir, 'trustedFolders.json')
      : (envValue('GEMINI_CLI_TRUSTED_FOLDERS_PATH') ??
        join(envValue('GEMINI_CLI_HOME') ?? homedir(), '.gemini', 'trustedFolders.json'));
    if (readTrustRecord(file) === null) return;
    await withGeminiLock(file, () => {
      const text = readTrustRecord(file);
      const rules = text === null ? null : parseRules(text);
      if (!rules || trustOf(rules, mainCheckout) !== true || trustOf(rules, worktree) !== null)
        return;
      rules[normalize(worktree)] = 'TRUST_FOLDER';
      replaceTrustRecord(file, JSON.stringify(rules, null, 2));
    });
  },
};
