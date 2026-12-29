import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { slashed } from '../../../../test/platform.ts';
import { isHeldOpen } from '../worktrees/folders-in-use.ts';
import { findGitBash } from './git-bash.ts';
import {
  allowShellStartup,
  excludePrompt,
  readShellState,
  shellStateFiles,
} from './shell-state.ts';
import { TerminalHost } from './terminal-host.ts';

const windows = process.platform === 'win32';
const newFolder = (name = 'sessionhub-shell-') => mkdtempSync(join(tmpdir(), name));

it('waits for the current launch and confirmed job membership before releasing Bash', () => {
  const { stateFile } = shellStateFiles(newFolder(), 't', undefined, true);
  const attach = vi.fn(() => false);
  const release = () => allowShellStartup(stateFile, 'current', attach);
  expect(release()).toBe(false);
  for (const request of ['101:previous', '101:cur', ':current', '0:current']) {
    writeFileSync(stateFile, request);
    expect(release()).toBe(false);
  }
  expect(attach).not.toHaveBeenCalled();
  writeFileSync(stateFile, '107:current');
  expect(release()).toBe(false);
  expect(readFileSync(stateFile, 'utf8')).toBe('107:current');
  attach.mockReturnValue(true);
  expect(release()).toBe(true);
  expect(attach).toHaveBeenLastCalledWith(107);
  expect(readFileSync(stateFile, 'utf8')).toBe('tracked:current');
  expect(readShellState(stateFile)).toBeNull();
});

describe('readShellState', () => {
  it.each([
    ['busy', 'busy'],
    ['agent', 'busy'],
    ['mcp', 'busy'],
    ['gemini', 'busy'],
    ['idle', 'idle'],
    ['', null],
    ['something else', null],
  ])('reads %j as %j', (text, state) => {
    const file = join(newFolder(), 's.state');
    writeFileSync(file, text);
    expect(readShellState(file)).toBe(state);
  });

  it('is null before the shell writes its state', () => {
    expect(readShellState(join(newFolder(), 's.state'))).toBeNull();
  });
});

describe('excludePrompt', () => {
  it.each([
    ['/review', '/review'],
    ['/review the last commit', '/review'],
    ['a;b', 'a'],
    ['fix\nit', 'fix'],
  ])('names the start of the prompt %j', (prompt, start) => {
    expect(excludePrompt({}, prompt)).toEqual({ MSYS2_ARG_CONV_EXCL: start });
  });

  it('keeps the exclusions of the owner', () => {
    expect(excludePrompt({ MSYS2_ARG_CONV_EXCL: '/mnt' }, '/review')).toEqual({
      MSYS2_ARG_CONV_EXCL: '/mnt;/review',
    });
  });

  it('is empty for a prompt that starts with a space, which excludes everything', () => {
    expect(excludePrompt({}, ' /review')).toEqual({});
  });
});

