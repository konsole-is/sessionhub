import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loginShellPath } from './login-shell.ts';

function fakeShell(script: string): string {
  const file = join(mkdtempSync(join(tmpdir(), 'sessionhub-shell-')), 'shell');
  writeFileSync(file, `#!/bin/sh\n${script}\n`);
  chmodSync(file, 0o755);
  return file;
}

// Windows gives an app the full PATH, so the app does not ask a login shell there.
describe.skipIf(process.platform === 'win32')('loginShellPath', () => {
  it('resolves to the PATH that the shell prints', async () => {
    const shell = fakeShell('PATH=/opt/tools/bin:/usr/bin; eval "$2"');
    await expect(loginShellPath(shell)).resolves.toBe('/opt/tools/bin:/usr/bin');
  });

  it('resolves to null in time when the shell ignores SIGTERM and never ends', async () => {
    const shell = fakeShell("trap '' TERM; while :; do sleep 1; done");
    const started = Date.now();
    await expect(loginShellPath(shell, 300)).resolves.toBeNull();
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('resolves as soon as the shell prints the PATH, when the shell stays open', async () => {
    const shell = fakeShell(
      `PATH=/opt/tools/bin; eval "$2"; trap '' TERM; while :; do sleep 1; done`,
    );
    const started = Date.now();
    await expect(loginShellPath(shell, 1500)).resolves.toBe('/opt/tools/bin');
    expect(Date.now() - started).toBeLessThan(1000);
    // Lets the timer kill the shell before the test ends.
    await new Promise((resolve) => setTimeout(resolve, 1500));
  });

  it('resolves to null when the shell cannot run', async () => {
    await expect(loginShellPath('/nonexistent/shell')).resolves.toBeNull();
  });
});
