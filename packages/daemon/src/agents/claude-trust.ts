import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { claudeJsonFile } from '../install/claude-install.ts';
import { envValue, readTrustRecord, replaceTrustRecord } from './trust-files.ts';
import type { WorktreePreparer } from './worktree-preparers.ts';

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
    home = realpathSync(homedir());
  } catch {
    return false;
  }
  for (let current = folder; ; current = dirname(current)) {
    const entry = projects[current];
    if (current !== home && isObject(entry) && entry.hasTrustDialogAccepted === true) return true;
    if (dirname(current) === current) return false;
  }
}

/**
 * Claude Code keeps the trust of each folder in `.claude.json`, as
 * `projects[<real path>].hasTrustDialogAccepted`.
 */
export const claudePreparer: WorktreePreparer = {
  extraCopyFiles: ['.claude/settings.local.json'],
  async trust(mainCheckout, worktree, configDir) {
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
    const entry = projects[worktree];
    projects[worktree] = { ...(isObject(entry) ? entry : {}), hasTrustDialogAccepted: true };
    replaceTrustRecord(file, JSON.stringify(data, null, 2));
  },
};
