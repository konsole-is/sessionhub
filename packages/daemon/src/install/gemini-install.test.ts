import { execSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { writeProgram } from '../../test/fake-program.ts';
import { waitingFifo } from '../../test/helpers.ts';
import { installCodex } from './codex-install.ts';
import { geminiAvailability, geminiSearchPath, geminiSetup } from './gemini-install.ts';

const cli = { command: 'sessionhub', args: [] };
let home: string;
let config: string;
let hooks: string;
let mcp: string;
let settings: string;
const skill = (name = 'sessionhub') => join(config, 'skills', name, 'SKILL.md');
const read = (file: string) => readFileSync(file, 'utf8');
const json = (file: string) => JSON.parse(read(file));

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'gemini-'));
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  config = join(home, '.gemini', 'config');
  hooks = join(config, 'hooks.json');
  mcp = join(config, 'mcp_config.json');
  settings = join(home, '.gemini', 'antigravity-cli', 'settings.json');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

it('leaves status read-only and registers native hooks, stdio and personal skills once', () => {
  expect(geminiSetup(config, cli, 'status')).toMatchObject({
    managed: false,
    hooks: false,
    mcp: false,
    skills: false,
  });
  expect(existsSync(config)).toBe(false);
  expect(existsSync(settings)).toBe(false);
  const ready = { managed: true, hooks: true, mcp: true, skills: true };
  expect(geminiSetup(config, cli, 'install')).toMatchObject(ready);
  const prefix =
    process.platform === 'win32'
      ? 'set "NoDefaultCurrentDirectoryInExePath=1" && "sessionhub"'
      : 'sessionhub';
  const command = (event: string) => [
    { type: 'command', command: prefix + ' hook gemini ' + event },
  ];
  expect(json(hooks)).toEqual({
    sessionhub: {
      SessionStart: command('SessionStart'),
      PreInvocation: command('PreInvocation'),
      PreToolUse: [{ matcher: '.*', hooks: command('PreToolUse') }],
      PostToolUse: [{ matcher: '.*', hooks: command('PostToolUse') }],
      Stop: command('Stop'),
    },
  });
  expect(json(mcp).mcpServers.sessionhub).toMatchObject({
    command: 'sessionhub',
    args: ['mcp', '--agent', 'gemini'],
  });
  expect(json(settings)).toEqual({
    permissions: {
      allow: ['mcp(sessionhub/*)'],
    },
  });
  expect(existsSync(join(home, '.agents'))).toBe(false);
  const files = [
    hooks,
    mcp,
    settings,
    skill(),
    skill('sessionhub-project'),
    skill('sessionhub-review'),
    join(config, '.sessionhub.json'),
  ];
  const before = files.map(read);
  expect(geminiSetup(config, cli, 'install')).toMatchObject(ready);
  expect(files.map(read)).toEqual(before);
  expect(geminiSetup(config, cli, 'status')).toMatchObject(ready);
});

it('accepts a zero-byte MCP file and repairs missing components and stale CLI paths', () => {
  mkdirSync(config, { recursive: true });
  writeFileSync(mcp, '');
  const app = {
    command: '/app with spaces/cli',
    args: ['/cli.js'],
    env: { ELECTRON_RUN_AS_NODE: '1' },
  };
  expect(geminiSetup(config, cli, 'install').mcp).toBe(true);
  unlinkSync(skill());
  expect(geminiSetup(config, app, 'status')).toMatchObject({
    managed: true,
    hooks: false,
    mcp: false,
    skills: false,
  });
  expect(geminiSetup(config, app, 'install')).toMatchObject({
    hooks: true,
    mcp: true,
    skills: true,
  });
  expect(json(mcp).mcpServers.sessionhub).toMatchObject({
    ...app,
    args: ['/cli.js', 'mcp', '--agent', 'gemini'],
  });
  expect(json(hooks).sessionhub.Stop[0].command).toContain(
    process.platform === 'win32'
      ? '"/app with spaces/cli" "/cli.js" hook gemini Stop'
      : "ELECTRON_RUN_AS_NODE=1 '/app with spaces/cli' /cli.js hook gemini Stop",
  );
  const current = json(hooks);
  delete current.sessionhub.Stop;
  writeFileSync(hooks, JSON.stringify(current));
  expect(geminiSetup(config, app, 'status').hooks).toBe(false);
  expect(geminiSetup(config, app, 'install').hooks).toBe(true);
});

