import assert from 'node:assert/strict';
import {
  chmodSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { connectToDaemon, resolvePaths } from '@sessionhub/protocol/node';

const paths = resolvePaths();
const work = realpathSync.native('.');
assert.equal(realpathSync.native(paths.runtimeDir), join(work, 'run'));
assert.equal(realpathSync.native(paths.stateDir), join(work, 'state'));
const client = await connectToDaemon(paths, 5000, { timeoutMs: 15000 });
try {
  const { id: projectId } = await client.request('projects.create', { name: 'Package test' });
  const path = join(work, 'shared file.bin');
  const bytes = Buffer.of(0, 1, 255);
  writeFileSync(path, bytes);
  const { id: fileId, version } = await client.request('projects.share', { projectId, path });
  writeFileSync(path, 'changed after sharing');
  const read = () => client.request('projects.file', { projectId, fileId, version });
  const copy = await read();
  assert('path' in copy && copy.reason === 'binary');
  const storage = join(work, 'state', 'project-files');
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

  await client.request('projects.delete', { projectId });
  assert.deepEqual(readdirSync(storage), []);
} finally {
  client.close();
}
