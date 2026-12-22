import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse, stringify } from 'smol-toml';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { codexStatus, installCodex, uninstallCodex } from './codex-install.ts';

const cli = { command: '/dev path/node', args: ['cli.ts'] };
let home: string;
let config: string;
let hooks: string;
let skill: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'sessionhub-codex-'));
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  config = join(home, 'config.toml');
  hooks = join(home, 'hooks.json');
  skill = join(home, '.agents/skills/sessionhub/SKILL.md');
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it('relocates the CLI once and preserves foreign hooks, settings and comments', () => {
  const other = { hooks: [{ type: 'command', command: 'echo hi' }] };
  const initial = '# important\n[features]\nhooks = true\n';
  writeFileSync(config, initial);
  writeFileSync(hooks, JSON.stringify({ hooks: { Stop: [other] } }));
  installCodex(home, { command: 'old', args: [] });
  installCodex(home, cli);
  expect(installCodex(home, cli)).toMatchObject({ hooks: true, skills: true, mcp: true });
  const json = JSON.parse(readFileSync(hooks, 'utf8'));
  expect(json.hooks.Stop).toEqual([
    other,
    {
      hooks: [
        expect.objectContaining({
          command:
            process.platform === 'win32'
              ? "& '/dev path/node' 'cli.ts' hook codex Stop"
              : "'/dev path/node' cli.ts hook codex Stop",
        }),
      ],
    },
  ]);
  expect(parse(readFileSync(config, 'utf8'))).toMatchObject({
    mcp_servers: {
      sessionhub: {
        command: cli.command,
        args: ['cli.ts', 'mcp'],
        env_vars: expect.arrayContaining(['SESSIONHUB_SESSION']),
        tool_timeout_sec: 120,
      },
    },
  });
  uninstallCodex(home, cli);
  expect(readFileSync(config, 'utf8')).toBe(initial);
  expect(JSON.parse(readFileSync(hooks, 'utf8')).hooks.Stop).toEqual([other]);
});

it('runs the packaged CLI as Node for both Codex hooks and MCP across repairs', () => {
  const app = {
    command: "C:\\O'Connor\\sessionhub.exe",
    args: ['C:\\Program Files\\cli.js'],
    env: { ELECTRON_RUN_AS_NODE: '1' },
  };
  installCodex(home, cli);
  installCodex(home, app);
  expect(codexStatus(home, app)).toMatchObject({ hooks: true, mcp: true });
  expect(parse(readFileSync(config, 'utf8'))).toMatchObject({
    mcp_servers: { sessionhub: { ...app, args: [...app.args, 'mcp'] } },
  });
  const command = JSON.parse(readFileSync(hooks, 'utf8')).hooks.Stop[0].hooks[0].command;
  expect(command).toContain('ELECTRON_RUN_AS_NODE');
  if (process.platform === 'win32')
    expect(command).toBe(
      "$env:ELECTRON_RUN_AS_NODE='1'; & 'C:\\O''Connor\\sessionhub.exe' 'C:\\Program Files\\cli.js' hook codex Stop",
    );
  expect(codexStatus(home, { ...app, env: {} }).mcp).toBe(false);
  uninstallCodex(home, app);
  expect(readFileSync(config, 'utf8')).toBe('');
});

it('reports independent failures and repairs missing components after conflicts clear', () => {
  const foreign = '[mcp_servers.sessionhub]\ncommand="other"';
  writeFileSync(config, foreign);
  writeFileSync(hooks, '{');
  const status = installCodex(home, cli);
  expect(status.problem).toMatch(/config.toml/);
  expect(status.problem).toMatch(/hooks.json/);
  expect(readFileSync(config, 'utf8')).toBe(foreign);
  expect(readFileSync(hooks, 'utf8')).toBe('{');
  rmSync(config);
  rmSync(hooks);
  expect(installCodex(home, cli)).toMatchObject({ hooks: true, mcp: true, skills: true });
});

