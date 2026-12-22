import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { InstallStatus } from '@sessionhub/protocol';
import { shellQuote, type CliCommand } from '@sessionhub/protocol/node';
import { parse, stringify } from 'smol-toml';
import { z } from 'zod';
import { expandHome } from '../config.ts';
import { CODEX_HOOK_EVENTS } from '../agents/codex-events.ts';
import { PROJECT_SKILL_MARKDOWN, PROJECT_SKILL_NAME } from '../agents/project-skill.ts';
import { REVIEW_SKILL_MARKDOWN, REVIEW_SKILL_NAME } from '../agents/review-skill.ts';
import { SKILL_MARKDOWN, SKILL_NAME } from '../agents/skill.ts';
import { writeAtomically } from '../fs/atomic-write.ts';
import { readRegularFile } from '../fs/regular-file.ts';
import { realPath, realPathOrSame } from '../fs/folders.ts';

const skills = [
  [SKILL_NAME, SKILL_MARKDOWN],
  [PROJECT_SKILL_NAME, PROJECT_SKILL_MARKDOWN],
  [REVIEW_SKILL_NAME, REVIEW_SKILL_MARKDOWN],
] as const;

const matcher = z.looseObject({
  hooks: z.array(z.looseObject({ name: z.string().optional(), command: z.string().optional() })),
});
const hookSettings = z.looseObject({ hooks: z.record(z.string(), z.array(matcher)).default({}) });
const settings = z.looseObject({
  mcp_servers: z.looseObject({ sessionhub: z.unknown().optional() }).optional(),
  features: z
    .looseObject({
      hooks: z.boolean().optional(),
      skip_host_skill_discovery: z.boolean().optional(),
    })
    .optional(),
  skills: z
    .looseObject({
      config: z
        .array(
          z.looseObject({
            path: z.string().optional(),
            name: z.string().optional(),
            enabled: z.boolean(),
          }),
        )
        .optional(),
    })
    .optional(),
});
const registry = z.strictObject({
  homes: z.record(
    z.string(),
    z.strictObject({
      hooks: z.record(z.string(), z.string()).optional(),
      hosted: z.literal(true).optional(),
      mcp: z
        .strictObject({
          command: z.string(),
          args: z.array(z.string()),
          env: z.record(z.string(), z.string()).optional(),
        })
        .optional(),
    }),
  ),
  skills: z.record(z.string(), z.strictObject({ hash: z.string(), homes: z.array(z.string()) })),
});
type Action = 'install' | 'remove' | 'status';

