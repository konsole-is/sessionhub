import { mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { windowsLacks } from '../../../../test/platform.ts';
import { makeSpawnHelperExecutable } from './spawn-helper.ts';

function fakePty(mode: number): { dir: string; helper: string } {
  const dir = mkdtempSync(join(tmpdir(), 'sessionhub-pty-'));
  const folder = join(dir, 'prebuilds', `${process.platform}-${process.arch}`);
  mkdirSync(folder, { recursive: true });
  const helper = join(folder, 'spawn-helper');
  writeFileSync(helper, '', { mode });
  return { dir, helper };
}

describe('makeSpawnHelperExecutable', () => {
  it.skipIf(windowsLacks('file modes'))('sets the execute bit on a helper that lacks it', () => {
    const { dir, helper } = fakePty(0o644);
    expect(makeSpawnHelperExecutable(dir)).toEqual([helper]);
    expect(statSync(helper).mode & 0o777).toBe(0o755);
  });

  it.skipIf(windowsLacks('file modes'))(
    'leaves an executable helper and a missing one alone',
    () => {
      const { dir } = fakePty(0o755);
      expect(makeSpawnHelperExecutable(dir)).toEqual([]);
    },
  );
});