it('repairs POSIX hooks on Windows and leaves the MCP arguments intact', () => {
  const app = {
    command: "C:\\Program Files (x86)\\O'Brien & Co\\Sessionhub.exe",
    args: ['C:\\Program Files (x86)\\Sessionhub\\cli.js'],
    env: { ELECTRON_RUN_AS_NODE: '1' },
  };
  expect(geminiSetup(config, app, 'install', { platform: 'linux' }).hooks).toBe(true);
  const originalMcp = read(mcp);
  expect(geminiSetup(config, app, 'status', { platform: 'win32' }).hooks).toBe(false);
  expect(geminiSetup(config, app, 'install', { platform: 'win32' }).hooks).toBe(true);
  const installed = json(hooks).sessionhub;
  for (const event of ['SessionStart', 'PreInvocation', 'PreToolUse', 'PostToolUse', 'Stop']) {
    const entry = installed[event][0];
    expect((entry.hooks?.[0] ?? entry).command).toBe(
      'set "NoDefaultCurrentDirectoryInExePath=1" && set "ELECTRON_RUN_AS_NODE=1" && ' +
        `"${app.command}" "${app.args[0]}" hook gemini ${event}`,
    );
  }
  expect(read(mcp)).toBe(originalMcp);
  expect(geminiSetup(config, app, 'status', { platform: 'win32' }).hooks).toBe(true);
});

it.each(['bad" & echo extra', 'two\nlines', '%PATH%'])(
  'reports a setup error when cmd.exe cannot safely quote %j',
  (value) => {
    const result = geminiSetup(config, { ...cli, args: [value] }, 'install', { platform: 'win32' });
    expect(result.hooks).toBe(false);
    expect(result.problem).toContain('cmd.exe');
    expect(existsSync(hooks)).toBe(false);
  },
);

it.skipIf(process.platform !== 'win32')(
  'passes hook input, arguments and environment through cmd.exe',
  () => {
    const script = join(home, "O'Brien & Co (test).cjs");
    writeFileSync(
      script,
      `const input = require('node:fs').readFileSync(0, 'utf8');
       console.log(JSON.stringify([process.env.ELECTRON_RUN_AS_NODE, process.argv.slice(2), input]));`,
    );
    const app = { command: process.execPath, args: [script], env: { ELECTRON_RUN_AS_NODE: '1' } };
    expect(geminiSetup(config, app, 'install').hooks).toBe(true);
    const output = execSync(json(hooks).sessionhub.Stop[0].command, {
      input: '{}',
      encoding: 'utf8',
      timeout: 10000,
    });
    expect(JSON.parse(output)).toEqual(['1', ['hook', 'gemini', 'Stop'], '{}']);
  },
);

it('keeps unrelated hooks, servers and edited skills on repair and removal', () => {
  mkdirSync(config, { recursive: true });
  const otherHooks = { tool: { Stop: [{ type: 'command', command: 'other' }] } };
  const otherMcp = { mcpServers: { tool: { command: 'other' } }, options: { key: true } };
  writeFileSync(hooks, JSON.stringify(otherHooks));
  writeFileSync(mcp, JSON.stringify(otherMcp));
  geminiSetup(config, cli, 'install');
  writeFileSync(skill(), 'my edits');
  for (const action of ['status', 'install', 'remove'] as const) {
    expect(geminiSetup(config, cli, action).problem).toContain('SKILL.md');
    expect(read(skill())).toBe('my edits');
  }
  expect(existsSync(skill('sessionhub-project'))).toBe(false);
  expect(json(hooks)).toEqual(otherHooks);
  expect(json(mcp)).toEqual(otherMcp);
});