it('keeps skills for another home and leaves edited components alone', () => {
  const second = join(home, 'second');
  installCodex(home, cli);
  installCodex(second, cli);
  uninstallCodex(second, cli);
  expect(codexStatus(second, cli).skills).toBe(false);
  expect(codexStatus(home, cli).skills).toBe(true);
  writeFileSync(skill, 'mine');
  const edited = readFileSync(config, 'utf8').replace('cli.ts', 'custom');
  writeFileSync(config, edited);
  expect(uninstallCodex(home, cli).problem).toBeTruthy();
  expect(readFileSync(skill, 'utf8')).toBe('mine');
  expect(readFileSync(config, 'utf8')).toBe(edited);
  expect(existsSync(join(home, '.agents/skills/sessionhub-project/SKILL.md'))).toBe(false);
  expect(existsSync(join(home, '.agents/skills/sessionhub-review/SKILL.md'))).toBe(false);
});

it('detects disabled discovery and hooks without changing the user settings', () => {
  const disabled = '[features]\nhooks = false\nskip_host_skill_discovery = true\n';
  writeFileSync(config, disabled);
  expect(installCodex(home, cli)).toMatchObject({ hooks: false, skills: false, mcp: true });
  expect(readFileSync(config, 'utf8')).toContain(disabled);
});

it('uses the last matching skill name or document path rule without changing the rules', () => {
  installCodex(home, cli);
  const base = readFileSync(config, 'utf8');
  const rule = (selector: string, enabled: boolean) =>
    `\n[[skills.config]]\n${selector}\nenabled = ${enabled}\n`;
  const name = 'name = " sessionhub "';
  const alias = join(home, 'alias');
  symlinkSync(join(home, '.agents/skills/sessionhub'), alias, 'junction');
  const file = 'path = ' + JSON.stringify(join(alias, 'SKILL.md'));
  const disabled = base + rule(name, false);
  writeFileSync(config, disabled);
  expect.soft(codexStatus(home, cli).skills).toBe(false);
  const enabled = disabled + rule(file, false) + rule(name, true);
  writeFileSync(config, enabled);
  expect.soft(installCodex(home, cli).skills).toBe(true);
  expect(readFileSync(config, 'utf8')).toBe(enabled);
  writeFileSync(config, base + rule(name, false) + rule(file, true));
  expect(codexStatus(home, cli).skills).toBe(true);
});

it('restores a missing event but preserves an edited command', () => {
  installCodex(home, cli);
  const data = JSON.parse(readFileSync(hooks, 'utf8'));
  delete data.hooks.Interrupt;
  writeFileSync(hooks, JSON.stringify(data));
  expect(codexStatus(home, cli).hooks).toBe(false);
  expect(installCodex(home, cli).hooks).toBe(true);
  expect(codexStatus(home, cli).hooks).toBe(true);
  const changed = readFileSync(hooks, 'utf8').replace('hook codex Stop', 'my command');
  writeFileSync(hooks, changed);
  expect(uninstallCodex(home, cli).problem).toContain('Stop');
  expect(codexStatus(home, cli)).toMatchObject({
    managed: true,
    mcp: false,
    hooks: false,
    skills: false,
  });
  expect(JSON.parse(readFileSync(hooks, 'utf8')).hooks).toEqual({
    Stop: JSON.parse(changed).hooks.Stop,
  });
  const remaining = readFileSync(hooks, 'utf8');
  writeFileSync(hooks, remaining.replace('my command', 'hook codex Stop'));
  expect(codexStatus(home, cli)).toMatchObject({ managed: true });
  expect(uninstallCodex(home, cli).problem).toBeUndefined();
  expect(codexStatus(home, cli)).toMatchObject({ managed: false });
  expect(JSON.parse(readFileSync(hooks, 'utf8')).hooks).toEqual({});
});

