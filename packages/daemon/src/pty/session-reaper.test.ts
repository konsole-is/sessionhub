import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { TerminalHost } from './terminal-host.ts';

it.runIf(process.platform === 'linux')(
  'reports the shell PID before the shell can print its first prompt',
  async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'reaper-'));
    const reaper = join(cwd, 'session-reaper');
    const source = join(import.meta.dirname, 'session-reaper.c');
    // Let the child run first, as when a busy runner schedules the parent late.
    execFileSync('cc', [source, '-Wl,--wrap=fork', '-x', 'c', '-', '-o', reaper], {
      input: `
        #include <unistd.h>
        pid_t __real_fork(void);
        pid_t __wrap_fork(void) {
            pid_t pid = __real_fork();
            if (pid > 0) usleep(100000);
            return pid;
        }
      `,
    });
    const host = new TerminalHost();
    const script = 'read -r status < /proc/$PPID/comm; echo "$status $$"; read line';
    host.spawn({
      id: 'shell',
      shell: reaper,
      args: ['/bin/sh', '-c', script],
      cwd,
      env: {},
    });
    try {
      await expect.poll(() => host.buffer('shell').trim()).toMatch(/^shell:(\d+) \1$/);
    } finally {
      await host.killAll();
      await host.waitForExit('shell', 2000);
    }
  },
);