it('never takes ownership of a matching entry already in place', () => {
  mkdirSync(config, { recursive: true });
  const original = JSON.stringify({
    mcpServers: {
      sessionhub: { command: 'sessionhub', args: ['mcp', '--agent', 'gemini'], disabled: false },
    },
  });
  writeFileSync(mcp, original);
  expect(geminiSetup(config, cli, 'install').problem).toContain('mcp_config.json');
  geminiSetup(config, cli, 'remove');
  expect(read(mcp)).toBe(original);
});

it('uses the Windows profile for Gemini setup and leaves explicit paths alone', () => {
  const options = {
    platform: 'win32',
    env: { HOME: join(home, 'git'), USERPROFILE: home },
  } as const;
  const dir = '~/.gemini/config';
  expect(geminiSetup(dir, cli, 'status', options).configDir).toBe(config);
  expect(geminiSetup(dir, cli, 'install', options).hooks).toBe(true);
  expect(geminiSetup(config, cli, 'status', options).hooks).toBe(true);
  const explicit = join(options.env.HOME, 'custom');
  const explicitResult = geminiSetup(explicit, cli, 'install', options);
  expect(explicitResult.configDir).toBe(explicit);
  expect(explicitResult.mcp).toBe(false);
  expect(explicitResult.problem).toContain('antigravity-cli/settings.json');
  expect(geminiSetup(dir, cli, 'remove', options).managed).toBe(false);
  expect(json(hooks).sessionhub).toBeUndefined();
  expect(json(settings)).toEqual({});
  expect(json(join(explicit, 'hooks.json')).sessionhub).toBeDefined();
  expect(existsSync(join(options.env.HOME, 'antigravity-cli', 'settings.json'))).toBe(false);
});

it('uses the selected Windows profile for skills with mixed-case Gemini folder names', () => {
  const root = join(home, 'work', '.GEMINI');
  const override = join(root, 'skills', 'sessionhub');
  mkdirSync(override, { recursive: true });
  const file = join(override, 'SKILL.md');
  writeFileSync(file, 'owner copy');
  const result = geminiSetup(join(root, 'Config'), cli, 'install', { platform: 'win32' });
  expect(result.skills).toBe(false);
  expect(result.problem).toContain(file);
});

it('checks higher-priority skills beside the selected Gemini profile', () => {
  const root = join(home, 'work', '.gemini');
  const override = join(root, 'skills', 'sessionhub');
  mkdirSync(override, { recursive: true });
  const file = join(override, 'SKILL.md');
  writeFileSync(file, 'owner copy');
  const result = geminiSetup(join(root, 'config'), cli, 'install');
  expect(result.skills).toBe(false);
  expect(result.problem).toContain(file);
  expect(read(file)).toBe('owner copy');
  expect(geminiSetup(config, cli, 'install').skills).toBe(true);
});

it('removes an empty hook group left by a partial installation so Connect can run again', () => {
  geminiSetup(config, cli, 'install');
  const other = { tool: { Stop: [{ type: 'command', command: 'other' }] } };
  writeFileSync(hooks, JSON.stringify({ ...other, sessionhub: {} }));
  unlinkSync(mcp);
  unlinkSync(skill());
  expect(geminiSetup(config, cli, 'remove')).toMatchObject({ managed: false });
  expect(json(hooks)).toEqual(other);
  expect(existsSync(join(config, '.sessionhub.json'))).toBe(false);
  expect(geminiSetup(config, cli, 'install')).toMatchObject({
    hooks: true,
    mcp: true,
    skills: true,
  });
});

it('preserves an empty hook group without an ownership record', () => {
  mkdirSync(config, { recursive: true });
  const original = '{"sessionhub":{}}';
  writeFileSync(hooks, original);
  expect(geminiSetup(config, cli, 'install').problem).toContain('already exists');
  geminiSetup(config, cli, 'remove');
  expect(read(hooks)).toBe(original);
});

