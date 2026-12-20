import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { instructionsFor, isDirectClaude, programName } from './launch-instructions.ts';

describe('programName', () => {
  it('is the file name of the first word', () => {
    expect(programName('claude')).toBe('claude');
    expect(programName('  /usr/local/bin/claude --model opus')).toBe('claude');
    expect(programName(`'/opt/claude' --verbose`)).toBe('claude');
    expect(programName('~/bin/claude-wrapper')).toBe('claude-wrapper');
  });
});

describe('instructionsFor', () => {
  it('finds Claude instructions after a literal backtick in a Fish assignment', () => {
    expect(instructionsFor('LABEL="work`copy" claude', 'fish')?.args('/state/x.md')).toEqual([
      '--append-system-prompt-file',
      '/state/x.md',
    ]);
  });

  it('hands a file to Claude Code with --append-system-prompt-file', () => {
    expect(instructionsFor('claude --resume abc')?.args('/state/x.md')).toEqual([
      '--append-system-prompt-file',
      '/state/x.md',
    ]);
  });

  it('says that Claude Code reports its turns', () => {
    expect(instructionsFor('claude')?.tracksTurns).toBe(true);
    expect(instructionsFor('CLAUDE_CONFIG_DIR=~/team claude')?.labelsMessages).toBe(true);
  });

  it('gives nothing for an agent that takes no instructions', () => {
    expect(instructionsFor('codex')).toBeNull();
    expect(instructionsFor('gemini')).toBeNull();
    expect(instructionsFor('node fake-agent.mjs')).toBeNull();
    expect(instructionsFor('')).toBeNull();
  });
});

describe('untrustedCodeArgs', () => {
  it('keeps Claude Code to user settings and to the sessionhub MCP server alone', () => {
    // No Claude configuration is read: the server comes from the sessionhub command.
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(tmpdir(), 'sessionhub-no-such-claude-config'));
    expect(
      instructionsFor('claude')?.untrustedCodeArgs({ command: '/bin/sessionhub', args: ['--dev'] }),
    ).toEqual([
      '--setting-sources',
      'user',
      '--mcp-config',
      JSON.stringify({
        mcpServers: {
          sessionhub: { type: 'stdio', command: '/bin/sessionhub', args: ['--dev', 'mcp'] },
        },
      }),
      '--strict-mcp-config',
    ]);
    vi.unstubAllEnvs();
  });
});

describe('isDirectClaude', () => {
  it('takes the name or a full path, and no path that the repository can hold', () => {
    for (const word of ['claude', '/usr/local/bin/claude'])
      expect(isDirectClaude(word, 'linux')).toBe(true);
    for (const word of ['./claude', 'bin/claude', 'C:/bin/claude', '/bin/claude;x', '$X/claude'])
      expect(isDirectClaude(word, 'linux')).toBe(false);
  });

  it('takes a path with a drive only on Windows', () => {
    for (const word of ['claude', 'claude.exe', 'C:/Users/jon/bin/claude.exe', '/c/bin/claude'])
      expect(isDirectClaude(word, 'win32')).toBe(true);
    for (const word of ['./claude', 'C:claude', 'C:bin/claude', 'C:\\bin\\claude'])
      expect(isDirectClaude(word, 'win32')).toBe(false);
  });

  it('takes a quoted path with a space, and no quoted text that the shell changes', () => {
    for (const word of [`"/opt/my tools/claude"`, `'/opt/my tools/claude'`])
      expect(isDirectClaude(word, 'linux')).toBe(true);
    for (const word of [
      `"C:/Users/Jane Doe/.local/bin/claude.exe"`,
      `'C:\\Users\\Jane Doe\\.local\\bin\\claude.exe'`,
    ])
      expect(isDirectClaude(word, 'win32')).toBe(true);
    for (const word of [
      '"my tools/claude"',
      '"./my tools/claude"',
      '"/opt/$X/claude"',
      '"/opt/`x`/claude"',
      '"/opt/x";"/claude"',
      `'/opt/x';'/claude'`,
      '"/opt/my tools/claude',
      `"/opt/my tools/claude'`,
      '/opt/my tools/claude',
      '"C:/my tools/claude"',
    ])
      expect(isDirectClaude(word, 'linux'), word).toBe(false);
    expect(isDirectClaude('"C:my tools/claude"', 'win32')).toBe(false);
  });
});
