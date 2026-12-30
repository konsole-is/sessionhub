import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { expect, it } from 'vitest';
import { writeProgram } from '../../test/fake-program.ts';
import { GeminiServer } from './gemini-server.ts';

it.skipIf(process.platform === 'win32')(
  'releases concurrent starts and allows retry when the launcher ignores SIGTERM',
  async () => {
    const home = mkdtempSync(join(tmpdir(), 'gemini-server-'));
    const env = { ...process.env, HOME: home, PATH: home + delimiter + process.env.PATH };
    writeProgram(
      home,
      'agy',
      `
      case "$*" in
        'server status')
          if test -f ready; then
            printf 'Status: running\\nMode: local\\nVersion: 1.6.3\\nAuth: ok\\n'
          else
            echo 'Status: inactive'
          fi ;;
        'server start')
          trap '' TERM
          exec sleep 2 ;;
        --version) echo 1.6.3 ;;
        *) exit 1 ;;
      esac
    `,
    );
    const server = new GeminiServer();
    const first = server.ensure(env, { timeout: 500 });
    expect(server.ensure(env)).toBe(first);
    await expect(first).rejects.toMatchObject({
      code: 'gemini_server_failed',
      message: expect.stringContaining('timed out'),
    });
    writeFileSync(join(home, 'ready'), '');
    await expect(server.ensure(env)).resolves.toBeUndefined();
  },
);
