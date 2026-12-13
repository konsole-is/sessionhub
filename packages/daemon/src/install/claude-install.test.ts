import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HOOK_EVENTS, installStatus, withHooks } from './claude-install.ts';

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
    expect(installStatus(dir)).toEqual({ configDir: dir, hooks: true, mcp: false });

    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ hooks: {} }));
    expect(installStatus(dir).hooks).toBe(false);
  });

  it('reads the MCP registration from .claude.json in the configuration folder', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-claude-'));
    writeFileSync(
      join(dir, '.claude.json'),
      JSON.stringify({ mcpServers: { sessionhub: { command: 'x' } } }),
    );
    expect(installStatus(dir).mcp).toBe(true);
  });
});
