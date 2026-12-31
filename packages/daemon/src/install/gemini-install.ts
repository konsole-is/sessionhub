import { lstatSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isAgyExecutableName, type InstallStatus } from '@sessionhub/protocol';
import { availableAgents, shellQuote, type CliCommand } from '@sessionhub/protocol/node';
import { windowsPathEntries } from '@sessionhub/protocol/windows';
import { z } from 'zod';
import { geminiCommand, geminiHome } from '../agents/gemini-command.ts';
import { expandHome, literalFolder, nativeShellPath } from '../config.ts';
import { realPathOrNull } from '../fs/folders.ts';
import { run } from '../processes/command.ts';
import { hash, read, skills, update } from './install-files.ts';

const MCP_PERMISSION = 'mcp(sessionhub/*)';

const ownedPermission = z.strictObject({
  rule: z.string(),
  target: z.string(),
});

const registry = z.strictObject({
  hooks: z.record(z.string(), z.array(z.unknown())),
  skills: z.record(z.string(), z.string()),
  mcp: z.record(z.string(), z.unknown()).optional(),
  permissions: z.record(z.string(), ownedPermission).optional(),
});

const nativeJSON = JSON as JSON & {
  rawJSON(source: string): unknown;
  isRawJSON(value: unknown): boolean;
};

function object(value: unknown): Record<string, unknown> {
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value) ||
    nativeJSON.isRawJSON(value)
  )
    throw new Error('Expected a JSON object.');
  return value as Record<string, unknown>;
}

function parseSettings(raw: string): Record<string, unknown> {
  let parsedKeys = 0;
  const data: unknown = JSON.parse(raw, (_key, value: unknown, context?: { source?: string }) => {
    if (typeof value === 'number') {
      if (!context?.source) throw new Error('Cannot preserve the original JSON number.');
      return nativeJSON.rawJSON(context.source);
    }
    if (value !== null && typeof value === 'object' && !Array.isArray(value))
      parsedKeys += Object.keys(value).length;
    return value;
  });
  // JSON.parse keeps only the last value of a repeated key. Each colon outside a string
  // in valid JSON marks a key, even when two spellings use different escapes.
  const outsideStrings = raw.replace(/"(?:[^"\\]|\\.)*"/g, '');
  if (outsideStrings.split(':').length - 1 !== parsedKeys)
    throw new Error('Duplicate JSON keys. Remove the duplicates and retry.');
  return object(data);
}

function hooksFor(prefix: string) {
  const command = (event: string) => [
    { type: 'command', command: prefix + ' hook gemini ' + event },
  ];
  return {
    SessionStart: command('SessionStart'),
    PreInvocation: command('PreInvocation'),
    PreToolUse: [{ matcher: '.*', hooks: command('PreToolUse') }],
    PostToolUse: [{ matcher: '.*', hooks: command('PostToolUse') }],
    Stop: command('Stop'),
  };
}

function geminiRoot(configDir: string, platform = process.platform) {
  const name = (dir: string) =>
    platform === 'win32' ? basename(dir).toLowerCase() : basename(dir);
  const root = dirname(configDir);
  if (name(configDir) === 'config' && name(root) === '.gemini') return root;
}

function canonicalPath(file: string, platform: NodeJS.Platform) {
  const tail: string[] = [];
  let current = resolve(file);
  while (true) {
    const real = realPathOrNull(current);
    if (real) {
      const full = tail.length ? join(real, ...tail.reverse()) : real;
      return platform === 'win32' ? full.toLowerCase() : full;
    }
    const parent = dirname(current);
    if (parent === current) return platform === 'win32' ? file.toLowerCase() : file;
    tail.push(basename(current));
    current = parent;
  }
}

function geminiSettingsRoot(configDir: string, home: string, platform: NodeJS.Platform) {
  const root = geminiRoot(configDir, platform);
  if (root) return root;
  const defaultRoot = join(home, '.gemini');
  if (canonicalPath(configDir, platform) === canonicalPath(join(defaultRoot, 'config'), platform))
    return defaultRoot;
}