it('avoids leaving unmanaged entries when the shared registry cannot be written', () => {
  const blocked = join(home, 'unwritable-home');
  writeFileSync(blocked, 'file');
  expect(installCodex(home, cli, blocked).problem).toContain('sessionhub.json');
  expect(existsSync(config)).toBe(false);
  expect(existsSync(hooks)).toBe(false);
});

it('preserves invalid TOML and reports the affected file', () => {
  writeFileSync(config, '[features');
  expect(installCodex(home, cli).problem).toContain('config.toml');
  expect(readFileSync(config, 'utf8')).toBe('[features');
});

it('rejects a registry that claims ownership of unrelated TOML', () => {
  writeFileSync(config, '# keep\n');
  installCodex(home, cli);
  const registry = join(home, '.agents/sessionhub.json');
  const data = JSON.parse(readFileSync(registry, 'utf8'));
  const all = readFileSync(config, 'utf8');
  data.homes[home].mcp = all;
  writeFileSync(registry, JSON.stringify(data));
  expect(uninstallCodex(home, cli).problem).toBeTruthy();
  expect(readFileSync(config, 'utf8')).toBe(all);
});

it('recognizes the same home with or without a trailing slash', () => {
  expect(installCodex(home + '/', cli).configDir).toBe(home);
  expect(codexStatus(home, cli).hooks).toBe(true);
  expect(uninstallCodex(home, cli).problem).toBeUndefined();
  expect(existsSync(skill)).toBe(false);
});

it('keeps a section added after the MCP server separate from an earlier comment', () => {
  writeFileSync(config, '# keep');
  installCodex(home, cli);
  writeFileSync(config, readFileSync(config, 'utf8') + '[features]\nhooks = false\n');
  expect(uninstallCodex(home, cli).problem).toBeUndefined();
  expect(parse(readFileSync(config, 'utf8'))).toEqual({ features: { hooks: false } });
});

it('recognizes one Codex installation through a directory alias', () => {
  const dir = join(home, 'work');
  const alias = join(home, '.codex');
  installCodex(dir, cli);
  symlinkSync(dir, alias, 'junction');
  expect(codexStatus(alias, cli)).toMatchObject({
    managed: true,
    hooks: true,
    skills: true,
    mcp: true,
  });
  expect(installCodex(alias, cli).problem).toBeUndefined();
  expect(uninstallCodex(dir, cli).problem).toBeUndefined();
  expect(existsSync(skill)).toBe(false);
});

