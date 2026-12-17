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

  it('keeps a word of marks only, such as a path to the parent folder', () => {
    expect(repunctuate('Run cd .. and then pwd.', model({ 4: '.' }))).toBe(
      'Run cd .. and then pwd.',
    );
  });

  it('keeps identifiers and paths as they are at the start of a sentence', () => {
    expect(repunctuate('getUserName is broken.', model({ 2: '.' }, []))).toBe(
      'getUserName is broken.',
    );
    expect(repunctuate('src/api.ts is broken.', model({ 2: '.' }, []))).toBe(
      'src/api.ts is broken.',
    );
  });

  it('keeps the capitals of a file name and of I after a removed period', () => {
    expect(repunctuate('Edit the file. App.ts next.', model({ 4: '.' }))).toBe(
      'Edit the file App.ts next.',
    );
    expect(repunctuate('Then. I want it.', model({ 3: '.' }))).toBe('Then I want it.');
  });

  it('keeps a mark on its side of closing quotes', () => {
    expect(repunctuate('Say "hello."', model({}))).toBe('Say "hello."');
    expect(repunctuate('Say "hello". Then go', model({ 1: ',', 3: '.' }))).toBe(
      'Say "hello", then go.',
    );
    expect(repunctuate('Open "src/app.ts".', model({ 1: '.' }))).toBe('Open "src/app.ts".');
  });

  it('keeps a mark outside brackets and parentheses', () => {
    expect(repunctuate('Call getUserName().', model({}))).toBe('Call getUserName().');
    expect(repunctuate('Read items[0].', model({}))).toBe('Read items[0].');
  });

  it('adds no period when the text ends with a word of marks only', () => {
    expect(repunctuate('Run cd ..', model({}))).toBe('Run cd ..');
  });

  it('keeps the apostrophe of a possessive before the mark', () => {
    expect(repunctuate("Read the students'.", model({ 2: '.' }))).toBe("Read the students'.");
    expect(repunctuate("Say 'hi'. Then go", model({ 1: ',', 3: '.' }))).toBe("Say 'hi', then go.");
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