export function geminiInstallKey(
  configDir: string,
  env = process.env,
  platform = process.platform,
) {
  const home = geminiHome(env, platform);
  const resolved = resolve(expandHome(configDir, home));
  const settingsRoot = geminiSettingsRoot(resolved, home, platform);
  return (
    canonicalPath(resolved, platform) +
    '\0' +
    (settingsRoot ? canonicalPath(settingsRoot, platform) : '')
  );
}

const format = (data: unknown) => JSON.stringify(data, null, 2) + '\n';

/** Repairs or removes only entries that still match the last install. Conflicts appear in problem. */
export function geminiSetup(
  configDir: string,
  cli: CliCommand,
  action: 'install' | 'status' | 'remove',
  {
    env = process.env,
    platform = process.platform,
  }: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform } = {},
): InstallStatus {
  const home = geminiHome(env, platform);
  configDir = resolve(expandHome(configDir, home));
  const status: InstallStatus = {
    agent: 'gemini',
    configDir,
    hooks: false,
    mcp: false,
    skills: false,
    managed: false,
  };
  const manifest = join(configDir, '.sessionhub.json');
  const linkedManifest = () => lstatSync(manifest, { throwIfNoEntry: false })?.isSymbolicLink();
  const linkProblem =
    'The ownership record is a symbolic link. Restore the original file and retry.';
  let original: string | undefined;
  let owned: z.infer<typeof registry>;
  try {
    if (linkedManifest()) return { ...status, problem: manifest + ': ' + linkProblem };
    original = read(manifest);
    owned = registry.parse(
      original === undefined ? { hooks: {}, skills: {} } : parseSettings(original),
    );
  } catch {
    return { ...status, problem: manifest + ' could not be read. Correct the file and retry.' };
  }
  const managed = () =>
    Boolean(
      owned.mcp ||
      Object.keys(owned.permissions ?? {}).length ||
      Object.keys(owned.hooks).length ||
      Object.keys(owned.skills).length,
    );
  status.managed = managed();
  const problems: string[] = [];
  const changes: { file: string; before: string | undefined; after: string | undefined }[] = [];
  const skillRoot = join(configDir, 'skills');
  function checkSkillPath(file: string) {
    if (dirname(dirname(file)) !== skillRoot) return;
    for (const part of [skillRoot, dirname(file), file]) {
      if (lstatSync(part, { throwIfNoEntry: false })?.isSymbolicLink())
        throw new Error(
          'The skill path contains a symbolic link. Restore the original path and retry.',
        );
    }
  }

  function inspect(file: string, check: (raw: string | undefined) => boolean) {
    try {
      checkSkillPath(file);
      return check(read(file));
    } catch (error) {
      problems.push(
        file +
          ': ' +
          (error instanceof SyntaxError
            ? 'Invalid JSON. Correct it and retry.'
            : (error as Error).message),
      );
      return false;
    }
  }

  const hooks = join(configDir, 'hooks.json');
  status.hooks = inspect(hooks, (raw) => {
    const data = parseSettings(raw ?? '{}');
    const entries = data.sessionhub === undefined ? {} : object(data.sessionhub);
    if (action !== 'remove' && entries.enabled === false)
      throw new Error('The sessionhub hook group is disabled. Set enabled to true to use it.');
    if (data.sessionhub !== undefined && !Object.keys(owned.hooks).length)
      throw new Error('The sessionhub hook group already exists.');
    let current = true;
    let changed =
      action === 'remove' && data.sessionhub !== undefined && !Object.keys(entries).length;
    const prefix = action === 'remove' ? '' : geminiCommand(cli, platform);
    for (const [event, wanted] of Object.entries(hooksFor(prefix))) {
      const entry = entries[event];
      if (entry !== undefined && !isDeepStrictEqual(entry, owned.hooks[event])) {
        problems.push(hooks + ': ' + event + ' conflicts or was edited.');
        current = false;
        continue;
      }
      if (action === 'install') {
        changed ||= !isDeepStrictEqual(entry, wanted);
        entries[event] = owned.hooks[event] = wanted;
      } else if (action === 'remove') {
        changed ||= entry !== undefined;
        delete entries[event];
        delete owned.hooks[event];
      } else if (!isDeepStrictEqual(entry, wanted)) current = false;
    }
    if (changed) {
      if (Object.keys(entries).length) data.sessionhub = entries;
      else delete data.sessionhub;
      changes.push({ file: hooks, before: raw, after: format(data) });
    }
    return current && action !== 'remove';
  });

  const mcp = join(configDir, 'mcp_config.json');
  status.mcp = inspect(mcp, (raw) => {
    const data = parseSettings(raw || '{}');
    const servers = data.mcpServers === undefined ? {} : object(data.mcpServers);
    const entry = servers.sessionhub;
    if (entry !== undefined && !isDeepStrictEqual(entry, owned.mcp))
      throw new Error('The sessionhub server conflicts or was edited.');
    const wanted = { ...cli, args: [...cli.args, 'mcp', '--agent', 'gemini'], disabled: false };
    if (action === 'status') return isDeepStrictEqual(entry, wanted);
    if (action === 'install') {
      if (isDeepStrictEqual(entry, wanted)) return true;
      data.mcpServers = servers;
      servers.sessionhub = owned.mcp = wanted;
    } else {
      delete owned.mcp;
      if (entry === undefined) return false;
      delete servers.sessionhub;
    }
    changes.push({ file: mcp, before: raw, after: format(data) });
    return action === 'install';
  });

  const root = geminiSettingsRoot(configDir, home, platform);
  let permission = false;
  if (!root) {
    if (action !== 'remove')
      problems.push(
        configDir +
          ': Cannot locate antigravity-cli/settings.json. Allow ' +
          MCP_PERMISSION +
          ' in Antigravity CLI settings.',
      );
  } else if (action !== 'install' || status.mcp) {
    const settingsFile = join(root, 'antigravity-cli', 'settings.json');
    const profilePath = join(canonicalPath(root, platform), 'antigravity-cli', 'settings.json');
    const profileKey = platform === 'win32' ? profilePath.toLowerCase() : profilePath;
    const targetKey = canonicalPath(settingsFile, platform);
    const clearOwnedPermission = () => {
      if (!owned.permissions) return;
      delete owned.permissions[profileKey];
      if (!Object.keys(owned.permissions).length) delete owned.permissions;
    };
    permission = inspect(settingsFile, (raw) => {
      if (raw === undefined && action !== 'install') {
        if (action === 'remove') clearOwnedPermission();
        return false;
      }
      const data = parseSettings(raw ?? '{}');
      const permissions = data.permissions === undefined ? {} : object(data.permissions);
      if (permissions.allow !== undefined && !Array.isArray(permissions.allow))
        throw new Error('Expected permissions.allow to be an array.');
      const allow = permissions.allow ? [...permissions.allow] : [];
      const has = allow.includes(MCP_PERMISSION);
      if (action === 'status') return has;
      if (action === 'install') {
        if (has) return true;
        allow.push(MCP_PERMISSION);
        permissions.allow = allow;
        data.permissions = permissions;
        owned.permissions = {
          ...owned.permissions,
          [profileKey]: { rule: MCP_PERMISSION, target: targetKey },
        };
      } else {
        const entry = owned.permissions?.[profileKey];
        const ours =
          entry?.rule === MCP_PERMISSION &&
          (entry.target === targetKey || targetKey === profileKey);
        clearOwnedPermission();
        if (!ours || !has) return false;
        const kept = allow.filter((item) => item !== MCP_PERMISSION);
        if (kept.length) permissions.allow = kept;
        else delete permissions.allow;
        if (Object.keys(permissions).length) data.permissions = permissions;
        else delete data.permissions;
      }
      changes.push({
        file: settingsFile,
        before: raw,
        after: format(data),
      });
      return action === 'install';
    });
  }
  status.mcp &&= permission;

  const installed = skills.map(([name, markdown]) => {
    const file = join(skillRoot, name, 'SKILL.md');
    return inspect(file, (raw) => {
      if (raw !== undefined && hash(raw) !== owned.skills[name])
        throw new Error('Skill conflicts or was edited.');
      if (action === 'status') return raw === markdown;
      const after = action === 'install' ? markdown : undefined;
      if (raw !== after) changes.push({ file, before: raw, after });
      if (action === 'install') owned.skills[name] = hash(markdown);
      else delete owned.skills[name];
      return action === 'install';
    });
  });
  status.skills = installed.every(Boolean);
  if (action !== 'remove') {
    const skillOverrideRoot = root ?? join(home, '.gemini');
    for (const folder of ['antigravity-cli/skills', 'skills']) {
      for (const [name, markdown] of skills) {
        const file = join(skillOverrideRoot, folder, name, 'SKILL.md');
        const compatible = inspect(file, (raw) => {
          if (raw !== undefined && raw !== markdown)
            throw new Error('Antigravity loads this skill instead of the Sessionhub copy.');
          return true;
        });
        if (!compatible) status.skills = false;
      }
    }
  }

  if (action !== 'status') {
    changes.push({
      file: manifest,
      before: original,
      after: managed() ? format(owned) : undefined,
    });
    const written: typeof changes = [];
    for (const change of changes) {
      try {
        if (change.file === manifest && linkedManifest()) throw new Error(linkProblem);
        checkSkillPath(change.file);
        update(change.file, change.before, change.after);
        written.push(change);
      } catch (error) {
        problems.push(change.file + ': ' + (error as Error).message);
        for (const { file, before, after } of written.reverse()) {
          try {
            checkSkillPath(file);
            update(file, after, before);
          } catch {
            problems.push('Could not restore ' + file);
          }
        }
        return {
          ...geminiSetup(configDir, cli, 'status', { env, platform }),
          problem: problems.join('\n'),
        };
      }
    }
  }
  status.managed = managed();
  if (problems.length) status.problem = problems.join('\n');
  return status;
}

