import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { claudeJsonFile } from '../install/claude-install.ts';
import { envValue, readTrustRecord, replaceTrustRecord } from './trust-files.ts';
import type { WorktreePreparer } from './worktree-preparers.ts';
import { isWithin, realPath } from '../fs/folders.ts';
import { isWindowsPath } from '@sessionhub/protocol';

type Projects = Record<string, unknown>;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * True when Claude Code trusts the folder `folder`: it or a folder above it has
 * `hasTrustDialogAccepted: true`. Claude Code never records the trust of the home folder,
 * so a record of the home folder does not count. False when the home folder does not resolve.
 */
function isTrusted(projects: Projects, folder: string): boolean {
  let home: string;
  try {
    // The record keys are real paths, and HOME can be a symlink.
    home = realPath(homedir());
  } catch {
    return false;
  }
  for (let current = folder; ; current = dirname(current)) {
    const key = keyOf(projects, current);
    const entry = key === null ? null : projects[key];
    if (current !== home && isObject(entry) && entry.hasTrustDialogAccepted === true) return true;
    if (dirname(current) === current) return false;
  }
}

/**
 * The key of the record of the folder, or null without one. On Windows, a record can have
 * either slash and another case, because these differ between versions of Claude Code.
 */
function keyOf(projects: Projects, folder: string): string | null {
  if (Object.hasOwn(projects, folder)) return folder;
  if (process.platform !== 'win32') return null;
  const names = (key: string) =>
    isWindowsPath(key) && isWithin(key, folder) && isWithin(folder, key);
  return Object.keys(projects).find(names) ?? null;
}

/** The key for a new record of the folder: on Windows with the slash of the other records. */
function newKey(projects: Projects, folder: string): string {
  if (process.platform !== 'win32') return folder;
  const backslash = Object.keys(projects).some((key) => key.includes('\\'));
  return backslash ? folder : folder.replaceAll('\\', '/');
}

/**
 * Claude Code keeps the trust of each folder in `.claude.json`, as
 * `projects[<real path>].hasTrustDialogAccepted`.
 */
export const claudePreparer: WorktreePreparer = {
  extraCopyFiles: ['.claude/settings.local.json'],
  async trust(mainCheckout, worktree, configDir, mayTrust) {
    const file = claudeJsonFile(
      configDir ?? envValue('CLAUDE_CONFIG_DIR') ?? join(homedir(), '.claude'),
    );
    const text = readTrustRecord(file);
    if (text === null) return;
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return;
    }
    if (!isObject(data) || !isObject(data.projects)) return;
    const projects = data.projects;
    if (!isTrusted(projects, mainCheckout) || isTrusted(projects, worktree)) return;
    const key = keyOf(projects, worktree) ?? newKey(projects, worktree);
    const entry = projects[key];
    projects[key] = { ...(isObject(entry) ? entry : {}), hasTrustDialogAccepted: true };
    replaceTrustRecord(file, JSON.stringify(data, null, 2), mayTrust);
  },
};
