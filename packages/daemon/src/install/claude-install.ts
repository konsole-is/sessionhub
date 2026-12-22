import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { RpcError, type InstallStatus } from '@sessionhub/protocol';
import { shellQuote, type CliCommand } from '@sessionhub/protocol/node';
import { PROJECT_SKILL_MARKDOWN, PROJECT_SKILL_NAME } from '../agents/project-skill.ts';
import { REVIEW_SKILL_MARKDOWN, REVIEW_SKILL_NAME } from '../agents/review-skill.ts';
import { SKILL_MARKDOWN, SKILL_NAME } from '../agents/skill.ts';
import { expandHome } from '../config.ts';
import { writeAtomically } from '../fs/atomic-write.ts';
import { realPath } from '../fs/folders.ts';
import { run } from '../processes/command.ts';

/** Runs `claude`. It fails after 30 seconds, so that a stuck `claude` cannot hold the install. */
function runClaude(args: string[], env: NodeJS.ProcessEnv): Promise<unknown> {
  return run('claude', args, { env, timeout: 30_000, killSignal: 'SIGKILL' });
}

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

/**
 * Matches a hook command that sessionhub wrote, whatever path runs the CLI. On Windows a
 * packaged app runs `sessionhub.exe` with a script, and each path can have a space.
 */