it('reports a disabled hook group and removes only the owned events', () => {
  geminiSetup(config, cli, 'install');
  const current = json(hooks);
  current.sessionhub.enabled = false;
  writeFileSync(hooks, JSON.stringify(current));
  for (const action of ['status', 'install'] as const) {
    const status = geminiSetup(config, cli, action);
    expect(status.hooks).toBe(false);
    expect(status.problem).toContain('disabled');
    expect(json(hooks)).toEqual(current);
  }
  expect(geminiSetup(config, cli, 'remove').problem).toBeUndefined();
  expect(json(hooks)).toEqual({ sessionhub: { enabled: false } });
});

it.each([
  ['antigravity-cli/skills', 'sessionhub'],
  ['skills', 'sessionhub-project'],
  ['skills', 'sessionhub-review'],
])('reports a conflicting skill in %s/%s without changing it', (folder, name) => {
  geminiSetup(config, cli, 'install');
  const dir = join(home, '.gemini', folder, name);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'SKILL.md');
  const original = read(skill(name));
  writeFileSync(file, original);
  expect(geminiSetup(config, cli, 'status').skills).toBe(true);
  const edited = original + '\nMy changes\n';
  writeFileSync(file, edited);
  for (const action of ['status', 'install'] as const) {
    const result = geminiSetup(config, cli, action);
    expect(result.skills).toBe(false);
    expect(result.problem).toContain(file);
    expect(read(file)).toBe(edited);
  }
  expect(geminiSetup(config, cli, 'remove').problem).toBeUndefined();
  expect(read(file)).toBe(edited);
  expect(existsSync(skill(name))).toBe(false);
});

it('preserves edits to the Sessionhub server and hook commands', () => {
  geminiSetup(config, cli, 'install');
  const current = json(hooks);
  current.sessionhub.Stop[0].command = 'my command';
  writeFileSync(hooks, JSON.stringify(current));
  const servers = json(mcp);
  servers.mcpServers.sessionhub.disabled = true;
  writeFileSync(mcp, JSON.stringify(servers));
  for (const action of ['status', 'install', 'remove'] as const) {
    const status = geminiSetup(config, cli, action);
    expect(status.problem).toContain('hooks.json');
    expect(status.problem).toContain('mcp_config.json');
    expect(json(hooks).sessionhub.Stop[0].command).toBe('my command');
    expect(json(mcp)).toEqual(servers);
  }
  expect(json(hooks).sessionhub.SessionStart).toBeUndefined();
});

it.each([
  ['hooks.json', '{"tool":{"Stop":[{"command":"one","c\\u006fmmand":"two"}]}}'],
  ['mcp_config.json', '{"mcpServers":{"other":{"command":"other"}},"mcpServers":{}}'],
  ['.sessionhub.json', '{"hooks":{},"skills":{"sessionhub":"hash"},"skills":{}}'],
  ['hooks.json', '{'],
  ['hooks.json', '[]'],
  ['hooks.json', '{"sessionhub":null}'],
  ['mcp_config.json', ' '],
  ['mcp_config.json', '{"mcpServers":[]}'],
  ['mcp_config.json', '{"mcpServers":{"sessionhub":null}}'],
])('preserves invalid or conflicting %s with %j', (name, original) => {
  mkdirSync(config, { recursive: true });
  const file = join(config, name);
  writeFileSync(file, original);
  for (const action of ['install', 'status', 'remove'] as const) {
    const status = geminiSetup(config, cli, action);
    expect(read(file)).toEqual(original);
    expect(status.problem).toContain(name);
  }
});

it('distinguishes Git Bash paths with literal semicolons from native Windows lists', () => {
  const expected = '"C:\\Program; Files\\bin";D:\\tools';
  expect(geminiSearchPath('/c/Program; Files/bin:/d/tools', 'win32')).toBe(expected);
  expect(geminiSearchPath('"/c/Program; Files/bin":/d/tools', 'win32')).toBe(expected);
  expect(geminiSearchPath('"/c":/d/tools', 'win32')).toBe('C:\\;D:\\tools');
  expect(geminiSearchPath('C:\\bin;D:\\tools', 'win32')).toBe('C:\\bin;D:\\tools');
  expect(geminiSearchPath(expected, 'win32')).toBe(expected);
  expect(geminiSearchPath('/c/Program; Files/bin', 'win32')).toBe('"C:\\Program; Files\\bin"');
  expect(geminiSearchPath('/c/tools:$PATH', 'win32')).toBeNull();
});

