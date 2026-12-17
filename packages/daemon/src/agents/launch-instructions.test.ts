import { describe, expect, it } from 'vitest';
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
