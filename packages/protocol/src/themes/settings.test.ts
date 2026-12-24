import { describe, expect, it } from 'vitest';
import { configSchema } from '../config.ts';
import { midnight, themeInUse, themeSettingsSchema } from './index.ts';

const read = (theme?: unknown) => configSchema.parse(theme === undefined ? {} : { theme }).theme;

describe('the theme settings', () => {
  it('start with Midnight and with animations', () => {
    expect(read()).toEqual({ use: midnight.id, animations: true });
  });

  it('never make the configuration invalid, and keep each value that can be read', () => {
    for (const broken of [null, 5, 'neon', []]) expect(read(broken)).toEqual(read());
    expect(read({ use: 7, animations: false })).toEqual({ use: midnight.id, animations: false });
    expect(read({ use: 'neon', animations: 'no' })).toEqual({ use: 'neon', animations: true });
  });

  it('keep the name of a theme from a newer version, which shows as Midnight here', () => {
    const settings = read({ use: 'aurora' });
    expect(settings.use).toBe('aurora');
    expect(themeInUse(settings)).toBe(midnight);
  });

  it('do not share values between two configurations', () => {
    expect(read()).not.toBe(read());
  });
});

describe('themeInUse', () => {
  it('leaves the drawings out when animations are off', () => {
    const settings = themeSettingsSchema.parse({ use: 'christmas' });
    expect(themeInUse(settings).scenes).not.toHaveLength(0);
    expect(themeInUse({ ...settings, animations: false })).toMatchObject({
      id: 'christmas',
      scenes: [],
    });
  });

  it('is Midnight for a daemon that has no theme settings', () => {
    expect(themeInUse(undefined)).toBe(midnight);
  });
});