it('checks sign-in through a PATH folder containing a semicolon and a space', async () => {
  const dir = join(home, 'Antigravity; CLI');
  mkdirSync(dir);
  const windows = process.platform === 'win32';
  if (windows) {
    writeFileSync(
      join(dir, 'agy.cmd'),
      '@if "%~1"=="login" if "%~2"=="--status" if "%~3"=="" exit /b 1\r\n@exit /b 3\r\n',
    );
  } else {
    writeProgram(
      dir,
      'agy',
      '[ "$#" = 2 ] && [ "$1" = login ] && [ "$2" = --status ] || exit 3\nexit 1',
    );
  }
  const path = [windows ? '"' + dir + '"' : dir, home].join(delimiter);
  const env = { ...process.env, PATH: path };
  const expected = { available: true, auth: 'signed-out' };
  expect(await geminiAvailability(env)).toMatchObject(expected);
  expect(await geminiAvailability({ ...env, PATH: home }, undefined, 'agy', path)).toMatchObject(
    expected,
  );
  if (windows) {
    const gitPath = [dir, home]
      .map((folder) => folder.replaceAll('\\', '/').replace(/^([a-z]):/i, '/$1'))
      .join(':');
    expect(
      await geminiAvailability({ ...env, PATH: home }, undefined, 'agy', gitPath),
    ).toMatchObject(expected);
  }
});

it('distinguishes missing Antigravity from the old Gemini CLI', async () => {
  writeProgram(home, 'gemini', 'exit 0');
  expect(await geminiAvailability({ PATH: home, HOME: home })).toEqual({ available: false });
});

it.each([
  [0, 'signed-in'],
  [1, 'signed-out'],
  [2, 'unknown'],
])('reports login status for exit %i', async (code, auth) => {
  writeProgram(home, 'agy', '[ "$*" = "login --status" ] || exit 3\nexit ' + code);
  expect(
    await geminiAvailability({
      ...process.env,
      PATH: home + delimiter + process.env.PATH,
      HOME: home,
    }),
  ).toEqual({ available: true, auth });
});

it('does not replace settings when the ownership record is unreadable', () => {
  geminiSetup(config, cli, 'install');
  const before = [hooks, mcp, skill()].map(read);
  writeFileSync(join(config, '.sessionhub.json'), '{');
  const next = { command: 'new', args: [] };
  for (const action of ['install', 'remove'] as const) {
    expect(geminiSetup(config, next, action).problem).toContain('.sessionhub.json');
    expect([hooks, mcp, skill()].map(read)).toEqual(before);
  }
});

it('preserves invalid UTF-8 bytes even inside an otherwise valid JSON string', () => {
  mkdirSync(config, { recursive: true });
  const raw = Buffer.concat([Buffer.from('{"name":"'), Buffer.from([0xff]), Buffer.from('"}')]);
  writeFileSync(mcp, raw);
  expect(geminiSetup(config, cli, 'install').problem).toContain('mcp_config.json');
  expect(readFileSync(mcp)).toEqual(raw);
});

it.skipIf(process.platform === 'win32')('leaves a dangling settings link in place', () => {
  mkdirSync(config, { recursive: true });
  symlinkSync('missing.json', hooks);
  for (const action of ['status', 'install', 'remove'] as const) {
    const status = geminiSetup(config, cli, action);
    expect.soft(status.problem).toContain('hooks.json');
    expect(readlinkSync(hooks)).toBe('missing.json');
  }
  expect(existsSync(join(config, 'missing.json'))).toBe(false);
});

