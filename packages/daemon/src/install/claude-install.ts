import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { InstallStatus } from '@sessionhub/protocol';
import { SKILL_MARKDOWN, SKILL_NAME } from '../agents/skill.ts';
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

interface McpServer {
  command?: string;
  args?: string[];
}

/**
 * Whether the hooks and the MCP server of a Claude configuration folder run `cliCommand`.
 * Entries that run another copy of the CLI, such as a source checkout after the switch
 * to a packaged app, count as missing, so that the install notice offers to replace them.
 */
export function installStatus(configDirInput: string, cliCommand: string): InstallStatus {
  const configDir = expandHome(configDirInput);
  const settings = readJson<Settings>(join(configDir, 'settings.json'), {});
  const hooks = HOOK_EVENTS.every((event) =>
    (settings.hooks?.[event] ?? []).some((matcher) =>
      matcher.hooks.some((hook) => hook.command === `${cliCommand} hook claude ${event}`),
    ),
  );
  const server = readJson<{ mcpServers?: Record<string, McpServer> }>(mcpFile(configDir), {})
    .mcpServers?.sessionhub;
  const mcp = [server?.command, ...(server?.args ?? [])].join(' ') === `${cliCommand} mcp`;
  return { configDir, hooks, mcp };
}

/** The file of the sessionhub skill in a Claude configuration folder. */
export function skillFile(configDir: string): string {
  return join(configDir, 'skills', SKILL_NAME, 'SKILL.md');
}

/**
 * Installs the hooks, the sessionhub skill and the MCP server for one Claude
 * configuration folder. The skill file is replaced on each install, so it follows
 * the installed version of sessionhub.
 */
export async function install(configDirInput: string, cliCommand: string): Promise<InstallStatus> {
  const configDir = expandHome(configDirInput);
  mkdirSync(dirname(skillFile(configDir)), { recursive: true });
  writeFileSync(skillFile(configDir), SKILL_MARKDOWN);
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
  return installStatus(configDir, cliCommand);
}