describe('a config.toml that Codex rewrote', () => {
  const approvals =
    '[hooks.state]\n\n[hooks.state."hooks.json:stop:0:0"]\ntrusted_hash = "sha256:1"\n';
  const trust = '[projects."/work"]\ntrust_level = "trusted"\n';
  const tools = '[mcp_servers.sessionhub.tools.report_status]\napproval_mode = "approve"\n';
  const initial = '[tui]\ntheme = "dark"\n';
  const others = {
    tui: { theme: 'dark' },
    hooks: { state: { 'hooks.json:stop:0:0': { trusted_hash: 'sha256:1' } } },
    projects: { '/work': { trust_level: 'trusted' } },
  };

  /** Installs, then adds tables as Codex does: in front of the closing comment, and after it. */
  const rewritten = (version: typeof cli, inside: string) => {
    writeFileSync(config, initial);
    installCodex(home, version);
    const end = '# End SessionHub\n';
    const text = readFileSync(config, 'utf8').replace(end, `\n${inside}${end}\n${trust}`);
    writeFileSync(config, text);
    return text;
  };
  const read = () => parse(readFileSync(config, 'utf8')) as Record<string, unknown>;

  it.each([
    ['hook approvals', approvals],
    ['hook and tool approvals', tools + '\n' + approvals],
  ])('still counts as connected after Codex saves %s, and a repair keeps it', (_, inside) => {
    const text = rewritten(cli, inside);
    expect(codexStatus(home, cli)).toMatchObject({ hooks: true, mcp: true, skills: true });
    expect(codexStatus(home, cli).problem).toBeUndefined();
    expect(installCodex(home, cli).mcp).toBe(true);
    expect(readFileSync(config, 'utf8')).toBe(text);
  });

  it('moves the server to another CLI and keeps the approvals', () => {
    rewritten({ command: 'old', args: [] }, tools + '\n' + approvals);
    expect(codexStatus(home, cli).mcp).toBe(false);
    expect(installCodex(home, cli)).toMatchObject({ mcp: true });
    expect(codexStatus(home, cli)).toMatchObject({ mcp: true });
    expect(read()).toMatchObject({
      ...others,
      mcp_servers: {
        sessionhub: {
          command: cli.command,
          args: ['cli.ts', 'mcp'],
          tools: { report_status: { approval_mode: 'approve' } },
        },
      },
    });
  });

  it('removes the server with its tool approvals, and keeps the other settings', () => {
    rewritten(cli, tools + '\n' + approvals);
    expect(uninstallCodex(home, cli).problem).toBeUndefined();
    expect(read()).toEqual(others);
    expect(readFileSync(config, 'utf8')).not.toMatch(/sessionhub/i);
  });

  const approved = { report_status: { approval_mode: 'approve' } };
  it.each([
    [
      'an inline table',
      (text: string) =>
        text.replace(
          'tool_timeout_sec',
          'tools = { report_status = { approval_mode = "approve" } }\ntool_timeout_sec',
        ),
    ],
    [
      'dotted keys',
      (text: string) =>
        text.replace(
          'tool_timeout_sec',
          'tools.report_status.approval_mode = "approve"\ntool_timeout_sec',
        ),
    ],
    [
      'other spellings of the headers',
      (text: string) =>
        text.replace('[mcp_servers.sessionhub]', '[ mcp_servers . "sessionhub" ] # mine') +
        '\n[mcp_servers.\'sessionhub\'.tools.report_status]\napproval_mode = "approve"\n',
    ],
  ])('keeps the approvals in an update and cleans up in a removal, with %s', (_, edit) => {
    const old = { command: 'old', args: [] };
    const text = edit(rewritten(old, approvals));
    writeFileSync(config, text);
    expect(installCodex(home, cli)).toMatchObject({ mcp: true });
    expect(codexStatus(home, cli)).toMatchObject({ mcp: true });
    expect(read()).toMatchObject({
      ...others,
      mcp_servers: { sessionhub: { command: cli.command, tools: approved } },
    });
    expect(uninstallCodex(home, cli).problem).toBeUndefined();
    expect(read()).toEqual(others);
  });

  it('keeps a skill rule that follows the tool approvals', () => {
    const rule = '[[skills.config]]\nname = "other"\nenabled = false\n';
    rewritten({ command: 'old', args: [] }, tools + '\n' + rule);
    const skills = { config: [{ name: 'other', enabled: false }] };
    expect(installCodex(home, cli)).toMatchObject({ mcp: true });
    expect(read()).toMatchObject({ skills, mcp_servers: { sessionhub: { tools: approved } } });
    expect(uninstallCodex(home, cli).problem).toBeUndefined();
    expect(read()).toEqual({ tui: others.tui, projects: others.projects, skills });
  });

  it('leaves the file as it is when a change would cut into another value', () => {
    rewritten(cli, approvals);
    const note = "servers = '''\n[mcp_servers.sessionhub]\nmine\n[other]\n'''\n";
    const text = note + readFileSync(config, 'utf8');
    writeFileSync(config, text);
    expect(uninstallCodex(home, cli).problem).toContain('Cannot safely merge');
    expect(readFileSync(config, 'utf8')).toBe(text);
  });

  it('leaves the file as it is when no table holds the server', () => {
    rewritten({ command: 'old', args: [] }, approvals);
    const { mcp_servers, ...rest } = read();
    const server = (mcp_servers as Record<string, object>).sessionhub!;
    const inline = Object.entries(server)
      .map(([key, value]) => `sessionhub.${key} = ${JSON.stringify(value)}\n`)
      .join('');
    const text = stringify(rest) + '\n[mcp_servers]\n' + inline;
    writeFileSync(config, text);
    expect(installCodex(home, cli)).toMatchObject({
      mcp: false,
      problem: expect.stringContaining('Cannot safely merge'),
    });
    expect(readFileSync(config, 'utf8')).toBe(text);
  });

  it('says to remove the tool approvals too, and a repair then works', () => {
    const text = rewritten(cli, tools).replace('"cli.ts"', '"mine.ts"');
    writeFileSync(config, text);
    expect(codexStatus(home, cli).problem).toContain('each [mcp_servers.sessionhub.*] table');
    writeFileSync(config, initial + trust);
    expect(installCodex(home, cli)).toMatchObject({ mcp: true });
    expect(codexStatus(home, cli).problem).toBeUndefined();
  });

  it('still refuses a server that the user changed', () => {
    const text = rewritten(cli, approvals).replace(
      'tool_timeout_sec = 120',
      'tool_timeout_sec = 5',
    );
    writeFileSync(config, text);
    expect(installCodex(home, cli)).toMatchObject({
      mcp: false,
      problem: expect.stringContaining('remove [mcp_servers.sessionhub]'),
    });
    expect(readFileSync(config, 'utf8')).toBe(text);
  });
});

