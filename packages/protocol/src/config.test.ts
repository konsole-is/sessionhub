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
});
