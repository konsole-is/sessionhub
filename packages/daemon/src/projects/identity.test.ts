import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { windowsLacks } from '../../../../test/platform.ts';
import { memoryStore } from '../../test/helpers.ts';
import type { Store } from '../store/store.ts';
import { loadIdentity, publicKeyOf } from './identity.ts';

describe('loadIdentity', () => {
  let stateDir: string;
  let store: Store;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'sessionhub-identity-'));
    store = memoryStore();
  });

  afterEach(() => rmSync(stateDir, { recursive: true, force: true }));

  it('gives the Ed25519 public key of a seed', () => {
    // Test vector 1 of RFC 8032.
    const seed = Buffer.from(
      '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60',
      'hex',
    );
    expect(publicKeyOf(seed)).toBe(
      'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a',
    );
  });

  it('keeps the member id and the seed from one load to the next', () => {
    const first = loadIdentity(store, stateDir);
    const second = loadIdentity(store, stateDir);
    expect(second.memberId).toBe(first.memberId);
    expect(second.deviceSeed.equals(first.deviceSeed)).toBe(true);
    expect(second.devicePublicKey).toBe(publicKeyOf(first.deviceSeed));
    expect(first.memberId).toMatch(/^[0-9a-f-]{36}$/);
    expect(first.deviceSeed).toHaveLength(32);
  });

  it.skipIf(windowsLacks('file modes'))(
    'writes the seed to a file that only the owner can read',
    () => {
      const identity = loadIdentity(store, stateDir);
      const file = join(stateDir, 'device.seed');
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(readFileSync(file).equals(identity.deviceSeed)).toBe(true);
    },
  );

  it('leaves only the seed file in the state folder', () => {
    loadIdentity(store, stateDir);
    loadIdentity(store, stateDir);
    expect(readdirSync(stateDir)).toEqual(['device.seed']);
  });

  it('keeps a seed file that another daemon made first', () => {
    const file = join(stateDir, 'device.seed');
    const seed = Buffer.alloc(32, 7);
    writeFileSync(file, seed, { mode: 0o600 });
    expect(loadIdentity(store, stateDir).deviceSeed.equals(seed)).toBe(true);
    expect(readdirSync(stateDir)).toEqual(['device.seed']);
  });

  it('makes the state folder when it is missing', () => {
    const missing = join(stateDir, 'state');
    expect(loadIdentity(store, missing).deviceSeed).toHaveLength(32);
    if (!windowsLacks('file modes')) expect(statSync(missing).mode & 0o777).toBe(0o700);
  });

  it.skipIf(windowsLacks('file modes'))(
    'closes a seed file that is open to others before it reads it',
    () => {
      const first = loadIdentity(store, stateDir);
      const file = join(stateDir, 'device.seed');
      chmodSync(file, 0o644);
      expect(loadIdentity(store, stateDir).deviceSeed.equals(first.deviceSeed)).toBe(true);
      expect(statSync(file).mode & 0o777).toBe(0o600);
    },
  );

  it('takes the member id that the store already holds', () => {
    store.setValue('member_id', 'kept');
    expect(loadIdentity(store, stateDir).memberId).toBe('kept');
  });

  it('refuses a seed file of the wrong length, and leaves it as it is', () => {
    const file = join(stateDir, 'device.seed');
    writeFileSync(file, Buffer.alloc(5), { mode: 0o600 });
    expect(() => loadIdentity(store, stateDir)).toThrow(/device\.seed/);
    expect(readFileSync(file)).toHaveLength(5);
  });
});