// The bash of macOS is older than PS0, and sessionhub uses these files only on Windows.
describe.skipIf(process.platform === 'darwin')(
  'a bash that writes its state',
  { timeout: 60_000 },
  () => {
    let host: TerminalHost | undefined;

    afterEach(async () => {
      host?.kill('t');
      await host?.waitForExit('t', 5000);
      host = undefined;
    });

    /** Starts a bash whose owner has the start file `bashrc`, and waits for its first prompt. */
    async function start(
      bashrc = '',
      env: Record<string, string> = {},
      cwd = newFolder(),
      releaseFolder = false,
    ) {
      const home = newFolder();
      writeFileSync(join(home, '.bashrc'), bashrc);
      const states = join(newFolder(), 'shells');
      const { rcFile, stateFile } = shellStateFiles(states, 't', releaseFolder ? cwd : undefined);
      host = new TerminalHost();
      host.spawn({
        id: 't',
        shell: windows ? findGitBash() : '/bin/bash',
        args: ['--rcfile', slashed(rcFile), '-i'],
        cwd: releaseFolder ? states : cwd,
        env: { ...(process.env as Record<string, string>), HOME: home, ...env },
        stateFile,
      });
      await host.waitForOutput('t', 20_000);
      expect(host.runsJob('t'), host.buffer('t')).toBe(false);
      return { host, home, states, stateFile };
    }

    const becomes = (shell: TerminalHost, busy: boolean) =>
      vi.waitFor(() => expect(shell.runsJob('t'), shell.buffer('t')).toBe(busy), {
        timeout: 15_000,
        interval: 50,
      });

    /** A command that runs a program of the system, as an agent is one, until it is stopped. */
    const agent = `'${slashed(process.execPath)}' -e "console.log('agent ' + 'runs'); setInterval(() => {}, 1000)"`;

    it('is busy while a program runs, and idle after Ctrl+C', async () => {
      const { host } = await start();
      host.write('t', `${agent}\r`);
      await becomes(host, true);
      await vi.waitFor(() => expect(host.buffer('t')).toContain('agent runs'), { timeout: 15_000 });
      expect(host.runsJob('t')).toBe(true);
      host.write('t', '\x03');
      await becomes(host, false);
    });

    it.each(['mcp', 'agent'])('does not pass the %s marker to the next job', async (marker) => {
      const { host, stateFile } = await start();
      host.write('t', `printf ${marker} >| "$__sessionhub_state"; ${agent}\r`);
      await vi.waitFor(() => expect(host.buffer('t')).toContain('agent runs'), { timeout: 15_000 });
      expect(readFileSync(stateFile, 'utf8')).toBe(marker);
      expect(host.runsJob('t')).toBe(true);
      host.write('t', '\x03');
      await becomes(host, false);
      host.write('t', 'sleep 30\r');
      await becomes(host, true);
      expect(readFileSync(stateFile, 'utf8')).toBe('busy');
    });

    it('is idle after Ctrl+Z, and busy again when the program comes back', async () => {
      const { host } = await start();
      host.write('t', 'sleep 30\r');
      await becomes(host, true);
      await new Promise((resolve) => setTimeout(resolve, 500));
      host.write('t', '\x1a');
      await becomes(host, false);
      host.write('t', 'fg\r');
      await becomes(host, true);
    });

    it('is idle with only a program in the background', async () => {
      const { host } = await start();
      host.write('t', 'sleep 30 & echo "started $((40 + 2))"\r');
      await vi.waitFor(() => expect(host.buffer('t')).toContain('started 42'), { timeout: 15_000 });
      await becomes(host, false);
    });

    it.each([
      ['a text', `PROMPT_COMMAND='echo "own $((40 + 2))"'`],
      ['a list', `PROMPT_COMMAND=(true 'echo "own $((40 + 2))"')`],
    ])('runs the PROMPT_COMMAND of the owner that is %s', async (_case, bashrc) => {
      const { host } = await start(bashrc);
      await vi.waitFor(() => expect(host.buffer('t')).toContain('own 42'), { timeout: 15_000 });
      host.write('t', 'sleep 30\r');
      await becomes(host, true);
    });

    it('shows the PS0 and the output of the start file of the owner', async () => {
      const { host } = await start(`PS0='runs \\w'; echo 'hello owner'`);
      expect(host.buffer('t')).toContain('hello owner');
      host.write('t', 'sleep 30\r');
      await becomes(host, true);
      await vi.waitFor(() => expect(host.buffer('t')).toContain('runs '), { timeout: 15_000 });
    });

    it('is busy with a start file that makes unset variables an error', async () => {
      const { host } = await start('unset PS0 PROMPT_COMMAND; set -u');
      host.write('t', 'sleep 30\r');
      await becomes(host, true);
    });

    it('keeps the exit status of the last command for the prompt of the owner', async () => {
      const { host } = await start(`PROMPT_COMMAND='echo "status $?."'`);
      host.write('t', '(exit 7)\r');
      await vi.waitFor(() => expect(host.buffer('t')).toContain('status 7.'), { timeout: 15_000 });
    });

    it('starts in its folder, also one with a space and an apostrophe', async () => {
      const cwd = newFolder("it's a folder ");
      const { host } = await start('', {}, cwd);
      host.write('t', 'echo here > found.txt\r');
      await vi.waitFor(() => expect(existsSync(join(cwd, 'found.txt'))).toBe(true), {
        timeout: 15_000,
      });
    });

    it('releases the checkout once, after the profile and first prompt hooks run there', async () => {
      const cwd = newFolder("owner's project ");
      writeFileSync(join(cwd, 'project.txt'), 'project');
      const { host, states } = await start(
        `[ -f project.txt ] && loaded=yes
PROMPT_COMMAND=(true 'if [[ $loaded == yes && -f project.txt ]]; then export PROJECT_READY=yes; fi')`,
        {},
        cwd,
        true,
      );
      expect(isHeldOpen(cwd)).toBe(false);
      host.write('t', 'echo "$PROJECT_READY" > ready.txt\r');
      await vi.waitFor(() =>
        expect(readFileSync(join(states, 'ready.txt'), 'utf8').trim()).toBe('yes'),
      );
      host.write('t', `builtin cd -- "${slashed(cwd)}"\r`);
      host.write('t', 'echo here > found.txt\r');
      await vi.waitFor(() => expect(existsSync(join(cwd, 'found.txt'))).toBe(true));
    });

    it('removes its files when it ends', async () => {
      const { host, states } = await start();
      expect(readdirSync(states).sort()).toEqual(['t.bashrc', 't.state']);
      host.write('t', 'exit\r');
      await vi.waitFor(() => expect(readdirSync(states)).toEqual([]), { timeout: 15_000 });
    });

    it.each([
      ['/review'],
      ['/review the last commit'],
      ['/a:/b and C:\\work'],
      ['say "hi" to $HOME and `it\'s`'],
      ['two\n/lines'],
      ['/ü and 🚀'],
    ])('gives an agent the prompt %j as it is', async (prompt) => {
      const folder = newFolder();
      const script = join(folder, 'agent.cjs');
      const received = join(folder, 'received.json');
      writeFileSync(
        script,
        `require('fs').writeFileSync(${JSON.stringify(received)}, JSON.stringify(process.argv.slice(2)))`,
      );
      const { host } = await start('', { SESSIONHUB_PROMPT: prompt, ...excludePrompt({}, prompt) });
      host.write('t', `'${slashed(process.execPath)}' '${slashed(script)}' "$SESSIONHUB_PROMPT"\r`);
      await vi.waitFor(() => expect(JSON.parse(readFileSync(received, 'utf8'))).toEqual([prompt]), {
        timeout: 15_000,
      });
    });
  },
);
