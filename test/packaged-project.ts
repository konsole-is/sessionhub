import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { RpcClient } from '@sessionhub/protocol';
import { connectToDaemon, resolvePaths } from '@sessionhub/protocol/node';
import { waitFor } from './e2e/harness.ts';

const paths = resolvePaths();
const work = realpathSync.native('.');
assert.equal(realpathSync.native(paths.runtimeDir), join(work, 'run'));
assert.equal(realpathSync.native(paths.stateDir), join(work, 'state'));
const storage = join(work, 'state', 'project-files');
const bytes = Buffer.of(0, 1, 255);

async function share(client: RpcClient) {
  const { id: projectId } = await client.request('projects.create', { name: 'Package test' });
  const path = join(work, 'shared file.bin');
  writeFileSync(path, bytes);
  const { id: fileId, version } = await client.request('projects.share', { projectId, path });
  writeFileSync(path, 'changed after sharing');
  const read = () => client.request('projects.file', { projectId, fileId, version });
  const copy = await read();
  assert('path' in copy && copy.reason === 'binary');
  assert.equal(
    realpathSync.native(copy.path),
    join(storage, projectId, 'current', 'references', `${fileId}-v${version}`),
  );
  assert.deepEqual(readFileSync(copy.path), bytes);
  assert.equal(statSync(copy.path).mode & 0o222, 0);

  chmodSync(copy.path, 0o600);
  writeFileSync(copy.path, 'edited copy');
  chmodSync(copy.path, 0o400);
  assert.deepEqual(await read(), copy);
  assert.deepEqual(readFileSync(copy.path), bytes);
  assert.equal(statSync(copy.path).mode & 0o222, 0);
}

function onlyEntry(directory: string) {
  const entries = readdirSync(directory);
  assert.equal(entries.length, 1, directory);
  return entries[0]!;
}

function interrupt() {
  const project = join(storage, onlyEntry(storage));
  const refs = join(project, 'current', 'references');
  const copy = join(refs, onlyEntry(refs));
  assert.equal(realpathSync.native(copy), copy);
  assert.equal(statSync(copy).nlink, 1);
  assert.deepEqual(readFileSync(copy), bytes);
  chmodSync(copy, 0o600);
  writeFileSync(copy, 'unfinished repair');
  const staged = join(project, 'blobs', `.${randomUUID()}.tmp`);
  writeFileSync(staged, bytes.subarray(0, 1), { flag: 'wx', mode: 0o400 });
}

async function recover(client: RpcClient) {
  const projectId = onlyEntry(storage);
  const { design } = await client.request('projects.get', { projectId });
  assert(design);
  assert.equal(design.files.length, 1);
  const { id: fileId, version } = design.files[0]!;
  const project = join(storage, projectId);
  const path = join(project, 'current', 'references', `${fileId}-v${version}`);
  // A file request can repair the copy itself. Check startup recovery before sending one.
  await waitFor(() => {
    const info = statSync(path, { throwIfNoEntry: false });
    return !!info && !(info.mode & 0o222) && readdirSync(join(project, 'blobs')).length === 1;
  }, 'Startup did not restore the read-only copy and remove the abandoned write');
  assert.deepEqual(readFileSync(path), bytes);
  const copy = await client.request('projects.file', { projectId, fileId, version });
  assert('path' in copy && realpathSync.native(copy.path) === path);

  await client.request('projects.delete', { projectId });
  assert.deepEqual(readdirSync(storage), []);
}

const phase = process.argv[2];
if (phase === 'interrupt') interrupt();
else {
  assert(phase === 'share' || phase === 'recover');
  const client = await connectToDaemon(paths, 5000, { timeoutMs: 15000 });
  try {
    if (phase === 'share') await share(client);
    else await recover(client);
  } finally {
    client.close();
  }
}
