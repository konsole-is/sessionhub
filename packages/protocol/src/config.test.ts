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

describe('configSchema terminal.shellColumns', () => {
  it('opens at most two shell columns by default, also when the file sets other terminal settings', () => {
    expect(configSchema.parse({}).terminal.shellColumns).toBe(2);
    expect(configSchema.parse({ terminal: { fontSize: 15 } }).terminal.shellColumns).toBe(2);
  });

  it('takes a whole number from 1 to 4, and refuses any other', () => {
    for (const shellColumns of [1, 4])
      expect(configSchema.parse({ terminal: { shellColumns } }).terminal.shellColumns).toBe(
        shellColumns,
      );
    for (const shellColumns of [0, 5, 2.5])
      expect(configSchema.safeParse({ terminal: { shellColumns } }).success).toBe(false);
  });
});
