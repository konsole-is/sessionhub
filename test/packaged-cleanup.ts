import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { join } from 'node:path';
import { connectToDaemon, resolvePaths } from '@sessionhub/protocol/node';
import { waitFor } from './e2e/harness.ts';

const paths = resolvePaths();
const work = realpathSync.native('.');
assert.equal(realpathSync.native(paths.runtimeDir), join(work, 'run'));
assert.equal(realpathSync.native(paths.stateDir), join(work, 'state'));
const cwd = join(work, 'repo');
const host = '127.0.0.1';

// Stop must still find the server after its launcher exits and the session marker is gone.
writeFileSync(
  join(cwd, 'launch.cjs'),
  `
  const child = require('node:child_process').spawn(process.execPath, ['server.cjs', process.argv[2]], {
    detached: true, stdio: 'ignore', env: {},
  });
  child.unref();
`,
);
writeFileSync(
  join(cwd, 'server.cjs'),
  `
  process.on('SIGHUP', () => {});
  process.on('SIGTERM', () => {});
  setTimeout(() => process.exit(), 60_000);
  const server = require('node:net').createServer(socket => socket.write('!'));
  server.listen(0, '127.0.0.1', () => {
    require('node:fs').writeFileSync(process.argv[2], String(server.address().port));
  });
`,
);

const client = await connectToDaemon(paths, 5000, { timeoutMs: 30_000 });

async function start(name: string) {
  const { id } = await client.request('sessions.create', { cwd, inMainCheckout: true });
  const shell = await client.request('terminals.openShell', { sessionId: id });
  await client.request('terminals.write', {
    terminalId: shell.id,
    data: `node launch.cjs ${name} && echo done > ${name}.done\r`,
  });
  const file = join(cwd, name);
  await waitFor(
    () => existsSync(file + '.done') && existsSync(file) && !!readFileSync(file, 'utf8'),
    `The ${name} server did not start or its launcher did not exit`,
    30_000,
  );
  const port = Number(readFileSync(file, 'utf8'));
  assert(port > 0);
  return { id, port };
}

async function stop({ id, port }: { id: string; port: number }) {
  const socket = connect(port, host);
  try {
    const [reply] = await once(socket, 'data', { signal: AbortSignal.timeout(5000) });
    assert.equal(String(reply), '!');
  } finally {
    socket.destroy();
  }
  await client.request('sessions.stop', { sessionId: id });
  const sessions = await client.request('sessions.list', {});
  assert.equal(sessions.find((session) => session.id === id)?.state, 'ended');
  const probe = createServer();
  probe.listen(port, host);
  await once(probe, 'listening');
  probe.close();
}

try {
  const other = await start('other');
  await stop(await start('first'));
  await stop(other);
  console.log(
    'The packaged daemon released both ports and kept the other session running until Stop.',
  );
} finally {
  client.close();
}
