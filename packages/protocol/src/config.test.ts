import { describe, expect, it } from 'vitest';
import { configSchema } from './config.ts';

describe('configSchema shortcuts', () => {
  it('gives a configuration without shortcuts an empty entry', () => {
    expect(configSchema.parse({}).shortcuts).toEqual({});
  });

  it('keeps the shortcuts that the file gives, also null and names that the app does not know', () => {
    const shortcuts = {
      rename: 'Alt+N',
      archive: null,
      noSuchAction: 'Alt+Q',
      editor: 'not a key',
    };
    expect(configSchema.parse({ shortcuts }).shortcuts).toEqual(shortcuts);
  });

  it('loads a configuration whose shortcuts hold a value that is not a key string', () => {
    const shortcuts = { archive: false, rename: 7, editor: 'Mod+Shift+E' };
    expect(configSchema.safeParse({ shortcuts }).success).toBe(true);
    expect(configSchema.parse({ shortcuts }).shortcuts).toEqual(shortcuts);
  });
});
