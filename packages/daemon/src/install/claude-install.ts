import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { InstallStatus } from '@sessionhub/protocol';
import { expandHome } from '../config.ts';

const run = promisify(execFile);

/** Hook events that sessionhub listens to. */
export const HOOK_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PermissionRequest',
  'Notification',
  'Stop',
  'SessionEnd',
] as const;

interface HookCommand {
  type: 'command';
  command: string;
  timeout?: number;
}

interface HookMatcher {
  matcher?: string;
  hooks: HookCommand[];
}

interface Settings {
  hooks?: Record<string, HookMatcher[]>;
  [key: string]: unknown;
}

/** Matches a hook command that sessionhub wrote, whatever path runs the CLI. */
const OURS = /sessionhub\S* hook claude \w+$/;

function isDefaultDir(configDir: string): boolean {
  return resolve(configDir) === resolve(join(homedir(), '.claude'));
}

/** Claude keeps user-scope MCP servers in ~/.claude.json, or in .claude.json inside CLAUDE_CONFIG_DIR. */
function mcpFile(configDir: string): string {
  return isDefaultDir(configDir)
    ? join(homedir(), '.claude.json')
    : join(configDir, '.claude.json');
}

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

/**
 * Adds sessionhub's hooks to a Claude settings object. Hooks of other tools stay,
 * and running it twice changes nothing.
 */
export function withHooks(settings: Settings, cliCommand: string): Settings {
  const hooks: Record<string, HookMatcher[]> = { ...(settings.hooks ?? {}) };
  for (const event of HOOK_EVENTS) {
    const kept = (hooks[event] ?? [])
      .map((matcher) => ({
        ...matcher,
        hooks: matcher.hooks.filter((hook) => !OURS.test(hook.command)),
      }))
      .filter((matcher) => matcher.hooks.length > 0);
    kept.push({
      hooks: [{ type: 'command', command: `${cliCommand} hook claude ${event}`, timeout: 5 }],
    });
    hooks[event] = kept;
  }
  return { ...settings, hooks };
}

export function installStatus(configDirInput: string): InstallStatus {
  const configDir = expandHome(configDirInput);
  const settings = readJson<Settings>(join(configDir, 'settings.json'), {});
  const hooks = HOOK_EVENTS.every((event) =>
    (settings.hooks?.[event] ?? []).some((matcher) =>
      matcher.hooks.some((hook) => OURS.test(hook.command)),
    ),
  );
  const mcpConfig = readJson<{ mcpServers?: Record<string, unknown> }>(mcpFile(configDir), {});
  return { configDir, hooks, mcp: Boolean(mcpConfig.mcpServers?.sessionhub) };
}

/** Installs the hooks and registers the MCP server for one Claude configuration folder. */
export async function install(configDirInput: string, cliCommand: string): Promise<InstallStatus> {
  const configDir = expandHome(configDirInput);
  mkdirSync(configDir, { recursive: true });
  const settingsFile = join(configDir, 'settings.json');
  const settings = existsSync(settingsFile) ? readJson<Settings>(settingsFile, {}) : {};
  writeFileSync(settingsFile, JSON.stringify(withHooks(settings, cliCommand), null, 2) + '\n');

  const env = { ...process.env };
  if (isDefaultDir(configDir)) delete env.CLAUDE_CONFIG_DIR;
  else env.CLAUDE_CONFIG_DIR = configDir;
  const [command, ...args] = cliCommand.split(' ');
  try {
    await run('claude', ['mcp', 'remove', '--scope', 'user', 'sessionhub'], { env });
  } catch {
    // It was not registered yet.
  }
  await run(
    'claude',
    ['mcp', 'add', '--scope', 'user', 'sessionhub', '--', command!, ...args, 'mcp'],
    { env },
  );
  return installStatus(configDir);
}
