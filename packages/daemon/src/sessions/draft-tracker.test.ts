import { describe, expect, it } from 'vitest';
import { DraftTracker } from './draft-tracker.ts';

const holds = (...input: string[]) => {
  const drafts = new DraftTracker();
  for (const data of input) drafts.typed('t', data);
  return drafts.has('t');
};

describe('DraftTracker', () => {
  it('has no draft before any input', () => {
    expect(new DraftTracker().has('t')).toBe(false);
  });

  it.each([
    ['typed text', ['fix', ' it']],
    ['a paste whose text holds line breaks', ['\x1b[200~one\rtwo\r\x1b[201~']],
    ['text with a soft new line', ['one\x1b\r']],
    ['text with an Enter after a backslash', ['one\\\r']],
    ['text that is erased in part', ['ab\x7f']],
  ])('holds a draft after %s', (_, input) => {
    expect(holds(...input)).toBe(true);
  });

  it.each([
    ['Enter', ['fix it\r']],
    ['Enter in the kitty protocol', ['fix it\x1b[13u']],
    ['Ctrl+C', ['fix it', '\x03']],
    ['Ctrl+U', ['fix it', '\x15']],
    ['Ctrl+S, which puts the text aside', ['fix it', '\x13']],
    ['erasing every character', ['aé😀', '\x7f\x7f\x7f']],
    [
      'arrow keys, focus events, mouse reports and answers to queries alone',
      ['\x1b[A\x1bOB\x1b[I\x1b[O\x1b[<0;10;5M\x1b[M !!\x1b[?1;2c\x1b]11;rgb:0/0/0\x07'],
    ],
  ])('holds no draft after %s', (_, input) => {
    expect(holds(...input)).toBe(false);
  });

  it('keeps the drafts of two terminals apart', () => {
    const drafts = new DraftTracker();
    drafts.typed('a', 'text');
    drafts.typed('b', 'text\r');
    expect([drafts.has('a'), drafts.has('b')]).toEqual([true, false]);
  });

  it.each([
    ['is submitted', (drafts: DraftTracker) => drafts.typed('t', '\r')],
    ['goes with its terminal', (drafts: DraftTracker) => drafts.forget('t')],
  ])('tells who waits once the draft %s', async (_, end) => {
    const drafts = new DraftTracker();
    drafts.typed('t', 'text');
    let cleared = false;
    const waiting = drafts.cleared('t').then(() => (cleared = true));
    await Promise.resolve();
    expect(cleared).toBe(false);
    end(drafts);
    await waiting;
    expect(drafts.has('t')).toBe(false);
  });
});
