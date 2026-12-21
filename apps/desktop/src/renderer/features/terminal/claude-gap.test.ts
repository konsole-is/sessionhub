import { expect, it } from 'vitest';
import { claudeGap } from './claude-gap.ts';

const gap = (rows: string[]) => claudeGap(rows.length, (y) => rows[y] ?? '');

it.each(['Last reply', '  continued'])('preserves blank lines before "%s" in Claude', (reply) => {
  expect(
    gap(['Welcome', '', '', '', reply, '  ◐ medium · /effort', '────', '❯\u00a0', '────']),
  ).toBeUndefined();
});

it('keeps one blank line above all the command suggestions', () => {
  expect(
    gap(['Welcome', '', '', '', '  ❯ /help', '    /history', '────', '❯\u00a0/h', '────']),
  ).toEqual({ footer: 4, gap: 2 });
});

it('leaves sent messages and unrecognized screens alone', () => {
  expect(gap(['Welcome', '', '', '────', '❯ sent'])).toBeUndefined();
  expect(gap(['Welcome', '', '', '❯\u00a0'])).toBeUndefined();
});