it('preserves strings that contain JSON keys and colons', () => {
  mkdirSync(config, { recursive: true });
  const other = { command: 'echo', args: ['{"key":1,"key":2}', 'C:\\path\\', '":'] };
  writeFileSync(mcp, JSON.stringify({ mcpServers: { other } }));
  expect(geminiSetup(config, cli, 'install').mcp).toBe(true);
  expect(json(mcp).mcpServers.other).toEqual(other);
});

it
  .skipIf(process.platform === 'win32')
  .each(['skills', 'skills/sessionhub', 'skills/sessionhub/SKILL.md'])(
  'keeps the Codex skill when %s becomes a symbolic link',
  (part) => {
    installCodex(join(home, '.codex'), cli, home);
    geminiSetup(config, cli, 'install');
    const target = join(home, '.agents', part);
    const codexSkill = join(home, '.agents', 'skills', 'sessionhub', 'SKILL.md');
    const before = read(codexSkill);
    const link = join(config, part);
    renameSync(link, join(home, 'saved'));
    symlinkSync(target, link);
    for (const action of ['status', 'install', 'remove'] as const) {
      const status = geminiSetup(config, cli, action);
      expect.soft(status.skills).toBe(false);
      expect.soft(status.problem).toContain(link);
      expect(read(codexSkill)).toEqual(before);
      expect(readlinkSync(link)).toEqual(target);
    }
  },
);

it.each(['9007199254740993', '0.1234567890123456789', '1e400', '-0'])(
  'keeps the exact numeric value %s in unrelated settings',
  (number) => {
    mkdirSync(config, { recursive: true });
    writeFileSync(mcp, '{"options":{"id":' + number + '}}');
    for (const action of ['install', 'remove'] as const) {
      expect(geminiSetup(config, cli, action).problem).toBeUndefined();
      expect(read(mcp).replace(/\s/g, '')).toContain('"id":' + number + '}');
    }
  },
);

it.skipIf(process.platform === 'win32')(
  'reports the MCP file without opening a named pipe',
  async () => {
    mkdirSync(config, { recursive: true });
    const { fifo, opened } = waitingFifo();
    symlinkSync(fifo, mcp);
    const status = geminiSetup(config, cli, 'status');
    expect(await opened()).toBe(false);
    expect(status.problem).toContain(mcp);
  },
);

it.skipIf(process.platform === 'win32').each(['status', 'install', 'remove'] as const)(
  'reports a linked ownership record during %s without changing files',
  (action) => {
    geminiSetup(config, cli, 'install');
    const manifest = join(config, '.sessionhub.json');
    const target = join(home, 'record');
    renameSync(manifest, target);
    symlinkSync(target, manifest);
    const files = [hooks, mcp, settings, skill(), target];
    const before = files.map(read);
    const result = geminiSetup(config, { command: 'new', args: [] }, action);
    expect.soft(result.problem).toContain(manifest);
    expect(readlinkSync(manifest)).toBe(target);
    expect(files.map(read)).toEqual(before);
  },
);

it('merges and removes only the Sessionhub MCP permission while preserving other CLI settings', () => {
  mkdirSync(join(home, '.gemini', 'antigravity-cli'), { recursive: true });
  const other = {
    model: 'gemini-pro',
    statusLine: { type: 'command', command: 'echo ok' },
    permissions: {
      allow: ['command(git)'],
      deny: ['command(sudo)'],
    },
  };
  writeFileSync(settings, JSON.stringify(other));
  expect(geminiSetup(config, cli, 'install')).toMatchObject({
    managed: true,
    hooks: true,
    mcp: true,
    skills: true,
  });
  expect(json(settings)).toEqual({
    ...other,
    permissions: {
      allow: ['command(git)', 'mcp(sessionhub/*)'],
      deny: ['command(sudo)'],
    },
  });
  expect(geminiSetup(config, cli, 'remove')).toMatchObject({
    managed: false,
    hooks: false,
    mcp: false,
    skills: false,
  });
  expect(json(settings)).toEqual(other);
});

