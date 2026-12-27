import { expect, it } from 'vitest';
import { hasTray } from './tray-host.ts';

const answer = (text: string) => async () =>
  `method return time=1.7 sender=:1.24 -> destination=:1.4 serial=7 reply_serial=2\n   variant       boolean ${text}\n`;
const refused = async () => {
  throw new Error('org.freedesktop.DBus.Error.ServiceUnknown');
};

it('believes what the Linux desktop says', async () => {
  expect(await hasTray('linux', answer('true'))).toBe(true);
  expect(await hasTray('linux', answer('false'))).toBe(false);
});

it('takes no answer on Linux as no tray', async () => {
  expect(await hasTray('linux', refused)).toBe(false);
});

it.each(['darwin', 'win32'] as const)('always finds the tray of %s', async (platform) => {
  expect(await hasTray(platform, refused)).toBe(true);
});
