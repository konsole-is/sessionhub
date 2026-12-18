import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { commandFor, run } from './command.ts';

const newFolder = () => mkdtempSync(join(tmpdir(), 'sessionhub-command-'));

describe('commandFor', () => {
  it('changes nothing on Linux and macOS', () => {
    const command = { command: 'code', args: ['a b', '%PATH%'], options: {} };
    expect(commandFor('code', ['a b', '%PATH%'], {}, 'linux')).toEqual(command);
  });

  it('names a program that is not on PATH in a way that no folder can hold', () => {
    expect(commandFor('gh', [], { PATH: newFolder() }, 'win32').command).toBe('gh <not found>');
  });
});

describe('run', () => {
  it('gives the output of a program, also when it fails', async () => {
    const script = (code: number) => [
      '-e',
      `console.log('out'); console.error('err'); process.exitCode = ${code}`,
    ];
    expect(await run(process.execPath, script(0))).toEqual({ stdout: 'out\n', stderr: 'err\n' });
    await expect(run(process.execPath, script(3))).rejects.toMatchObject({
      code: 3,
      stdout: 'out\n',
      stderr: 'err\n',
    });
  });

  it('fails with ENOENT for a program that is not installed', async () => {
    await expect(run('sessionhub-no-such-program', [])).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe.runIf(process.platform === 'win32')('run on Windows', () => {
  /** A folder on PATH with `tool.cmd`, which prints its arguments as JSON, as npm installs it. */
  function withTool() {
    const dir = join(newFolder(), 'with space & more');
    mkdirSync(dir);
    writeFileSync(join(dir, 'tool.js'), 'console.log(JSON.stringify(process.argv.slice(2)))');
    writeFileSync(
      join(dir, 'tool.cmd'),
      `@echo off\r\n"${process.execPath}" "%~dp0tool.js" %*\r\n`,
    );
    return { env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}` }, dir };
  }

  it('gives a batch file each argument as it is', async () => {
    const { env } = withTool();
    const args = ['a b', '', 'say "hi"', '%PATH%', 'a&calc', '^', 'C:\\dir\\', '(x)|<y>', 'Þór!'];
    expect(JSON.parse((await run('tool', args, { env })).stdout)).toEqual(args);
  });

  it('refuses an argument of two lines for a batch file', async () => {
    const { env } = withTool();
    await expect(run('tool', ['a\nb'], { env })).rejects.toThrow('two lines');
  });

  it('does not run a program of the current folder', async () => {
    const folder = newFolder();
    copyFileSync(
      join(process.env.SystemRoot!, 'System32', 'whoami.exe'),
      join(folder, 'sessionhub-planted.exe'),
    );
    const cwd = process.cwd();
    process.chdir(folder);
    try {
      await expect(run('sessionhub-planted', [])).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      process.chdir(cwd);
    }
  });
});
