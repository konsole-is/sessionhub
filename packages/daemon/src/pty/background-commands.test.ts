import { spawn } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { readProcesses, runsBackgroundCommands, type ProcessRow } from './background-commands.ts';

const row = (pid: number, ppid: number, pgid: number, tpgid = 0): ProcessRow => ({
  pid,
  ppid,
  pgid,
  tpgid,
});

describe('runsBackgroundCommands', () => {
  // A terminal shell 10 runs the agent 20 as its foreground job. The agent's MCP server 21
  // stays in the agent's group.
  const agent = [row(10, 1, 10, 20), row(20, 10, 20, 20), row(21, 20, 20, 20)];

  it('is false for an agent with only its own helpers', () => {
    expect(runsBackgroundCommands(agent, 10)).toBe(false);
  });

  it('is true when the agent runs a command in a group of its own', () => {
    expect(runsBackgroundCommands([...agent, row(30, 20, 30), row(31, 30, 30)], 10)).toBe(true);
  });

  it('finds a command that a helper of the agent started', () => {
    expect(runsBackgroundCommands([...agent, row(40, 21, 40)], 10)).toBe(true);
  });

  it('ignores processes of other terminals', () => {
    expect(runsBackgroundCommands([...agent, row(50, 1, 50), row(51, 50, 51)], 10)).toBe(false);
  });

  it('is false when the shell is not in the list', () => {
    expect(runsBackgroundCommands(agent, 99)).toBe(false);
  });
});

describe('readProcesses', () => {
  const started = (script: string) => {
    const shell = spawn('sh', ['-c', script], { detached: true, stdio: 'ignore' });
    return { shell, stop: () => process.kill(-shell.pid!, 'SIGKILL') };
  };

  it.skipIf(process.platform === 'win32')(
    'shows a command that runs in a new process group under a shell',
    async () => {
      const { shell, stop } = started('setsid sleep 30 & wait');
      try {
        await vi.waitFor(async () =>
          expect(runsBackgroundCommands(await readProcesses(), shell.pid!)).toBe(true),
        );
      } finally {
        stop();
        // setsid moved the sleep out of the shell's group.
        for (const row of await readProcesses())
          if (row.ppid === shell.pid) process.kill(row.pid, 'SIGKILL');
      }
    },
  );

  it.skipIf(process.platform === 'win32')(
    'does not count a command in the group of the shell',
    async () => {
      const { shell, stop } = started('sleep 30 & wait');
      try {
        await vi.waitFor(async () => {
          const rows = await readProcesses();
          expect(rows.some((row) => row.ppid === shell.pid)).toBe(true);
          expect(runsBackgroundCommands(rows, shell.pid!)).toBe(false);
        });
      } finally {
        stop();
      }
    },
  );
});
