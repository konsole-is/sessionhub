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

describe('configSchema terminal.shellRows', () => {
  it('opens at most two shell rows by default, also when the file sets other terminal settings', () => {
    expect(configSchema.parse({}).terminal.shellRows).toBe(2);
    expect(configSchema.parse({ terminal: { fontSize: 15 } }).terminal.shellRows).toBe(2);
  });

  it('takes a whole number from 1 to 4, and refuses any other', () => {
    for (const shellRows of [1, 4])
      expect(configSchema.parse({ terminal: { shellRows } }).terminal.shellRows).toBe(shellRows);
    for (const shellRows of [0, 5, 2.5])
      expect(configSchema.safeParse({ terminal: { shellRows } }).success).toBe(false);
  });

  it('takes the old shellColumns setting as shellRows when the file has no shellRows', () => {
    const parsed = configSchema.parse({ terminal: { fontSize: 15, shellColumns: 3 } }).terminal;
    expect(parsed).toMatchObject({ fontSize: 15, shellRows: 3 });
    expect(parsed).not.toHaveProperty('shellColumns');
  });

  it('keeps shellRows when the file has both settings', () => {
    expect(
      configSchema.parse({ terminal: { shellRows: 1, shellColumns: 3 } }).terminal.shellRows,
    ).toBe(1);
  });

  it('refuses an old shellColumns setting outside 1 to 4', () => {
    expect(configSchema.safeParse({ terminal: { shellColumns: 5 } }).success).toBe(false);
  });
});

describe('configSchema speech', () => {
  it('gives a configuration without speech the Moonshine model', () => {
    expect(configSchema.parse({}).speech).toEqual({ model: 'moonshine-base' });
  });

  it('keeps the Parakeet model', () => {
    expect(configSchema.parse({ speech: { model: 'parakeet-tdt-0.6b' } }).speech.model).toBe(
      'parakeet-tdt-0.6b',
    );
  });

  it('refuses a speech model that it does not know', () => {
    expect(configSchema.safeParse({ speech: { model: 'whisper' } }).success).toBe(false);
  });
});
