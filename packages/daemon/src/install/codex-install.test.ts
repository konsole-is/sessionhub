import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'smol-toml';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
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
          command: "'/dev path/node' cli.ts hook codex Stop",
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
