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
import { SKILL_MARKDOWN, SKILL_NAME } from '../agents/skill.ts';
import { writeAtomically } from '../fs/atomic-write.ts';
import { realPath, realPathOrSame } from '../fs/folders.ts';

const skills = [
  [SKILL_NAME, SKILL_MARKDOWN],
  [PROJECT_SKILL_NAME, PROJECT_SKILL_MARKDOWN],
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
      mcp: z.strictObject({ command: z.string(), args: z.array(z.string()) }).optional(),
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

function serverBlock(cli: CliCommand) {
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
  return '\n# SessionHub\n[mcp_servers.sessionhub]\n' + options + '\n# End SessionHub\n';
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
    const command = [cli.command, ...cli.args, 'hook', 'codex', event].map(shellQuote).join(' ');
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
    const previous = owner.mcp && serverBlock(owner.mcp);
    if (
      server !== undefined &&
      (!previous ||
        !text.includes(previous) ||
        !isDeepStrictEqual(server, settings.parse(parse(previous)).mcp_servers?.sessionhub))
    )
      throw new Error('SessionHub server conflicts or was edited.');
    if (action === 'status') return server !== undefined && previous === block;
    if (action === 'remove' && !server) {
      delete owner.mcp;
      return false;
    }
    let next = text + block;
    if (server && previous) {
      const start = text.indexOf(previous);
      const before = text.slice(0, start);
      const rest = text.slice(start + previous.length);
      const separator =
        before && rest && !before.endsWith('\n') && !rest.startsWith('\n') ? '\n' : '';
      next = before + (action === 'install' ? block : separator) + rest;
    }
    const after = settings.parse(parse(next));
    if (
      !isDeepStrictEqual(
        after.mcp_servers?.sessionhub,
        action === 'install' ? settings.parse(parse(block)).mcp_servers?.sessionhub : undefined,
      )
    )
      throw new Error('Cannot safely merge the SessionHub server.');
    writeComponent(config, raw, next);
    if (action === 'install') owner.mcp = { command: cli.command, args: cli.args };
    else delete owner.mcp;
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
