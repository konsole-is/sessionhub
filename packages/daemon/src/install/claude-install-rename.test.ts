import type * as fs from 'node:fs';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { install } from './claude-install.ts';

vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof fs>()),
  renameSync: () => {
    throw new Error('rename failed');
  },
}));

describe('install when the rename of settings.json fails', () => {
  it('fails, leaves settings.json as it was and leaves no temporary file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-claude-'));
    writeFileSync(join(dir, 'settings.json'), '{"model":"opus"}');

    await expect(install(dir, { command: 'sessionhub', args: [] })).rejects.toThrow(
      'rename failed',
    );
    expect(readFileSync(join(dir, 'settings.json'), 'utf8')).toBe('{"model":"opus"}');
    expect(readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });
});
