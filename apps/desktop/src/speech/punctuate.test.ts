import { describe, expect, it, vi } from 'vitest';
import { repunctuate } from './punctuate.ts';

/** A fake model that gives the words back with the marks of `marks`, keyed by word index. */
function model(marks: Record<number, string>, capitals: number[] = [0]) {
  return vi.fn((text: string) =>
    text
      .split(' ')
      .map((word, index) => {
        const cased = capitals.includes(index) ? word[0]!.toUpperCase() + word.slice(1) : word;
        return cased + (marks[index] ?? '');
      })
      .join(' '),
  );
}

describe('repunctuate', () => {
  it('gives the model the words in lower case without their end marks', () => {
    const addPunct = model({ 1: '.' });
    repunctuate('Hello. World.', addPunct);
    expect(addPunct).toHaveBeenCalledWith('hello world');
  });

  it('removes a period that the speech model put inside a sentence', () => {
    expect(repunctuate('I want to. Add a button.', model({ 5: '.' }))).toBe(
      'I want to add a button.',
    );
  });

  it('puts the marks of the model in place and starts each sentence with a capital', () => {
    expect(repunctuate('hello how are you I am fine', model({ 0: ',', 3: '?', 6: '.' }))).toBe(
      'Hello, how are you? I am fine.',
    );
  });

  it('keeps dots and slashes inside a word', () => {
    expect(repunctuate('Edit .env and ../src/api.ts with version 3.5.', model({ 6: '.' }))).toBe(
      'Edit .env and ../src/api.ts with version 3.5.',
    );
  });

  it('keeps the letters of each word', () => {
    expect(repunctuate('Rename getUserName to fetchUser in the API.', model({ 6: '.' }))).toBe(
      'Rename getUserName to fetchUser in the API.',
    );
  });

  it('keeps a capital that the model also gives, as for a name', () => {
    expect(repunctuate('I talked to. John about it.', model({ 5: '.' }, [0, 3]))).toBe(
      'I talked to John about it.',
    );
  });

  it('ends the text with a period when the model gives no end mark', () => {
    expect(repunctuate('fix the tests', model({}))).toBe('Fix the tests.');
    expect(repunctuate('fix the tests please', model({ 3: ',' }))).toBe('Fix the tests please.');
  });

  it('keeps the text when the model gives a different number of words', () => {
    expect(repunctuate('I want to. Add a button.', () => 'I want to add a button. Now.')).toBe(
      'I want to. Add a button.',
    );
  });

  it('gives an empty text back without calling the model', () => {
    const addPunct = model({});
    expect(repunctuate('  ', addPunct)).toBe('  ');
    expect(addPunct).not.toHaveBeenCalled();
  });
});
