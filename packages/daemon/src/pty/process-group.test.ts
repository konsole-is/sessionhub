import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { foregroundGroupsFromPs } from './process-group.ts';

describe.skipIf(process.platform === 'win32')('foregroundGroupsFromPs', () => {
  afterEach(() => void vi.unstubAllEnvs());

  /** Puts a shell script in the place of `ps`. */
  const fakePs = (script: string) => {
    const folder = mkdtempSync(join(tmpdir(), 'sessionhub-ps-'));
    writeFileSync(join(folder, 'ps'), `#!/bin/sh\n${script}\n`);
    chmodSync(join(folder, 'ps'), 0o755);
    vi.stubEnv('PATH', `${folder}:${process.env.PATH}`);
  };

  it('gives the group of each process that ps lists', async () => {
    fakePs("printf '  10   12\\n  20    0\\n'; exit 1");
    expect(await foregroundGroupsFromPs([10, 20, 30])).toEqual(new Map([[10, 12]]));
  });

  it('gives no group and no failure when ps finds no process', async () => {
    fakePs('exit 1');
    expect(await foregroundGroupsFromPs([10])).toEqual(new Map());
  });

  it('gives null when ps reports an error', async () => {
    fakePs("echo 'ps: cannot read the processes' >&2; exit 1");
    expect(await foregroundGroupsFromPs([10])).toBeNull();
  });

  it('gives null when ps does not answer in time', async () => {
    fakePs('exec sleep 10');
    expect(await foregroundGroupsFromPs([10])).toBeNull();
  });

  it('gives null when ps does not start', async () => {
    vi.stubEnv('PATH', '/nonexistent');
    expect(await foregroundGroupsFromPs([10])).toBeNull();
  });
});
