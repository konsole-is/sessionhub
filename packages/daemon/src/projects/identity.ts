import { createPrivateKey, createPublicKey, randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, linkSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makePrivateDir } from '../private-dir.ts';
import type { Store } from '../store/store.ts';

/** Who this daemon is: the member id of its person, and the key pair of this machine. */
export interface Identity {
  memberId: string;
  /** 32 bytes. Ed25519 makes the key pair from it. */
  deviceSeed: Buffer;
  /** The Ed25519 public key of `deviceSeed`, in hex. */
  devicePublicKey: string;
}

const SEED_FILE = 'device.seed';
const SEED_BYTES = 32;
/** The DER head of a PKCS8 Ed25519 private key. The 32 bytes of the seed follow it. */
const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

/**
 * Reads the identity of this daemon, and makes the parts that are missing. The member id
 * is in the store. The seed is in the file `device.seed` of the state folder, open only to
 * the owner. Throws when that file exists with a length other than 32 bytes, and leaves the
 * file as it is.
 */
export function loadIdentity(store: Store, stateDir: string): Identity {
  const memberId = store.valueOnce('member_id', randomUUID());
  const deviceSeed = loadSeed(join(stateDir, SEED_FILE), stateDir);
  return { memberId, deviceSeed, devicePublicKey: publicKeyOf(deviceSeed) };
}

/** The Ed25519 public key of a 32-byte seed, in hex. */
export function publicKeyOf(seed: Buffer): string {
  const privateKey = createPrivateKey({
    key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]),
    format: 'der',
    type: 'pkcs8',
  });
  // The last 32 bytes of the SPKI DER form are the raw public key.
  return createPublicKey(privateKey)
    .export({ format: 'der', type: 'spki' })
    .subarray(-SEED_BYTES)
    .toString('hex');
}

function loadSeed(file: string, stateDir: string): Buffer {
  if (!existsSync(file)) {
    makePrivateDir(stateDir);
    // The link publishes a seed that is complete, and fails when another daemon published one
    // first. A file that is made empty and filled after would show a reader an empty seed.
    const draft = `${file}.${process.pid}.${randomUUID()}`;
    writeFileSync(draft, randomBytes(SEED_BYTES), { mode: 0o600, flag: 'wx' });
    try {
      linkSync(draft, file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    } finally {
      rmSync(draft, { force: true });
    }
  }
  // A file from a backup or an older copy can have a wider mode.
  chmodSync(file, 0o600);
  const seed = readFileSync(file);
  if (seed.length !== SEED_BYTES)
    throw new Error(
      `${file} holds ${seed.length} bytes, not ${SEED_BYTES}. Move it away to make a new device key.`,
    );
  return seed;
}