function read(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function update(file: string, before: string | undefined, after: string | undefined) {
  if (before === after) return;
  if (read(file) !== before) throw new Error('Changed during installation. Retry.');
  if (after === undefined) unlinkSync(file);
  else {
    mkdirSync(dirname(file), { recursive: true });
    writeAtomically(before === undefined ? file : realPath(file), after);
  }
}

function hash(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

// Codex merges overrides into each server and rejects a URL alongside a command.
// A disabled server gives Codex a valid table to save hosted tool approvals under.
const hostedServer = { enabled: false, url: 'http://127.0.0.1:0/mcp' };
const HOSTED_TABLE = '[mcp_servers.sessionhub_hosted]';

function serverBlock(cli: CliCommand, hosted = true) {
  const options = stringify({
    command: cli.command,
    args: [...cli.args, 'mcp'],
    env_vars: [
      'SESSIONHUB_SESSION',
      'SESSIONHUB_RUNTIME_DIR',
      'SESSIONHUB_CONFIG_DIR',
      'SESSIONHUB_STATE_DIR',
      'XDG_RUNTIME_DIR',
      'XDG_CONFIG_HOME',
      'XDG_STATE_HOME',
    ],
    tool_timeout_sec: 120,
  });
  const environment = cli.env ? '\n\n[mcp_servers.sessionhub.env]\n' + stringify(cli.env) : '';
  const companion = hosted ? '\n\n' + HOSTED_TABLE + '\n' + stringify(hostedServer) : '';
  return (
    '\n# SessionHub\n[mcp_servers.sessionhub]\n' +
    options +
    environment +
    companion +
    '\n# End SessionHub\n'
  );
}

const SERVER_TABLE = '[mcp_servers.sessionhub]';
const UNSAFE_MERGE = 'Cannot safely merge the SessionHub server.';

/** The server without its tool approvals, which Codex saves there for the user, and those. */
function splitTools(server: unknown): { core: unknown; tools: unknown } {
  if (typeof server !== 'object' || server === null) return { core: server, tools: undefined };
  const { tools, ...core } = server as Record<string, unknown>;
  return { core, tools };
}

/** The settings without the sessionhub server. */
function otherSettings({ mcp_servers, ...others }: z.infer<typeof settings>): unknown {
  const { sessionhub: _server, sessionhub_hosted: _hosted, ...servers } = mcp_servers ?? {};
  return { others, servers };
}

/** The tool approvals as tables of their own, without the headers of the tables that hold them. */
function approvalTables(name: string, tools: unknown): string {
  if (tools === undefined) return '';
  const lines = stringify({ mcp_servers: { [name]: { tools } } }).split('\n');
  const isParent = (line: string) =>
    line === '[mcp_servers]' || line === SERVER_TABLE || line === HOSTED_TABLE;
  return '\n' + lines.filter((line) => !isParent(line)).join('\n');
}

/** Which table of the sessionhub server a line opens, or null for a line that opens no table. */
function headerOf(line: string): 'server' | 'part' | 'other' | null {
  if (!line.trim().startsWith('[')) return null;
  try {
    // The table has no keys yet, so the schema of the settings could refuse it.
    const table = parse(line) as {
      mcp_servers?: { sessionhub?: object; sessionhub_hosted?: object };
    };
    const server = table.mcp_servers?.sessionhub ?? table.mcp_servers?.sessionhub_hosted;
    if (server === undefined) return 'other';
    return Object.keys(server).length ? 'part' : 'server';
  } catch {
    // A line inside a value, such as an item of a nested array.
    return null;
  }
}

/**
 * The text of a config.toml before and after the sessionhub server with its tool approvals, for a
 * file that Codex reformatted: Codex can put its own tables between the entry and the closing
 * comment. Null when no table header opens the server. The caller must check that the result
 * still holds the other settings.
 */
function aroundServer(text: string): { before: string; after: string } | null {
  const before: string[] = [];
  const after: string[] = [];
  let kept = before;
  let owned = false;
  for (const line of text.split('\n')) {
    const content = line.trim();
    if (content === '# End SessionHub') continue;
    const header = headerOf(line);
    if (header) owned = header !== 'other';
    if (header === 'server' && kept === before) {
      if (before.at(-1)?.trim() === '# SessionHub') before.pop();
      if (before.at(-1)?.trim() === '') before.pop();
      kept = after;
    }
    if (!owned || content === '' || content.startsWith('#')) kept.push(line);
  }
  if (kept === before) return null;
  return {
    before: before.length ? before.join('\n') + '\n' : '',
    after: after.join('\n'),
  };
}

function hookCommand(cli: CliCommand, event: string): string {
  const variables = Object.entries(cli.env ?? {});
  if (variables.some(([name]) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)))
    throw new Error('Invalid CLI environment variable name.');
  const words = [cli.command, ...cli.args];
  if (process.platform === 'win32') {
    // Codex runs the hook in PowerShell even when Git Bash started Codex.
    const quote = (word: string) => "'" + word.replace(/['‘’‚‛]/g, '$&$&') + "'";
    const setup = variables.map(([name, value]) => `$env:${name}=${quote(value)}; `).join('');
    return `${setup}& ${words.map(quote).join(' ')} hook codex ${event}`;
  }
  const setup = variables.map(([name, value]) => `${name}=${shellQuote(value)}`);
  return [...setup, ...words.map(shellQuote), 'hook', 'codex', event].join(' ');
}

function mergeHooks(
  raw: string | undefined,
  cli: CliCommand,
  previous: Record<string, string> | undefined,
  action: Action,
) {
  const data = hookSettings.parse(JSON.parse(raw ?? '{}'));
  const conflicts: string[] = [];
  const commands: Record<string, string> = {};
  let current = true;
  let changed = false;
  for (const event of CODEX_HOOK_EVENTS) {
    const groups = data.hooks[event] ?? [];
    const name = 'SessionHub ' + event;
    const command = hookCommand(cli, event);
    const entry = (line: string) => ({
      hooks: [{ name, type: 'command', command: line, timeout: 5 }],
    });
    if (action === 'install') commands[event] = command;
    const old = previous?.[event];
    const ours = groups.filter((group) =>
      group.hooks.some(
        (h) => h.name === name || h.command === command || (old && h.command === old),
      ),
    );
    if (ours.length > 1 || (ours[0] && (!old || !isDeepStrictEqual(ours[0], entry(old))))) {
      const problem = name + ' conflicts or was edited.';
      if (action !== 'remove') throw new Error(problem);
      if (old) commands[event] = old;
      conflicts.push(problem);
      continue;
    }
    if (!ours[0] || old !== command) current = false;
    if (action === 'status') continue;
    if (ours[0]) {
      const index = groups.indexOf(ours[0]);
      if (action === 'remove') groups.splice(index, 1);
      else groups[index] = entry(command);
      changed ||= action === 'remove' || old !== command;
    } else if (action === 'install') {
      groups.push(entry(command));
      changed = true;
    }
    if (groups.length) data.hooks[event] = groups;
    else delete data.hooks[event];
  }
  return {
    current: action === 'status' ? current : action === 'install',
    text: changed ? JSON.stringify(data, null, 2) + '\n' : undefined,
    commands,
    conflicts,
  };
}

function ownedHomes(owners: z.infer<typeof registry>): string[] {
  return [
    ...Object.keys(owners.homes),
    ...Object.values(owners.skills).flatMap((skill) => skill.homes),
  ].filter(isAbsolute);
}

export function managedCodexHomes(home = homedir()): string[] {
  try {
    const raw = read(join(home, '.agents', 'sessionhub.json'));
    if (!raw) return [];
    const owners = registry.parse(JSON.parse(raw));
    return ownedHomes(owners);
  } catch {
    // The status check for the default home reports an unreadable registry.
    return [];
  }
}

function reconcile(
  configDir: string,
  cli: CliCommand,
  action: Action,
  home: string,
): InstallStatus {
  configDir = resolve(configDir);
  const status: InstallStatus = {
    agent: 'codex',
    configDir,
    hooks: false,
    mcp: false,
    skills: false,
  };
  const problems: string[] = [];
  function attempt(file: string, work: () => boolean) {
    try {
      return work();
    } catch (error) {
      problems.push(file + ': ' + (error as Error).message);
      return false;
    }
  }

  const rollback: Array<() => void> = [];
  function writeComponent(file: string, before: string | undefined, after: string | undefined) {
    if (before === after) return;
    update(file, before, after);
    rollback.push(() => update(file, after, before));
  }

  const root = join(home, '.agents');
  const manifest = join(root, 'sessionhub.json');
  let original: string | undefined;
  let owners: z.infer<typeof registry>;
  try {
    original = read(manifest);
    owners = registry.parse(
      original === undefined ? { homes: {}, skills: {} } : JSON.parse(original),
    );
  } catch (error) {
    return { ...status, problem: manifest + ': ' + (error as Error).message };
  }
  const canonicalDir = realPathOrSame(configDir);
  const known = ownedHomes(owners);
  const key = known.includes(configDir)
    ? configDir
    : (known.find((dir) => realPathOrSame(dir) === canonicalDir) ?? configDir);
  const managed = () =>
    Object.hasOwn(owners.homes, key) ||
    Object.values(owners.skills).some((skill) => skill.homes.includes(key));
  const previouslyManaged = managed();
  const owner = owners.homes[key] ?? {};
  const config = join(configDir, 'config.toml');
  let options: z.infer<typeof settings> | undefined;
  status.mcp = attempt(config, () => {
    const raw = read(config);
    const text = raw ?? '';
    options = settings.parse(parse(text));
    const server = options.mcp_servers?.sessionhub;
    const block = serverBlock(cli);
    const previous = owner.mcp && serverBlock(owner.mcp, !!owner.hosted);
    const companion = options.mcp_servers?.sessionhub_hosted;
    const hosted = splitTools(companion);
    if (companion !== undefined && (!owner.hosted || !isDeepStrictEqual(hosted.core, hostedServer)))
      throw new Error(
        'The ' +
          HOSTED_TABLE +
          ' entry is not the one sessionhub installed. Check it before repairing.',
      );
    const serverOf = (toml: string) => settings.parse(parse(toml)).mcp_servers?.sessionhub;
    const { core, tools } = splitTools(server);
    if (server !== undefined && (!previous || !isDeepStrictEqual(core, serverOf(previous))))
      throw new Error(
        'The sessionhub MCP server in this file is not the one that sessionhub installed. ' +
          `To replace it, remove ${SERVER_TABLE} and each [mcp_servers.sessionhub.*] table from ` +
          'the file, then repair.',
      );
    const current = server !== undefined && previous === block && companion !== undefined;
    const hostedTools = owner.hosted ? hosted.tools : tools;
    if (action === 'status' && server !== undefined && !companion && owner.mcp)
      problems.push(
        'Repair Codex to share the local MCP server. Until then, each session starts its own helper.',
      );
    if (action === 'status') return current;
    if (action === 'install' && current) return true;
    if (action === 'remove' && !server && !companion) {
      delete owner.mcp;
      delete owner.hosted;
      return false;
    }
    let next = text + block;
    if (
      server &&
      previous &&
      text.includes(previous) &&
      tools === undefined &&
      hostedTools === undefined
    ) {
      const start = text.indexOf(previous);
      const before = text.slice(0, start);
      const rest = text.slice(start + previous.length);
      const separator =
        before && rest && !before.endsWith('\n') && !rest.startsWith('\n') ? '\n' : '';
      next = before + (action === 'install' ? block : separator) + rest;
    } else if (server || companion) {
      const around = aroundServer(text);
      if (!around) throw new Error(UNSAFE_MERGE);
      const approvals =
        approvalTables('sessionhub', tools) + approvalTables('sessionhub_hosted', hostedTools);
      next = around.before + (action === 'install' ? block + approvals : '') + around.after;
    }
    const result = settings.parse(parse(next));
    const merged = splitTools(result.mcp_servers?.sessionhub);
    const mergedHosted = splitTools(result.mcp_servers?.sessionhub_hosted);
    if (
      !isDeepStrictEqual(merged.core, action === 'install' ? serverOf(block) : undefined) ||
      !isDeepStrictEqual(merged.tools, action === 'install' ? tools : undefined) ||
      !isDeepStrictEqual(mergedHosted.core, action === 'install' ? hostedServer : undefined) ||
      !isDeepStrictEqual(mergedHosted.tools, action === 'install' ? hostedTools : undefined) ||
      !isDeepStrictEqual(otherSettings(result), otherSettings(options))
    )
      throw new Error(UNSAFE_MERGE);
    writeComponent(config, raw, next);
    if (action === 'install') {
      owner.mcp = cli;
      owner.hosted = true;
    } else {
      delete owner.mcp;
      delete owner.hosted;
    }
    return action === 'install';
  });

  const hooks = join(configDir, 'hooks.json');
  status.hooks = attempt(hooks, () => {
    const raw = read(hooks);
    const result = mergeHooks(raw, cli, owner.hooks, action);
    if (result.text !== undefined) writeComponent(hooks, raw, result.text);
    if (action !== 'status') {
      if (Object.keys(result.commands).length) owner.hooks = result.commands;
      else delete owner.hooks;
    }
    problems.push(...result.conflicts);
    if (result.current && options?.features?.hooks === false)
      throw new Error('Codex hooks are disabled.');
    return result.current && options !== undefined;
  });

  const installed = skills.map(([name, markdown]) => {
    const file = join(root, 'skills', name, 'SKILL.md');
    return attempt(file, () => {
      const raw = read(file);
      const record = owners.skills[name];
      if (raw !== undefined && hash(raw) !== record?.hash)
        throw new Error('Skill conflicts or was edited.');
      if (action === 'install') {
        writeComponent(file, raw, markdown);
        owners.skills[name] = {
          hash: hash(markdown),
          homes: [...new Set([...(record?.homes ?? []), key])],
        };
      } else if (action === 'remove' && record) {
        const remaining = record.homes.filter((home) => home !== key);
        if (remaining.length) record.homes = remaining;
        else {
          writeComponent(file, raw, undefined);
          delete owners.skills[name];
        }
        return false;
      }
      const present =
        action === 'install' || (raw === markdown && record?.homes.includes(key) === true);
      if (!present || !options) return false;
      const canonical = realPath(file);
      const rule = options.skills?.config?.findLast(({ name: selector, path }) => {
        if (path === undefined) return selector?.trim() === name;
        if (selector !== undefined) return false;
        try {
          return realPath(resolve(configDir, expandHome(path, home))) === canonical;
        } catch {
          return false;
        }
      });
      if (options.features?.skip_host_skill_discovery || rule?.enabled === false)
        throw new Error('Codex skill discovery is disabled.');
      return true;
    });
  });
  status.skills = installed.every(Boolean);
  if (
    action !== 'status' &&
    !attempt(manifest, () => {
      if (Object.keys(owner).length) owners.homes[key] = owner;
      else delete owners.homes[key];
      const empty = !Object.keys(owners.homes).length && !Object.keys(owners.skills).length;
      update(manifest, original, empty ? undefined : JSON.stringify(owners, null, 2) + '\n');
      return true;
    })
  ) {
    for (const undo of rollback.reverse())
      attempt(manifest, () => {
        undo();
        return true;
      });
    status.mcp = status.hooks = status.skills = false;
    status.managed = previouslyManaged;
  } else status.managed = managed();
  if (problems.length) status.problem = problems.join('\n');
  return status;
}

/**
 * Codex refuses a partial server entry. Only override a profile that already has
 * both transports, with the commands and settings that sessionhub supplied.
 */
export function hasHostedCodex(dir: string, cli: CliCommand): boolean {
  const file = readRegularFile(join(dir, 'config.toml'), 4 * 1024 * 1024, { followSymlinks: true });
  if (!file || file.truncated) return false;
  const servers = settings.parse(parse(file.bytes.toString('utf8'))).mcp_servers;
  const expected = settings.parse(parse(serverBlock(cli))).mcp_servers!;
  return (
    isDeepStrictEqual(splitTools(servers?.sessionhub).core, expected.sessionhub) &&
    isDeepStrictEqual(splitTools(servers?.sessionhub_hosted).core, hostedServer)
  );
}

/** Checks files and discovery settings for an absolute Codex home. Hook approval remains with Codex. */
export function codexStatus(dir: string, cli: CliCommand, home = homedir()): InstallStatus {
  return reconcile(dir, cli, 'status', home);
}

/** Installs each component independently and reports conflicts in problem. */
export function installCodex(dir: string, cli: CliCommand, home = homedir()): InstallStatus {
  return reconcile(dir, cli, 'install', home);
}

/** Removes managed entries for one home and preserves edits and skills used by other homes. */
export function uninstallCodex(dir: string, cli: CliCommand, home = homedir()): InstallStatus {
  return reconcile(dir, cli, 'remove', home);
}