const OURS = /sessionhub(\S*|\.exe'? .*) hook claude \w+$/;

function isDefaultDir(configDir: string): boolean {
  return resolve(configDir) === resolve(join(homedir(), '.claude'));
}

/**
 * Claude keeps user-scope MCP servers and the trust of each folder in ~/.claude.json, or
 * in .claude.json inside CLAUDE_CONFIG_DIR.
 */
export function claudeJsonFile(configDir: string): string {
  return isDefaultDir(configDir)
    ? join(homedir(), '.claude.json')
    : join(configDir, '.claude.json');
}

/** The command line of the sessionhub hook of one event, as settings.json holds it. */
export function hookCommandLine(cli: CliCommand, event: string): string {
  const variables = Object.entries(cli.env ?? {}).map(
    ([name, value]) => `${name}=${shellQuote(value)}`,
  );
  const words = [cli.command, ...cli.args, 'hook', 'claude', event].map(shellQuote);
  return [...variables, ...words].join(' ');
}

function hooksOf(matcher: HookMatcher): HookCommand[] {
  return Array.isArray(matcher.hooks) ? matcher.hooks : [];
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
export function withHooks(settings: Settings, cli: CliCommand): Settings {
  const hooks: Record<string, HookMatcher[]> = { ...(settings.hooks ?? {}) };
  for (const event of HOOK_EVENTS) {
    const kept = withoutOurs(hooks[event] ?? []);
    kept.push({
      hooks: [{ type: 'command', command: hookCommandLine(cli, event), timeout: 5 }],
    });
    hooks[event] = kept;
  }
  return { ...settings, hooks };
}

/** The matchers without sessionhub's hooks, and without a matcher that this leaves empty. */
function withoutOurs(matchers: HookMatcher[]): HookMatcher[] {
  return matchers
    .map((matcher) =>
      Array.isArray(matcher.hooks)
        ? { ...matcher, hooks: matcher.hooks.filter((hook) => !OURS.test(hook.command)) }
        : matcher,
    )
    .filter((matcher) => !Array.isArray(matcher.hooks) || matcher.hooks.length > 0);
}

/**
 * Removes sessionhub's hooks from a Claude settings object, whatever CLI path they run.
 * Hooks of other tools stay. An event, or the hooks object, that this leaves empty goes.
 */
export function withoutHooks(settings: Settings): Settings {
  if (!settings.hooks || typeof settings.hooks !== 'object') return settings;
  const hooks: Record<string, HookMatcher[]> = {};
  for (const [event, matchers] of Object.entries(settings.hooks)) {
    if (!Array.isArray(matchers)) {
      hooks[event] = matchers;
      continue;
    }
    const kept = withoutOurs(matchers);
    if (kept.length > 0) hooks[event] = kept;
  }
  // Rebuilt key by key, so that the hooks key keeps its place in the file.
  const result: Settings = {};
  for (const [key, value] of Object.entries(settings)) {
    if (key !== 'hooks') result[key] = value;
    else if (Object.keys(hooks).length > 0) result.hooks = hooks;
  }
  return result;
}

/** The number of sessionhub hooks in a Claude settings object. */
function ourHookCount(settings: Settings): number {
  if (!settings.hooks || typeof settings.hooks !== 'object') return 0;
  return Object.values(settings.hooks)
    .filter(Array.isArray)
    .flat()
    .filter((matcher: HookMatcher | null) => typeof matcher === 'object' && matcher !== null)
    .flatMap((matcher: HookMatcher) => hooksOf(matcher))
    .filter((hook) => typeof hook?.command === 'string' && OURS.test(hook.command)).length;
}

function readableText(file: string): string | null {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

interface McpServer {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
}

/**
 * Whether the hooks and the MCP server of a Claude configuration folder run the CLI `cli`.
 * Entries that run another copy of the CLI, such as a source checkout after the switch
 * to a packaged app, count as missing, so that the install notice offers to replace them.
 * A skill file that cannot be read, or with other text than this version installs, counts as
 * missing too.
 */
export function installStatus(configDirInput: string, cli: CliCommand): InstallStatus {
  const configDir = expandHome(configDirInput);
  const settings = readJson<Settings>(join(configDir, 'settings.json'), {});
  const hooks = HOOK_EVENTS.every((event) => {
    const matchers = settings.hooks?.[event];
    return (
      Array.isArray(matchers) &&
      matchers.some((matcher) =>
        hooksOf(matcher).some((hook) => hook.command === hookCommandLine(cli, event)),
      )
    );
  });
  const server = registeredServer(configDir);
  const wanted = [cli.command, ...sessionhubMcpServer(cli).args];
  const actual = [server?.command, ...(Array.isArray(server?.args) ? server.args : [])];
  const mcp =
    actual.length === wanted.length &&
    actual.every((word, i) => word === wanted[i]) &&
    Object.entries(cli.env ?? {}).every(([name, value]) => server?.env?.[name] === value);
  const skills = [...SKILLS].every(
    ([name, markdown]) => readableText(skillFile(configDir, name)) === markdown,
  );
  const managed =
    Boolean(server) ||
    ourHookCount(settings) > 0 ||
    [...SKILLS.keys()].some((name) => existsSync(dirname(skillFile(configDir, name))));
  return { configDir, hooks, mcp, skills, ...(managed ? { managed } : {}) };
}

/** The sessionhub MCP server that the command `cli` runs, as Claude Code takes it. */
export function sessionhubMcpServer(cli: CliCommand): {
  type: 'stdio';
  command: string;
  args: string[];
  env?: Record<string, string>;
} {
  const server = { type: 'stdio' as const, command: cli.command, args: [...cli.args, 'mcp'] };
  return cli.env ? { ...server, env: cli.env } : server;
}

function registeredServer(configDir: string): McpServer | undefined {
  return readJson<{ mcpServers?: Record<string, McpServer> }>(claudeJsonFile(configDir), {})
    .mcpServers?.sessionhub;
}

/**
 * The settings in `file`, or an empty object when it does not exist. Throws an RpcError
 * when the file holds no JSON object, so that the install does not replace the settings
 * of the user.
 */
function readSettings(file: string): Settings {
  if (!existsSync(file)) return {};
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new RpcError(
      `${file} is not valid JSON (${(error as Error).message}). Correct it, then try again.`,
      'invalid_settings',
    );
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new RpcError(
      `${file} does not hold a JSON object. Correct it, then try again.`,
      'invalid_settings',
    );
  return value as Settings;
}

/** The skills that `install` writes, by name. */
const SKILLS: ReadonlyMap<string, string> = new Map([
  [SKILL_NAME, SKILL_MARKDOWN],
  [PROJECT_SKILL_NAME, PROJECT_SKILL_MARKDOWN],
  [REVIEW_SKILL_NAME, REVIEW_SKILL_MARKDOWN],
]);

/** The file of a skill in a Claude configuration folder, by default of the sessionhub skill. */
export function skillFile(configDir: string, name: string = SKILL_NAME): string {
  return join(configDir, 'skills', name, 'SKILL.md');
}

/**
 * Installs the hooks, the sessionhub skills and the MCP server for one Claude
 * configuration folder. The skill files are replaced on each install, so they follow
 * the installed version of sessionhub.
 */
export async function install(configDirInput: string, cli: CliCommand): Promise<InstallStatus> {
  const configDir = expandHome(configDirInput);
  const settingsFile = settingsFileOf(configDir);
  const settings = readSettings(settingsFile);
  for (const [name, markdown] of SKILLS) {
    mkdirSync(dirname(skillFile(configDir, name)), { recursive: true });
    writeFileSync(skillFile(configDir, name), markdown);
  }
  writeAtomically(settingsFile, JSON.stringify(withHooks(settings, cli), null, 2) + '\n');

  if (!installStatus(configDir, cli).mcp) await registerMcpServer(configDir, cli);
  return installStatus(configDir, cli);
}

/**
 * Removes the hooks, the sessionhub skills and the MCP server from one Claude
 * configuration folder, and reports what it removed. Hooks of other tools stay, and a
 * settings.json without sessionhub hooks is not written. A failed `claude mcp remove`
 * is reported in the result, after the rest is removed.
 */
export async function uninstall(configDirInput: string): Promise<UninstallResult> {
  const configDir = expandHome(configDirInput);
  const result: UninstallResult = {
    configDir,
    found: existsSync(configDir),
    hooks: false,
    skill: false,
    mcp: false,
    mcpLeftIn: null,
    mcpError: null,
  };
  if (!result.found) return result;
  const settingsFile = settingsFileOf(configDir);
  if (existsSync(settingsFile)) {
    const settings = readSettings(settingsFile);
    if (ourHookCount(settings) > 0) {
      writeAtomically(settingsFile, JSON.stringify(withoutHooks(settings), null, 2) + '\n');
      result.hooks = true;
    }
  }
  for (const name of SKILLS.keys()) {
    const skillDir = dirname(skillFile(configDir, name));
    if (existsSync(skillDir)) {
      rmSync(skillDir, { recursive: true, force: true });
      result.skill = true;
    }
  }
  if (!registeredServer(configDir)) return result;
  try {
    await runClaude(['mcp', 'remove', '--scope', 'user', 'sessionhub'], claudeEnv(configDir));
    result.mcp = true;
  } catch (error) {
    result.mcpLeftIn = claudeJsonFile(configDir);
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      result.mcpError = `claude mcp remove failed: ${(error as Error).message}`;
  }
  return result;
}

/** What `uninstall` removed from a Claude configuration folder. */
export interface UninstallResult {
  configDir: string;
  /** False when the folder does not exist. Then nothing else was done. */
  found: boolean;
  hooks: boolean;
  /** True when it removed at least one of the skills. */
  skill: boolean;
  mcp: boolean;
  /** The file that still registers the MCP server, because `claude` failed or was not found. */
  mcpLeftIn: string | null;
  /** Why `claude mcp remove` failed. Null when it worked or when `claude` was not found. */
  mcpError: string | null;
}

/** The command that removes the MCP server from `configDir`, for the owner to run. */
export function mcpRemoveCommand(configDir: string): string {
  const command = 'claude mcp remove --scope user sessionhub';
  return isDefaultDir(configDir)
    ? command
    : `CLAUDE_CONFIG_DIR=${shellQuote(configDir)} ${command}`;
}

/** settings.json of a folder. Through a symlink, the file it names, so that the link stays. */
function settingsFileOf(configDir: string): string {
  const linked = join(configDir, 'settings.json');
  return existsSync(linked) ? realPath(linked) : linked;
}

/** The environment for a `claude` that works on the configuration folder `configDir`. */
function claudeEnv(configDir: string): NodeJS.ProcessEnv {
  const env = { ...process.env };
  if (isDefaultDir(configDir)) delete env.CLAUDE_CONFIG_DIR;
  else env.CLAUDE_CONFIG_DIR = configDir;
  return env;
}

/**
 * Registers the MCP server with `claude mcp add`. When that fails, the registration
 * that was there before is put back, and the error is thrown.
 */
async function registerMcpServer(configDir: string, cli: CliCommand): Promise<void> {
  const env = claudeEnv(configDir);
  const previous = registeredServer(configDir);
  const server = sessionhubMcpServer(cli);
  // After the name, because --env takes each word up to the next flag.
  const variables = Object.entries(server.env ?? {}).flatMap(([name, value]) => [
    '--env',
    `${name}=${value}`,
  ]);
  // `claude mcp add` refuses a name that is registered already.
  await runClaude(['mcp', 'remove', '--scope', 'user', 'sessionhub'], env).catch(() => {});
  try {
    await runClaude(
      [
        ...['mcp', 'add', '--scope', 'user', 'sessionhub', ...variables],
        ...['--', server.command, ...server.args],
      ],
      env,
    );
  } catch (error) {
    if (previous) {
      await runClaude(
        ['mcp', 'add-json', '--scope', 'user', 'sessionhub', JSON.stringify(previous)],
        env,
      ).catch(() => {});
    }
    throw new RpcError(`claude mcp add failed: ${(error as Error).message}`, 'install_failed');
  }
}
