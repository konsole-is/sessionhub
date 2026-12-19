import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { RpcClient } from '@sessionhub/protocol';
import { connectToDaemon, resolvePaths } from '@sessionhub/protocol/node';

import { windowsLacks } from '../../../test/platform.ts';
import { waitTimeout } from '../../../test/timeouts.ts';

const main = fileURLToPath(new URL('../src/main.ts', import.meta.url));

async function waitFor<T>(check: () => T | Promise<T>, timeoutMs = waitTimeout): Promise<T> {
  const started = Date.now();
  for (;;) {
    try {
      const value = await check();
      if (value) return value;
    } catch {
      // Not ready yet.
    }
    if (Date.now() - started > timeoutMs) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe('sessionhubd', () => {
  let daemon: ChildProcess | undefined;
  let client: RpcClient | undefined;

  afterEach(async () => {
    client?.close();
    if (daemon && daemon.exitCode === null) {
      const exited = new Promise((resolve) => daemon!.once('exit', resolve));
      daemon.kill('SIGTERM');
      await exited;
    }
  });

  it.skipIf(windowsLacks('file modes'))(
    'gives session shells the umask of the daemon and keeps the database private',
    async () => {
      const home = mkdtempSync(join(tmpdir(), 'sessionhub-main-'));
      const env = {
        PATH: process.env.PATH,
        HOME: home,
        TMPDIR: process.env.TMPDIR,
        SHELL: '/bin/sh',
        SESSIONHUB_RUNTIME_DIR: join(home, 'run'),
        SESSIONHUB_STATE_DIR: join(home, 'state', 'sessionhub'),
        SESSIONHUB_CONFIG_DIR: join(home, 'config'),
      };
      const paths = resolvePaths(env);
      mkdirSync(paths.configDir, { recursive: true });
      writeFileSync(
        paths.config,
        JSON.stringify({
          agents: { idle: { command: 'true', resume: null } },
          defaultAgent: 'idle',
          hosts: { github: { enabled: false } },
        }),
      );
      // A known umask that differs from the private 077, whatever the umask of the runner.
      daemon = spawn('/bin/sh', ['-c', 'umask 022 && exec "$0" "$1"', process.execPath, main], {
        env,
        stdio: 'ignore',
      });
      client = await waitFor(() => connectToDaemon(paths, 200));

      const session = await client.request('sessions.create', { cwd: home });
      const shell = await client.request('terminals.openShell', { sessionId: session.id });
      const file = join(home, 'umask.txt');
      await client.request('terminals.write', { terminalId: shell.id, data: `umask > ${file}\r` });
      const printed = await waitFor(() =>
        existsSync(file) ? readFileSync(file, 'utf8').trim() : '',
      );

      expect(Number.parseInt(printed, 8)).toBe(0o022);
      expect(statSync(paths.database).mode & 0o777).toBe(0o600);
    },
    20_000,
  );
});
