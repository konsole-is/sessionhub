import { describe, expect, it } from 'vitest';
import { cleanDictation, dictationInput } from './clean-text.ts';

describe('cleanDictation', () => {
  it('turns newlines and tabs into spaces', () => {
    expect(cleanDictation('a\nb\r\nc\td')).toBe('a b c d');
  });

  it('removes the control characters of an escape sequence and a bell', () => {
    expect(cleanDictation('x\x1b[31my\x07')).toBe('x[31my');
  });

  it('removes DEL and the C1 control characters', () => {
    expect(cleanDictation('\x7f\x85a\x9b')).toBe('a');
  });

  it('joins runs of spaces and trims the ends', () => {
    expect(cleanDictation('  a   b  ')).toBe('a b');
  });

  it('keeps letters outside ASCII', () => {
    expect(cleanDictation('café — naïve')).toBe('café — naïve');
  });
});

describe('dictationInput', () => {
  it('adds one trailing space', () => {
    expect(dictationInput('hi')).toBe('hi ');
  });

  it('gives null for text that has nothing left after cleaning', () => {
    expect(dictationInput(' \n ')).toBeNull();
    expect(dictationInput('')).toBeNull();
    expect(dictationInput('\x1b\x07')).toBeNull();
  });

  it('never gives a carriage return or a newline', () => {
    const samples = ['a\r', '\rb', 'c\r\n', 'line one\nline two\r', ' x\u0085'];
    for (const sample of samples) expect(dictationInput(sample)).not.toMatch(/[\r\n]/);
  });
});