it('reserves a disabled HTTP entry for hosted launches and keeps separate tool approvals across updates', () => {
  installCodex(home, cli);
  const current = readFileSync(config, 'utf8');
  expect(parse(current)).toMatchObject({
    mcp_servers: { sessionhub_hosted: { enabled: false, url: 'http://127.0.0.1:0/mcp' } },
  });
  writeFileSync(
    config,
    current + '\n[mcp_servers.sessionhub_hosted.tools.read_status]\napproval_mode="approve"\n',
  );
  expect(installCodex(home, { command: 'new', args: [] }).mcp).toBe(true);
  expect(parse(readFileSync(config, 'utf8'))).toMatchObject({
    mcp_servers: { sessionhub_hosted: { tools: { read_status: { approval_mode: 'approve' } } } },
  });
  expect(uninstallCodex(home, cli).problem).toBeUndefined();
  expect(parse(readFileSync(config, 'utf8'))).toEqual({});
});

it('preserves a conflicting hosted server and reports the conflict', () => {
  const original = '[mcp_servers.sessionhub_hosted]\ncommand="other"\n';
  writeFileSync(config, original);
  expect(installCodex(home, cli).problem).toContain('sessionhub_hosted');
  expect(readFileSync(config, 'utf8')).toBe(original);
});

it('upgrades a stdio installation on repair and carries its saved approvals into both transports', () => {
  const env_vars = [
    'SESSIONHUB_SESSION',
    'SESSIONHUB_RUNTIME_DIR',
    'SESSIONHUB_CONFIG_DIR',
    'SESSIONHUB_STATE_DIR',
    'XDG_RUNTIME_DIR',
    'XDG_CONFIG_HOME',
    'XDG_STATE_HOME',
  ];
  const tools = { name_session: { approval_mode: 'approve' } };
  const original = stringify({
    mcp_servers: {
      sessionhub: { ...cli, args: [...cli.args, 'mcp'], tool_timeout_sec: 120, env_vars, tools },
    },
  });
  installCodex(home, cli);
  const manifest = join(home, '.agents/sessionhub.json');
  const registry = JSON.parse(readFileSync(manifest, 'utf8'));
  delete registry.homes[home].hosted;
  writeFileSync(manifest, JSON.stringify(registry));
  writeFileSync(config, original);
  expect(codexStatus(home, cli).problem).toContain('Repair Codex');
  expect(readFileSync(config, 'utf8')).toBe(original);
  expect(installCodex(home, cli).mcp).toBe(true);
  expect(parse(readFileSync(config, 'utf8'))).toMatchObject({
    mcp_servers: { sessionhub: { tools }, sessionhub_hosted: { enabled: false, tools } },
  });
});
