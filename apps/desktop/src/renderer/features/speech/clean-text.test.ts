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

  it('removes filler words with the comma after them', () => {
    expect(cleanDictation('Um, so I want, uh, this.')).toBe('so I want, this.');
  });

  it('removes filler words in any case', () => {
    expect(cleanDictation('UHM erm Mm ok')).toBe('ok');
  });

  it('removes a filler word that stands as a sentence of its own', () => {
    expect(cleanDictation('Hmm. Fine')).toBe('Fine');
    expect(cleanDictation('Done. Um. Next.')).toBe('Done. Next.');
  });

  it('keeps leading dots and the spaces before them when no filler word was there', () => {
    expect(cleanDictation('.env and ../src')).toBe('.env and ../src');
    expect(cleanDictation('... wait')).toBe('... wait');
    expect(cleanDictation('Edit .gitignore and .env files.')).toBe(
      'Edit .gitignore and .env files.',
    );
    expect(cleanDictation('Use .5')).toBe('Use .5');
  });

  it('leaves no stray punctuation after filler words in a row', () => {
    expect(cleanDictation('Um uh.')).toBe('');
    expect(cleanDictation('I said uh um.')).toBe('I said.');
    expect(cleanDictation('So, um, uh, yes.')).toBe('So, yes.');
    expect(cleanDictation('Hello, um, uh.')).toBe('Hello.');
  });

  it('keeps mm after a number, where it means millimeters', () => {
    expect(cleanDictation('Make it 5 mm wider.')).toBe('Make it 5 mm wider.');
    expect(cleanDictation('Set 12mm.')).toBe('Set 12mm.');
    expect(cleanDictation('Add 2 uh more tests.')).toBe('Add 2 more tests.');
  });

  it('keeps a leading dot after a removed filler word', () => {
    expect(cleanDictation('Um, .env is missing')).toBe('.env is missing');
  });

  it('keeps an ellipsis', () => {
    expect(cleanDictation('wait... ok')).toBe('wait... ok');
  });

  it('keeps the period of a sentence that ends with a filler word', () => {
    expect(cleanDictation('I said uh.')).toBe('I said.');
  });

  it('keeps words that only start or end like a filler word', () => {
    expect(cleanDictation('umbrella hummus Erma mmm uh-huh')).toBe(
      'umbrella hummus Erma mmm uh-huh',
    );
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
    expect(dictationInput('um')).toBeNull();
  });

  it('never gives a carriage return or a newline', () => {
    const samples = ['a\r', '\rb', 'c\r\n', 'line one\nline two\r', ' x\u0085'];
    for (const sample of samples) expect(dictationInput(sample)).not.toMatch(/[\r\n]/);
  });
});
