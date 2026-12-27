import { expect, it } from 'vitest';
import { thisCopy, replacement } from './second-start.ts';

const other = { version: '9.9.9', execPath: '/new/sessionhub', args: ['--flag'] };

it('gives way to another version while the window is hidden', () => {
  expect(replacement(other, true)).toEqual({ execPath: '/new/sessionhub', args: ['--flag'] });
});

it('stays while the owner sees the window', () => {
  expect(replacement(other, false)).toBeNull();
});

it('stays for a second start of the same version', () => {
  expect(replacement(thisCopy(), true)).toBeNull();
});

it.each([undefined, null, {}])('stays for an old version that says nothing: %j', (started) => {
  expect(replacement(started, true)).toBeNull();
});
