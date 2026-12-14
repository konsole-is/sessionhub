import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HOOK_EVENTS, install, installStatus, skillFile, withHooks } from './claude-install.ts';

describe('withHooks', () => {
  it('adds a sessionhub hook for every event and keeps the hooks of other tools', () => {
    const settings = {
      model: 'opus',
      hooks: { Stop: [{ hooks: [{ type: 'command' as const, command: 'notify-send done' }] }] },
    };
    const result = withHooks(settings, 'sessionhub');
    expect(result.model).toBe('opus');
    expect(Object.keys(result.hooks!).sort()).toEqual([...HOOK_EVENTS].sort());
    expect(
      result.hooks!.Stop!.flatMap((matcher) => matcher.hooks.map((hook) => hook.command)),
    ).toEqual(['notify-send done', 'sessionhub hook claude Stop']);
  });

  it('changes nothing when it runs twice', () => {
    const once = withHooks({}, '/usr/bin/node /opt/sessionhub.js');
    expect(withHooks(once, '/usr/bin/node /opt/sessionhub.js')).toEqual(once);
  });
});

describe('installStatus', () => {
  it('reports hooks as installed only when every event has one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-claude-'));
    writeFileSync(join(dir, 'settings.json'), JSON.stringify(withHooks({}, 'sessionhub')));
    expect(installStatus(dir, 'sessionhub')).toEqual({ configDir: dir, hooks: true, mcp: false });

    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ hooks: {} }));
    expect(installStatus(dir, 'sessionhub').hooks).toBe(false);
  });

  it('reports hooks that run another copy of the CLI as missing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-claude-'));
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify(withHooks({}, '/usr/bin/node /old/checkout/bin/sessionhub.js')),
    );
    expect(installStatus(dir, '/opt/sessionhub/resources/bin/sessionhub').hooks).toBe(false);
  });

  it('reads the MCP registration from .claude.json in the configuration folder', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-claude-'));
    writeFileSync(
      join(dir, '.claude.json'),
      JSON.stringify({ mcpServers: { sessionhub: { command: 'node', args: ['/cli.js', 'mcp'] } } }),
    );
    expect(installStatus(dir, 'node /cli.js').mcp).toBe(true);
    expect(installStatus(dir, '/opt/sessionhub/resources/bin/sessionhub').mcp).toBe(false);
  });
});

describe('install', () => {
  it('writes the hooks and the skill, and registers the MCP server with claude', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-claude-'));
    const bin = mkdtempSync(join(tmpdir(), 'sessionhub-bin-'));
    const calls = join(bin, 'calls.log');
    writeFileSync(join(bin, 'claude'), `#!/bin/sh\necho "$CLAUDE_CONFIG_DIR $*" >> ${calls}\n`, {
      mode: 0o755,
    });
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    try {
      const status = await install(dir, '/opt/sessionhub/bin/sessionhub');
      expect(status.hooks).toBe(true);
    } finally {
      process.env.PATH = path;
    }
    expect(readFileSync(skillFile(dir), 'utf8')).toMatch(/^---\nname: sessionhub\n/);
    expect(readFileSync(calls, 'utf8')).toContain(
      `${dir} mcp add --scope user sessionhub -- /opt/sessionhub/bin/sessionhub mcp`,
    );
  });
});