export function geminiSearchPath(
  searchPath: string,
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (!searchPath) return '';
  const windows = platform === 'win32';
  const nativeList =
    /^"?[a-z]:[\\/]/i.test(searchPath) ||
    (searchPath.includes(';') && !/^"?\/(?!\/)/.test(searchPath));
  const dirs = windows
    ? windowsPathEntries(searchPath, nativeList ? ';' : ':')
    : searchPath.split(':');
  if (dirs.some((dir) => dir.startsWith('~') || !literalFolder(dir, undefined, platform)))
    return null;
  return dirs
    .map((dir) => {
      const native = nativeShellPath(dir, platform);
      return windows && native.includes(';') ? '"' + native + '"' : native;
    })
    .join(windows ? ';' : ':');
}

/** A missing executable has no login status. A failed check leaves the login status unknown. */
export async function geminiAvailability(
  env: NodeJS.ProcessEnv,
  configDir?: string,
  executable: string | null = 'agy',
  searchPath?: string | null,
): Promise<Pick<InstallStatus, 'available' | 'auth' | 'loginHome' | 'loginCommand'>> {
  if (executable === null || searchPath === null) return {};
  let loginCommand = executable === 'agy' ? undefined : shellQuote(executable);
  if (searchPath !== undefined) {
    if (searchPath === '' && isAgyExecutableName(executable))
      return { available: false, ...(loginCommand && { loginCommand }) };
    const path = geminiSearchPath(searchPath);
    if (path === null) return {};
    env = { ...env, PATH: path };
    loginCommand = `env PATH=${shellQuote(searchPath)} ${shellQuote(executable)}`;
  }
  const command = loginCommand ? { loginCommand } : {};
  const root = configDir && geminiRoot(configDir);
  const variable = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
  let loginHome: InstallStatus['loginHome'];
  if (root && dirname(root) !== env[variable]) {
    loginHome = { variable, path: dirname(root) };
    env = { ...env, [variable]: loginHome.path };
  }
  if (executable === 'agy' && !availableAgents(env).includes('gemini'))
    return { ...command, available: false };
  try {
    await run(executable, ['login', '--status'], { env, timeout: 3000, killSignal: 'SIGKILL' });
    return { ...command, available: true, auth: 'signed-in' };
  } catch (error) {
    const code = (error as { code?: string | number }).code;
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EACCES' || code === 'EPERM')
      return { ...command, available: false };
    return {
      ...command,
      available: true,
      auth: code === 1 ? 'signed-out' : 'unknown',
      loginHome,
    };
  }
}