it('reports missing MCP permission on status and repairs it without touching unrelated files', () => {
  geminiSetup(config, cli, 'install');
  unlinkSync(settings);
  expect(geminiSetup(config, cli, 'status')).toMatchObject({
    managed: true,
    hooks: true,
    mcp: false,
    skills: true,
  });
  expect(geminiSetup(config, cli, 'install')).toMatchObject({
    managed: true,
    hooks: true,
    mcp: true,
    skills: true,
  });
  expect(json(settings)).toEqual({ permissions: { allow: ['mcp(sessionhub/*)'] } });
});

it('removes Gemini setup cleanly when Antigravity CLI settings were deleted', () => {
  geminiSetup(config, cli, 'install');
  unlinkSync(settings);
  expect(geminiSetup(config, cli, 'remove')).toMatchObject({
    managed: false,
    hooks: false,
    mcp: false,
    skills: false,
  });
  expect(existsSync(settings)).toBe(false);
  expect(existsSync(join(config, '.sessionhub.json'))).toBe(false);
});

it('accepts an existing user-configured MCP permission without taking ownership', () => {
  mkdirSync(join(home, '.gemini', 'antigravity-cli'), { recursive: true });
  const original = JSON.stringify({ permissions: { allow: ['mcp(sessionhub/*)'] } });
  writeFileSync(settings, original);
  expect(geminiSetup(config, cli, 'install')).toMatchObject({
    managed: true,
    hooks: true,
    mcp: true,
    skills: true,
  });
  expect(read(settings)).toBe(original);
  expect(geminiSetup(config, cli, 'remove')).toMatchObject({ managed: false });
  expect(read(settings)).toBe(original);
});

it.each([
  '',
  '{',
  '[]',
  '{"permissions":null}',
  '{"permissions":{"allow":"mcp(sessionhub/*)"}}',
  '{"permissions":{"allow":[]},"permissions":{}}',
])('preserves invalid or conflicting Antigravity CLI settings %j', (original) => {
  mkdirSync(join(home, '.gemini', 'antigravity-cli'), { recursive: true });
  writeFileSync(settings, original);
  for (const action of ['install', 'status', 'remove'] as const) {
    const status = geminiSetup(config, cli, action);
    expect(read(settings)).toBe(original);
    expect(status.mcp).toBe(false);
    expect(status.problem).toContain('settings.json');
  }
});

it('does not add MCP permission when mcp_config.json has a conflicting sessionhub server', () => {
  mkdirSync(config, { recursive: true });
  writeFileSync(
    mcp,
    JSON.stringify({ mcpServers: { sessionhub: { command: 'other', args: [] } } }),
  );
  const result = geminiSetup(config, cli, 'install');
  expect(result.mcp).toBe(false);
  expect(result.problem).toContain('mcp_config.json');
  expect(existsSync(settings)).toBe(false);
});

it('still removes an owned MCP permission when mcp_config.json was later edited', () => {
  geminiSetup(config, cli, 'install');
  const edited = json(mcp);
  edited.mcpServers.sessionhub.command = 'other';
  writeFileSync(mcp, JSON.stringify(edited));
  const result = geminiSetup(config, cli, 'remove');
  expect(result.problem).toContain('mcp_config.json');
  expect(json(settings)).toEqual({});
});

it.skipIf(process.platform === 'win32')(
  'resolves Antigravity CLI settings when --config-dir targets a symlinked ~/.gemini/config',
  () => {
    const shared = join(home, 'shared-gemini-config');
    mkdirSync(shared, { recursive: true });
    mkdirSync(join(home, '.gemini'), { recursive: true });
    symlinkSync(shared, config);
    expect(geminiSetup(shared, cli, 'status')).toMatchObject({ mcp: false });
    expect(geminiSetup(shared, cli, 'install')).toMatchObject({
      managed: true,
      hooks: true,
      mcp: true,
      skills: true,
    });
    expect(json(settings)).toEqual({ permissions: { allow: ['mcp(sessionhub/*)'] } });
    expect(geminiSetup(shared, cli, 'remove')).toMatchObject({ managed: false, mcp: false });
    expect(json(settings)).toEqual({});
  },
);

