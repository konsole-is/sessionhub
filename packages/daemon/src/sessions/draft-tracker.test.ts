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
    ['Up Arrow', ['\x1b[A']],
    ['application-mode Up Arrow', ['\x1bOA']],
    ['Down Arrow', ['\x1b[B']],
    ['Ctrl+P', ['\x10']],
    ['a history recall followed by cursor movement', ['\x1b[A\x1b[D']],
    ['a paste whose text holds line breaks', ['\x1b[200~one\rtwo\r\x1b[201~']],
    ['text with a soft new line', ['one\x1b\r']],
    ['text with an Enter after a backslash', ['one\\\r']],
    ['text that is erased in part', ['ab\x7f']],
    ['an erase at the start of the text', ['ab', '\x1b[H', '\x7f\x7f']],
    ['Ctrl+U at a place that is not known', ['ab\x1b[D\x15']],
    ['Ctrl+U after moving left in recalled text', ['\x1b[A\x1b[D\x15']],
    ['Ctrl+U on the second line of recalled text', ['\x1b[A\x1b\rmore\x15']],
    ['Ctrl+U after moving up in multiline text', ['one\x1b\rtwo\x1b[A\x15']],
    ['Ctrl+U after an unknown edit', ['\x19\x15']],
    ['Ctrl+U after recalling unknown history', ['\x1b[A', '\x15']],
    ['Ctrl+U after application-mode recall', ['\x1bOA\x15']],
    ['Ctrl+U after appending to a recalled line', ['\x10more\x15']],
    ['Ctrl+U in the second line', ['one\x1b\rtwo\x15']],
    ['an Enter after a backslash that an edit left', ['one\\x\x1b[D\r']],
  ])('holds a draft after %s', (_, input) => {
    expect(holds(...input)).toBe(true);
  });

  it.each([
    ['Enter', ['fix it\r']],
    ['Enter in the kitty protocol', ['fix it\x1b[13u']],
    ['Ctrl+C', ['fix it', '\x03']],
    ['clearing a recalled prompt', ['\x1b[A', '\x03']],
    ['setting aside a recalled prompt', ['\x1bOA', '\x13']],
    ['Ctrl+U', ['fix it', '\x15']],
    ['Ctrl+S, which puts the text aside', ['fix it', '\x13']],
    ['Enter after the cursor moved', ['one\x1b[D\r']],
    ['Enter after an erase that left no backslash', ['one\\\x7f\r']],
    ['erasing every character', ['aé😀', '\x7f\x7f\x7f']],
    [
      'horizontal arrows, focus events, mouse reports and answers to queries alone',
      ['\x1b[C\x1bOD\x1b[I\x1b[O\x1b[<0;10;5M\x1b[M !!\x1b[?1;2c\x1b]11;rgb:0/0/0\x07'],
    ],
  ])('holds no draft after %s', (_, input) => {
    expect(holds(...input)).toBe(false);
  });

  it('protects earlier lines when Ctrl+U clears the last line of a recalled multiline prompt', () => {
    const drafts = new DraftTracker();
    expect(drafts.typed('t', 'first\x1b\rsecond\r')).toBe(true);
    expect(drafts.has('t')).toBe(false);
    drafts.typed('t', '\x1b[A\x15');
    expect(drafts.has('t')).toBe(true);
    drafts.typed('t', '\x03');
    expect(drafts.has('t')).toBe(false);
  });

  it('keeps the drafts of two terminals apart', () => {
    const drafts = new DraftTracker();
    drafts.typed('a', 'text');
    drafts.typed('b', 'text\r');
    expect([drafts.has('a'), drafts.has('b')]).toEqual([true, false]);
  });

  it('forgets the draft of a terminal that ended', () => {
    const drafts = new DraftTracker();
    drafts.typed('t', 'text');
    drafts.forget('t');
    expect(drafts.has('t')).toBe(false);
  });

  it.each([
    '\x1b[D',
    '\x1bOC',
    '\x1b[1;5D',
    '\x1b[H',
    '\x1b[F',
    '\x01',
    '\x02',
    '\x05',
    '\x06',
    '\x1bb',
    '\x1bf',
    '\x1b[1;5~',
    '\x1b[5~',
    '\x1b[6~',
  ])('does not count cursor movement %j on an empty line as a submission', (key) => {
    const drafts = new DraftTracker();
    drafts.typed('t', key);
    expect(drafts.has('t')).toBe(false);
    expect(drafts.typed('t', '\r')).toBe(false);
  });

  it('still counts Enter after a history recall followed by Left Arrow', () => {
    const drafts = new DraftTracker();
    expect(drafts.typed('t', '\x1b[A\x1b[D\r')).toBe(true);
  });
});
