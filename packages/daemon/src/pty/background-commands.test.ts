import { spawn } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { readProcesses, runsBackgroundCommands, type ProcessRow } from './background-commands.ts';

const row = (pid: number, ppid: number, pgid: number, tpgid = 0, zombie = false): ProcessRow => ({
  pid,
  ppid,
  pgid,
  tpgid,
  zombie,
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

  it('does not count a process of the shell outside the agent, such as a prompt worker', () => {
    expect(runsBackgroundCommands([...agent, row(50, 10, 50), row(51, 50, 50)], 10)).toBe(false);
  });

  it('does not count a command that ended and waits for its parent', () => {
    expect(runsBackgroundCommands([...agent, row(60, 20, 60, 0, true)], 10)).toBe(false);
  });

  it('is false when the shell runs no job in the foreground, or is not in the list', () => {
    const idleShell = [row(10, 1, 10, 10), row(70, 10, 70)];
    expect(runsBackgroundCommands(idleShell, 10)).toBe(false);
    expect(runsBackgroundCommands(agent, 99)).toBe(false);
  });
});

describe('readProcesses', () => {
  /** Ends a process group, also one that ended already. */
  const end = (group: number) => {
    try {
      process.kill(-group, 'SIGKILL');
    } catch {
      // It ended already.
    }
  };

  it('lists the parent and the process group of each process', async () => {
    // A parent that starts a sleep in a process group of its own, and waits.
    const starter =
      "require('node:child_process').spawn('sleep', ['30'], { detached: true, stdio: 'ignore' }); setInterval(() => {}, 1000);";
    const shell = spawn(process.execPath, ['-e', starter], { detached: true, stdio: 'ignore' });
    let sleep: ProcessRow | undefined;
    try {
      await vi.waitFor(
        async () => {
          // Right after the fork, the child is still in the group of its parent, until it
          // starts a group of its own. Wait for that, as ps can see it in between.
          sleep = (await readProcesses()).find((row) => row.ppid === shell.pid);
          expect(sleep).toBeDefined();
          expect(sleep!.pgid).toBe(sleep!.pid);
        },
        { timeout: 10_000 },
      );
      expect(sleep!.pgid).toBe(sleep!.pid);
      expect(sleep!.pgid).not.toBe(shell.pid);
      expect(sleep!.zombie).toBe(false);
    } finally {
      if (sleep) end(sleep.pgid);
      end(shell.pid!);
    }
  });
});