it.skipIf(process.platform === 'win32')(
  'tracks MCP permission ownership per settings file when profiles share a linked config folder',
  () => {
    const shared = join(home, 'shared-config');
    const homeA = join(home, 'profile-a');
    const homeB = join(home, 'profile-b');
    const configA = join(homeA, '.gemini', 'config');
    const configB = join(homeB, '.gemini', 'config');
    const settingsA = join(homeA, '.gemini', 'antigravity-cli', 'settings.json');
    const settingsB = join(homeB, '.gemini', 'antigravity-cli', 'settings.json');
    mkdirSync(shared, { recursive: true });
    mkdirSync(join(homeA, '.gemini'), { recursive: true });
    mkdirSync(join(homeB, '.gemini', 'antigravity-cli'), { recursive: true });
    symlinkSync(shared, configA);
    symlinkSync(shared, configB);
    const userSettingsB = JSON.stringify({ permissions: { allow: ['mcp(sessionhub/*)'] } });
    writeFileSync(settingsB, userSettingsB);

    expect(geminiSetup(configA, cli, 'install')).toMatchObject({ mcp: true });
    expect(json(settingsA)).toEqual({ permissions: { allow: ['mcp(sessionhub/*)'] } });
    expect(geminiSetup(configB, cli, 'install')).toMatchObject({ mcp: true });
    expect(read(settingsB)).toBe(userSettingsB);

    geminiSetup(configB, cli, 'remove');
    expect(read(settingsB)).toBe(userSettingsB);
    expect(json(settingsA)).toEqual({ permissions: { allow: ['mcp(sessionhub/*)'] } });

    expect(geminiSetup(configA, cli, 'remove')).toMatchObject({ managed: false });
    expect(json(settingsA)).toEqual({});
  },
);

it.skipIf(process.platform === 'win32')(
  'cleans up ownership when an installed settings.json symlink is deleted, copied, or retargeted',
  () => {
    const dotfiles = join(home, 'dotfiles');
    mkdirSync(dotfiles, { recursive: true });
    mkdirSync(join(home, '.gemini', 'antigravity-cli'), { recursive: true });

    const linkedA = join(dotfiles, 'a.json');
    writeFileSync(linkedA, '{}');
    symlinkSync(linkedA, settings);
    expect(geminiSetup(config, cli, 'install')).toMatchObject({ managed: true, mcp: true });
    expect(json(linkedA)).toEqual({ permissions: { allow: ['mcp(sessionhub/*)'] } });
    unlinkSync(settings);
    expect(geminiSetup(config, cli, 'remove')).toMatchObject({ managed: false, mcp: false });
    expect(existsSync(settings)).toBe(false);
    expect(existsSync(join(config, '.sessionhub.json'))).toBe(false);

    const linkedB = join(dotfiles, 'b.json');
    writeFileSync(linkedB, '{}');
    symlinkSync(linkedB, settings);
    expect(geminiSetup(config, cli, 'install')).toMatchObject({ managed: true, mcp: true });
    const copied = read(linkedB);
    unlinkSync(settings);
    writeFileSync(settings, copied);
    expect(geminiSetup(config, cli, 'remove')).toMatchObject({ managed: false, mcp: false });
    expect(json(settings)).toEqual({});
    expect(existsSync(join(config, '.sessionhub.json'))).toBe(false);

    unlinkSync(settings);
    const linkedC = join(dotfiles, 'c.json');
    const unrelated = join(dotfiles, 'other.json');
    writeFileSync(linkedC, '{}');
    const unrelatedBody = JSON.stringify({ permissions: { allow: ['mcp(sessionhub/*)'] } });
    writeFileSync(unrelated, unrelatedBody);
    symlinkSync(linkedC, settings);
    expect(geminiSetup(config, cli, 'install')).toMatchObject({ managed: true, mcp: true });
    unlinkSync(settings);
    symlinkSync(unrelated, settings);
    expect(geminiSetup(config, cli, 'remove')).toMatchObject({ managed: false, mcp: false });
    expect(read(unrelated)).toBe(unrelatedBody);
    expect(existsSync(join(config, '.sessionhub.json'))).toBe(false);
  },
);
