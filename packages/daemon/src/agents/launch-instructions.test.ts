import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { instructionsFor, programName } from './launch-instructions.ts';

describe('programName', () => {
  it('is the file name of the first word', () => {
    expect(programName('claude')).toBe('claude');
    expect(programName('  /usr/local/bin/claude --model opus')).toBe('claude');
    expect(programName(`'/opt/claude' --verbose`)).toBe('claude');
    expect(programName('~/bin/claude-wrapper')).toBe('claude-wrapper');
  });
});

describe('instructionsFor', () => {
  it('hands a file to Claude Code with --append-system-prompt-file', () => {
    expect(instructionsFor('claude --resume abc')?.args('/state/x.md')).toEqual([
      '--append-system-prompt-file',
      '/state/x.md',
    ]);
  });

  it('says that Claude Code reports its turns', () => {
    expect(instructionsFor('claude')?.tracksTurns).toBe(true);
  });

  it('gives nothing for an agent that takes no instructions', () => {
    expect(instructionsFor('codex')).toBeNull();
    expect(instructionsFor('gemini')).toBeNull();
    expect(instructionsFor('node fake-agent.mjs')).toBeNull();
    expect(instructionsFor('')).toBeNull();
  });
});

describe('untrustedCodeArgs', () => {
  afterEach(() => vi.unstubAllEnvs());

  const configDir = (claudeJson: unknown) => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-claude-config-'));
    writeFileSync(join(dir, '.claude.json'), JSON.stringify(claudeJson));
    vi.stubEnv('CLAUDE_CONFIG_DIR', dir);
    return dir;
  };

  it('keeps Claude Code to user settings and to the sessionhub MCP server alone', () => {
    const server = { type: 'stdio', command: '/bin/sessionhub', args: ['mcp'], env: {} };
    const dir = configDir({ mcpServers: { sessionhub: server, other: { command: 'x' } } });
    expect(instructionsFor('claude')?.untrustedCodeArgs()).toEqual([
      '--setting-sources',
      'user',
      '--strict-mcp-config',
      '--mcp-config',
      JSON.stringify({ mcpServers: { sessionhub: server } }),
    ]);
    rmSync(dir, { recursive: true, force: true });
  });

  it('gives Claude Code no MCP server when sessionhub has none registered', () => {
    const dir = configDir({});
    expect(instructionsFor('claude')?.untrustedCodeArgs()).toEqual([
      '--setting-sources',
      'user',
      '--strict-mcp-config',
    ]);
    rmSync(dir, { recursive: true, force: true });
  });
});
